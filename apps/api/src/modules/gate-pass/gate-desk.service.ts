import type { Prisma, PrismaClient } from '@coldchain/db';
import type { GateExitRequest } from '@coldchain/shared';
import { Errors } from '../../common/errors';
import { roleAtLeast } from '../../plugins/auth';

/**
 * The guard's view of the inward / outward documents.
 *
 * The lot's receipt is the Inward Gate Pass (LOT-…); the outbound's dispatch note is
 * the Outward Gate Pass (DN-…). Nothing here keeps a log of its own: the guard looks a
 * pass up by its printed number, checks the truck against it, and the exit is stamped
 * on the outbound. A truck with no pass number has nothing to look up and cannot be let
 * out through this desk.
 */

// ponytail: one fixed window for both lists; add a date picker if the guard needs history.
const RECENT_HOURS = 48;

const PAID_TOLERANCE_PKR = 0.01;

type InvoiceLite = { totalPkr: { toString(): string }; amountPaidPkr: { toString(): string } };

export function paymentOf(inv: InvoiceLite | null) {
  if (!inv) return { state: 'NO_INVOICE' as const, balance_pkr: null };
  const balance = Number(inv.totalPkr) - Number(inv.amountPaidPkr);
  return {
    state: balance <= PAID_TOLERANCE_PKR ? ('PAID' as const) : ('UNPAID' as const),
    balance_pkr: Math.round(balance * 100) / 100,
  };
}

const outboundInclude = {
  lot: {
    select: {
      lotNumber: true,
      marka: true,
      commodity: { select: { name: true } },
      ownerParty: { select: { name: true } },
    },
  },
  receivingParty: { select: { name: true } },
  invoice: { select: { totalPkr: true, amountPaidPkr: true } },
} as const;

type OutboundRow = Prisma.OutboundEventGetPayload<{ include: typeof outboundInclude }>;

function formatOutward(ob: OutboundRow) {
  return {
    kind: 'OUTWARD' as const,
    id: ob.id,
    pass_number: ob.dispatchNoteNumber,
    lot_number: ob.lot.lotNumber,
    party_name: ob.receivingParty?.name ?? ob.lot.ownerParty.name,
    commodity_name: ob.lot.commodity.name,
    marka: ob.lot.marka,
    bags: ob.quantityWithdrawnBags,
    vehicle_number: ob.vehicleNumber,
    driver_name: ob.driverName,
    driver_phone: ob.driverPhone,
    bilty_number: ob.biltyNumber,
    status: ob.status,
    payment: paymentOf(ob.invoice),
    credit_authorized: ob.creditAuthorizedAt !== null,
    exited_at: ob.gateExitedAt?.toISOString() ?? null,
    gate_count: ob.gateCount,
    mismatch: ob.gateMismatchFlag,
    created_at: ob.createdAt.toISOString(),
  };
}

export class GateDeskService {
  constructor(private prisma: PrismaClient) {}

  private findOutbound(facilityId: string, where: { id?: string; dispatchNoteNumber?: string }) {
    return this.prisma.outboundEvent.findFirst({
      where: { facilityId, ...where },
      include: outboundInclude,
    });
  }

  /** Look a pass up by its printed number. */
  async lookup(facilityId: string, rawNumber: string) {
    const number = rawNumber.trim().toUpperCase();

    if (number.startsWith('LOT-')) {
      const lot = await this.prisma.lot.findFirst({
        where: { facilityId, lotNumber: number },
        include: {
          ownerParty: { select: { name: true } },
          commodity: { select: { name: true } },
        },
      });
      if (!lot) throw Errors.GATE_PASS_NOT_FOUND();
      return {
        kind: 'INWARD' as const,
        id: lot.id,
        pass_number: lot.lotNumber,
        lot_number: lot.lotNumber,
        party_name: lot.ownerParty.name,
        commodity_name: lot.commodity.name,
        marka: lot.marka,
        bags: lot.quantityBags,
        vehicle_number: lot.vehicleNumber,
        driver_name: lot.driverName,
        driver_phone: lot.driverPhone,
        bilty_number: lot.biltyNumber,
        created_at: lot.createdAt.toISOString(),
      };
    }

    const ob = await this.findOutbound(facilityId, { dispatchNoteNumber: number });
    if (!ob) throw Errors.GATE_PASS_NOT_FOUND();
    return formatOutward(ob);
  }

  /** Inward and outward passes from the last RECENT_HOURS, newest first. */
  async recent(facilityId: string) {
    const since = new Date(Date.now() - RECENT_HOURS * 3_600_000);
    const [lots, outbounds] = await Promise.all([
      this.prisma.lot.findMany({
        where: { facilityId, createdAt: { gte: since } },
        include: {
          ownerParty: { select: { name: true } },
          commodity: { select: { name: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      this.prisma.outboundEvent.findMany({
        where: { facilityId, createdAt: { gte: since }, status: { not: 'CANCELLED' } },
        include: outboundInclude,
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);
    return {
      inward: lots.map((lot) => ({
        id: lot.id,
        pass_number: lot.lotNumber,
        party_name: lot.ownerParty.name,
        commodity_name: lot.commodity.name,
        marka: lot.marka,
        bags: lot.quantityBags,
        vehicle_number: lot.vehicleNumber,
        driver_name: lot.driverName,
        created_at: lot.createdAt.toISOString(),
      })),
      outward: outbounds.map(formatOutward),
    };
  }

  /**
   * The guard lets the truck out. Payment must be settled, or a MANAGER+ must have
   * authorised credit (this call or an earlier one). The counted bags are compared
   * with what the pass authorises; a difference raises the mismatch flag.
   */
  async exitOutward(
    facilityId: string,
    userId: string,
    userRole: string,
    outboundId: string,
    body: GateExitRequest,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        `SELECT id FROM outbound_events WHERE id = $1::uuid AND facility_id = $2::uuid FOR UPDATE`,
        outboundId,
        facilityId,
      );
      const ob = await tx.outboundEvent.findFirst({
        where: { id: outboundId, facilityId },
        include: outboundInclude,
      });
      if (!ob) throw Errors.OUTBOUND_NOT_FOUND();
      if (ob.status === 'CANCELLED') {
        throw Errors.GATE_PASS_INVALID_STATE('This pass was cancelled');
      }
      if (ob.gateExitedAt) {
        throw Errors.GATE_PASS_INVALID_STATE('This truck has already exited on this pass');
      }

      const payment = paymentOf(ob.invoice);
      let creditAuthorizedBy: string | undefined;
      if (payment.state !== 'PAID' && !ob.creditAuthorizedAt) {
        if (!body.credit_authorization) {
          throw Errors.GATE_OUTWARD_BLOCKED(
            payment.state === 'NO_INVOICE'
              ? 'No finalized invoice yet — settle billing first'
              : `Payment Pending — invoice balance ${payment.balance_pkr!.toFixed(2)} PKR`,
          );
        }
        if (!roleAtLeast(userRole, 'MANAGER')) throw Errors.GATE_CREDIT_AUTH_REQUIRES_MANAGER();
        creditAuthorizedBy = userId;
      }

      const mismatch = body.counted_bags != null && body.counted_bags !== ob.quantityWithdrawnBags;
      const updated = await tx.outboundEvent.update({
        where: { id: outboundId },
        data: {
          gateExitedAt: new Date(),
          gateExitedBy: userId,
          gateCount: body.counted_bags ?? null,
          gateMismatchFlag: mismatch,
          ...(creditAuthorizedBy
            ? { creditAuthorizedBy, creditAuthorizedAt: new Date() }
            : {}),
          ...(body.notes ? { notes: ob.notes ? `${ob.notes}\n${body.notes}` : body.notes } : {}),
        },
        include: outboundInclude,
      });
      return formatOutward(updated);
    });
  }
}
