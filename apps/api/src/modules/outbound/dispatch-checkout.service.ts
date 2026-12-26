import type { PrismaClient, Prisma, BookType } from '@coldchain/db';
import {
  addDays,
  businessDate,
  businessDayStart,
  normalizePlate,
  round2,
  sumMoney,
  MANAGER_REASON_TEXT,
  TRUCK_MAX_LINES,
  type AllowRequestType,
  type AskManagerRequestType,
  type ManagerAskCode,
  type DispatchAndCollectRequestType,
  type ManagerAllowCode,
  type ManagerReasonCode,
  type OutboundListQueryType,
  type TruckDispatchRequestType,
} from '@coldchain/shared';
import { Errors } from '../../common/errors';
import { advisoryXactLock } from '../../common/advisory-lock';
import { lockRow } from '../../common/row-lock';
import { findActiveApproval, standingCreditCover } from '../credit-approval/credit-approval.service';
import { openLoads, type OpenLoadLine } from '../gate-pass/open-load';
import { previewInvoiceFromOutbound } from '../invoice/invoice.builder';
import { invoiceTotals } from '../invoice/invoice-totals';
import { arBalances, peshgiOutstanding } from '../invoice/receivables';
import type { InvoiceService } from '../invoice/invoice.service';
import type { PaymentService } from '../payment/payment.service';
import { roleAtLeast } from '../../plugins/auth';
import { allowedOnEvery, liveAllows, soloAskRefusal } from './allowance';
import type { OutboundService } from './outbound.service';
import { isReadyToDispatch } from './reservation';
import { loadSoloContext, soloRefusal } from './solo-rule';

const OUTBOUND_STATUSES = ['PENDING', 'WEIGHED', 'DISPATCHED', 'CANCELLED', 'DISPUTED'] as const;

/** Where a withdrawal stands, in the order the desk shows it. */
export type DispatchStage = 'BOOKED' | 'WEIGHED' | 'DISPATCHED' | 'PAID' | 'LEFT' | 'CANCELLED';

const PAID_TOLERANCE = 0.01;

/** Most rows the managers' waiting list sends; its `total` counts every one. */
const WAITING_CAP = 200;

function stageOf(o: {
  status: string;
  gatePassId: string | null;
  invoice: { status: string; totalPkr: unknown; amountPaidPkr: unknown } | null;
}): DispatchStage {
  if (o.status === 'CANCELLED') return 'CANCELLED';
  if (o.status === 'PENDING' || o.status === 'DISPUTED') return 'BOOKED';
  if (o.status === 'WEIGHED') return 'WEIGHED';
  if (o.gatePassId) return 'LEFT';
  const inv = o.invoice;
  if (inv && inv.status === 'FINALIZED' && Number(inv.totalPkr) - Number(inv.amountPaidPkr) <= PAID_TOLERANCE) {
    return 'PAID';
  }
  return 'DISPATCHED';
}

/** A tonne is 1000 kg; quantities on a bill carry three decimals. */
const tonnes = (kg: number) => Math.round((kg / 1000) * 1000) / 1000;

/** One withdrawal in a checkout, with what the reviewer saw for it. */
interface CheckoutLine {
  outboundId: string;
  /** The total its bill showed when it was reviewed: this posts, or nothing does. */
  expectedTotal: number;
  skipIds?: string[];
  pickedFrom?: { rackId: string; bags: number }[];
  notes?: string;
}

/** The caller, as the checkout needs to know them: identity plus the keys they hold. */
export interface CheckoutCaller {
  facilityId: string;
  userId: string;
  role: string;
  permissions: Set<string>;
}

/**
 * The dispatch desk's reads and its one write: dispatch a booked withdrawal, finalize
 * its bill and take the money in a single transaction (fast-dispatch Phase B). Every
 * step is the existing service's own `…InTransaction` — the checkout composes them,
 * it does not re-implement them, so each keeps its own locks, guards and posting path.
 */
export class DispatchCheckoutService {
  constructor(
    private prisma: PrismaClient,
    private outbound: OutboundService,
    private invoices: InvoiceService,
    private payments: PaymentService,
  ) {}

  /** The queue: withdrawals with the stage they have reached and what is billed on them. */
  async list(facilityId: string, query: OutboundListQueryType) {
    const where: Prisma.OutboundEventWhereInput = { facilityId };

    if (query.status) {
      const wanted = query.status.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
      const bad = wanted.filter((s) => !(OUTBOUND_STATUSES as readonly string[]).includes(s));
      if (bad.length > 0) throw Errors.VALIDATION_ERROR(`Unknown status: ${bad.join(', ')}`, 'status');
      where.status = { in: wanted as (typeof OUTBOUND_STATUSES)[number][] };
    }
    // Business days: "today" includes trucks booked between midnight and 05:00 in Lahore.
    if (query.date_from || query.date_to) {
      const range: Prisma.DateTimeFilter = {};
      if (query.date_from) range.gte = businessDayStart(query.date_from);
      if (query.date_to) range.lt = businessDayStart(addDays(query.date_to, 1));
      where.AND = [{ OR: [{ createdAt: range }, { finalizedAt: range }] }];
    }
    if (query.search) {
      const q = query.search;
      where.OR = [
        { dispatchNoteNumber: { contains: q, mode: 'insensitive' } },
        { vehicleNumber: { contains: q, mode: 'insensitive' } },
        { lot: { lotNumber: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [rows, total] = await Promise.all([
      this.prisma.outboundEvent.findMany({
        where,
        include: {
          lot: { select: { lotNumber: true, marka: true } },
          ownerPartySnapshot: { select: { name: true } },
          createdByUser: { select: { name: true } },
          invoice: { select: { id: true, invoiceNumber: true, status: true, totalPkr: true, amountPaidPkr: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.page_size,
        take: query.page_size,
      }),
      this.prisma.outboundEvent.count({ where }),
    ]);

    return {
      data: rows.map((o) => ({
        id: o.id,
        dispatch_note_number: o.dispatchNoteNumber,
        status: o.status,
        stage: stageOf(o),
        lot_id: o.lotId,
        lot_number: o.lot.lotNumber,
        marka: o.lot.marka,
        owner_party_name: o.ownerPartySnapshot?.name ?? null,
        withdrawal_type: o.withdrawalType,
        quantity_withdrawn_bags: o.quantityWithdrawnBags,
        outbound_weight_kg: o.outboundWeightKg == null ? null : Number(o.outboundWeightKg),
        outbound_date: o.outboundDate.toISOString().slice(0, 10),
        vehicle_number: o.vehicleNumber,
        created_at: o.createdAt.toISOString(),
        created_by_name: o.createdByUser.name,
        finalized_at: o.finalizedAt ? o.finalizedAt.toISOString() : null,
        gate_pass_id: o.gatePassId,
        // A munshi's call to a manager (docs/28 O6): the desk shows it on the row.
        ask_code: o.managerAskCode,
        asked_at: o.managerAskAt ? o.managerAskAt.toISOString() : null,
        // What a manager has allowed today (docs/28 O8-O10): the munshi's row says so.
        allows: [...liveAllows(o)],
        invoice: o.invoice && {
          id: o.invoice.id,
          invoice_number: o.invoice.invoiceNumber,
          status: o.invoice.status,
          total_pkr: Number(o.invoice.totalPkr),
          balance_due_pkr: round2(Number(o.invoice.totalPkr) - Number(o.invoice.amountPaidPkr)),
        },
      })),
      meta: { total, page: query.page, per_page: query.page_size },
    };
  }

  /**
   * A munshi calls a manager (docs/28 O6): stamp what the buyer wants on each withdrawal still booked
   * or weighed in this facility. A row dispatched or cancelled meanwhile is skipped, and a second call
   * overwrites the first.
   *
   * One statement per row, in id order, each committing at once: a call waiting on one row holds no
   * other, so it cannot sit in a deadlock with a truck checkout, which locks a truck's withdrawals in
   * id order (`lockLoad`). One statement over all the rows would take its locks in scan order instead.
   */
  async askManager(facilityId: string, body: AskManagerRequestType) {
    const askedAt = new Date();
    let count = 0;
    // Lower-cased: Postgres orders a uuid by its bytes, which is the order of its lower-case hex.
    for (const id of [...new Set(body.outbound_ids.map((i) => i.toLowerCase()))].sort()) {
      const done = await this.prisma.outboundEvent.updateMany({
        where: { id, facilityId, status: { in: ['PENDING', 'WEIGHED'] } },
        data: { managerAskCode: body.ask_code, managerAskAt: askedAt },
      });
      count += done.count;
    }
    if (count === 0) throw Errors.OUTBOUND_NOT_WAITING();
    return { asked: count, asked_at: askedAt.toISOString() };
  }

  /**
   * A manager allows what the munshi asked for (docs/28 O8-O11), or takes it back with an empty list. Only a
   * withdrawal the munshi could finish but for the ask may be allowed anything: one that fails a solo rule (the
   * switch, KATCHI, an old date, a per-ton charge) is a manager's checkout, so allowing it is refused, naming the
   * rule. One statement per row in id order, as `askManager`, so it holds no second row lock while it waits.
   */
  async allow(caller: CheckoutCaller, body: AllowRequestType) {
    if (!caller.permissions.has('invoices.manage')) throw Errors.FORBIDDEN('Missing permission: invoices.manage');
    const { facilityId } = caller;
    const allows = [...new Set(body.allows)];
    const ids = [...new Set(body.outbound_ids.map((i) => i.toLowerCase()))].sort();
    const waiting = { facilityId, status: { in: ['PENDING', 'WEIGHED'] as ('PENDING' | 'WEIGHED')[] } };
    if (allows.length > 0) {
      const ctx = await loadSoloContext(this.prisma, facilityId);
      const rows = await this.prisma.outboundEvent.findMany({
        where: { id: { in: ids }, ...waiting },
        select: { outboundDate: true, managerAskCode: true, managerAllows: true, managerAllowedAt: true, lot: { select: { bookType: true } } },
      });
      for (const r of rows) {
        const refusal = soloRefusal(ctx, r.lot, r.outboundDate);
        if (refusal) throw Errors.ALLOW_DOES_NOT_HELP(refusal);
      }
      // Only what the munshi asked for (docs/28 O8): a code is allowed if it is the ask, or already allowed today (an
      // allowance replaces the list, so what was allowed before is kept), or if the call was a plain one that said
      // nothing in particular (the manager chooses). A row nobody called about has nothing to allow.
      for (const r of rows) {
        const live = liveAllows(r);
        for (const code of allows) {
          if (!live.has(code) && r.managerAskCode !== 'CALLED' && r.managerAskCode !== code) throw Errors.ALLOW_NOT_ASKED(r.managerAskCode as ManagerAskCode | null);
        }
      }
    }
    const allowedAt = allows.length > 0 ? new Date() : null;
    let count = 0;
    for (const id of ids) {
      const done = await this.prisma.outboundEvent.updateMany({
        where: { id, ...waiting },
        data: { managerAllows: { set: allows }, managerAllowedBy: allowedAt ? caller.userId : null, managerAllowedAt: allowedAt },
      });
      count += done.count;
    }
    if (count === 0) throw Errors.OUTBOUND_NOT_WAITING();
    return { allowed: count, allowed_at: allowedAt ? allowedAt.toISOString() : null };
  }

  /**
   * The managers' waiting list (docs/28 D6, O7): every withdrawal still booked or weighed, of any date,
   * that the munshi may not finish alone (the solo rules, the same function the checkout asks) or that
   * a munshi called a manager on. Called ones first, then newest first, so old forgotten bookings
   * cannot push today's out of the first page; `total` counts them all.
   */
  async waiting(facilityId: string) {
    const ctx = await loadSoloContext(this.prisma, facilityId);
    // ponytail: reads every ready row; paginate if a facility ever holds thousands.
    const ready = await this.prisma.outboundEvent.findMany({
      where: { facilityId, status: { in: ['PENDING', 'WEIGHED'] } },
      include: {
        lot: { select: { lotNumber: true, marka: true, bookType: true } },
        ownerPartySnapshot: { select: { name: true } },
        createdByUser: { select: { name: true } },
      },
      orderBy: [{ managerAskAt: { sort: 'desc', nulls: 'last' } }, { outboundDate: 'desc' }, { createdAt: 'desc' }],
    });
    const today = businessDate();
    const listedRows = ready
      .map((o) => {
        const reason = soloRefusal(ctx, o.lot, o.outboundDate);
        const allows = liveAllows(o, today);
        // Settled: a manager allowed it today, nothing since asked for more, and no solo rule fails now. Then the desk
        // can finish it, so it is not what waits (the count), though it stays listed with Take back. A newer call than
        // the allowance (the buyer changed their mind), a solo rule that has started failing, or an allowance from an
        // earlier day leave it waiting: a manager has something to read again.
        const settled =
          allows.size > 0 && reason === null && (!o.managerAskAt || (o.managerAllowedAt != null && o.managerAllowedAt >= o.managerAskAt));
        return { o, reason, allows, settled };
      })
      .filter(({ o, reason }) => reason !== null || o.managerAskAt !== null);
    const rows = [...listedRows.filter((r) => !r.settled), ...listedRows.filter((r) => r.settled)];
    const shown = rows.slice(0, WAITING_CAP);
    const names = await this.namesOf(this.prisma, shown.flatMap(({ o, allows }) => (allows.size > 0 && o.managerAllowedBy ? [o.managerAllowedBy] : [])));
    return {
      data: shown.map(({ o, reason, allows, settled }) => ({
        id: o.id,
        dispatch_note_number: o.dispatchNoteNumber,
        lot_id: o.lotId,
        lot_number: o.lot.lotNumber,
        marka: o.lot.marka,
        owner_party_name: o.ownerPartySnapshot?.name ?? null,
        quantity_withdrawn_bags: o.quantityWithdrawnBags,
        vehicle_number: o.vehicleNumber,
        outbound_date: o.outboundDate.toISOString().slice(0, 10),
        created_at: o.createdAt.toISOString(),
        created_by_name: o.createdByUser.name,
        reason_code: reason,
        ask_code: o.managerAskCode,
        asked_at: o.managerAskAt ? o.managerAskAt.toISOString() : null,
        allows: [...allows],
        allowed_by_name: allows.size > 0 && o.managerAllowedBy ? (names.get(o.managerAllowedBy) ?? null) : null,
        allowed_at: allows.size > 0 && o.managerAllowedAt ? o.managerAllowedAt.toISOString() : null,
        settled,
      })),
      // `total` is what still needs a manager (the badge); `listed` is every row on the list, the allowed ones included.
      meta: { total: rows.filter((r) => !r.settled).length, listed: rows.length, page: 1, per_page: WAITING_CAP },
    };
  }

  /** Names by user id, through a model query: `users` is row-level-secured, so no raw join (CLAUDE.md). */
  private async namesOf(db: PrismaClient | Prisma.TransactionClient, ids: string[]) {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return new Map<string, string>();
    const users = await db.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name] as const));
  }

  /** The bill a booked withdrawal will carry, before anything is written. */
  async preview(caller: CheckoutCaller, id: string) {
    const { facilityId } = caller;
    const { bill, lot, outboundDate, allowance } = await this.priceLine(facilityId, id);
    // Whether the munshi may finish this truck alone, as booleans and a reason: never the party's
    // ceiling or exposure. Credit is offered if this bill fits under the approved ceiling, or a manager allowed it.
    const verdict = await this.soloVerdict(this.prisma, facilityId, lot, outboundDate);
    const live = liveAllows(allowance);
    const creditAvailable =
      verdict.allowed &&
      (live.has('CREDIT') ||
        (verdict.creditApproved &&
          (await standingCreditCover(this.prisma, facilityId, [{ partyId: lot.billingPartyId, unbilled: bill.total_pkr }])).covered));
    const by = live.size > 0 && allowance.managerAllowedBy ? (await this.namesOf(this.prisma, [allowance.managerAllowedBy])).get(allowance.managerAllowedBy) : undefined;
    const khata = await this.khataOf(caller, lot.billingPartyId, bill.book_type);
    return {
      ...bill,
      ...(khata ? { khata } : {}),
      solo: verdict.allowed
        ? {
            allowed: true,
            credit_available: creditAvailable,
            // What a manager allowed today, and who: names and words, never a figure.
            allows: [...live],
            allowed_by_name: by ?? null,
            allowed_at: live.size > 0 && allowance.managerAllowedAt ? allowance.managerAllowedAt.toISOString() : null,
          }
        : { allowed: false, reason: MANAGER_REASON_TEXT[verdict.code], reason_code: verdict.code, credit_available: false },
    };
  }

  /**
   * What the client already owes on the bill's book (the statement's own total: receivables and unpaid
   * peshgi), and the advance that can pay it today. Only for a caller who may read a khata, never the
   * munshi; the informal book from MANAGER up, as everywhere.
   */
  private async khataOf(caller: CheckoutCaller, partyId: string, book: BookType) {
    if (!caller.permissions.has('billing.view') || (book === 'KATCHI' && !roleAtLeast(caller.role, 'MANAGER'))) return null;
    const args = { facilityId: caller.facilityId, book, partyId };
    const peshgi = await peshgiOutstanding(this.prisma, args);
    return {
      owed_pkr: round2(((await arBalances(this.prisma, args)).get(partyId) ?? 0) + peshgi),
      peshgi_pkr: peshgi,
      advance_pkr: sumMoney((await this.payments.openAdvances(this.prisma, caller.facilityId, partyId, book)).map((a) => a.left)),
    };
  }

  /** One booked withdrawal's bill, priced as it will post: the review step of both checkouts. */
  private async priceLine(facilityId: string, id: string) {
    const ob = await this.prisma.outboundEvent.findFirst({
      where: { id, facilityId },
      include: {
        lot: { select: { lotNumber: true, bookType: true, billingPartyId: true, billingParty: { select: { id: true, name: true } } } },
      },
    });
    if (!ob) throw Errors.OUTBOUND_NOT_FOUND();
    if (ob.status === 'DISPATCHED') throw Errors.OUTBOUND_ALREADY_FINALIZED();
    if (ob.status === 'CANCELLED') throw Errors.OUTBOUND_CANCELLED();
    if (!isReadyToDispatch(ob.status)) throw Errors.OUTBOUND_DISPUTED();

    const priced = await previewInvoiceFromOutbound(this.prisma as unknown as Prisma.TransactionClient, id);
    const defaults = await this.defaultServiceLines(this.prisma as unknown as Prisma.TransactionClient, facilityId, {
      bags: ob.quantityWithdrawnBags,
      weightKg: ob.outboundWeightKg == null ? null : Number(ob.outboundWeightKg),
    });
    // The same function InvoiceRepository.recomputeTotals prices the built bill with, over the
    // same lines (storage first, then the default charges), so what is reviewed is what posts.
    const {
      subTotal,
      gst: gstAmount,
      total,
    } = invoiceTotals({
      lineAmounts: [priced.charge.amountPkr, ...defaults.map((l) => l.amountPkr)],
      gstRate: priced.gstRate,
      bookType: priced.params.bookType,
    });

    const bill = {
      outbound_id: id,
      dispatch_note_number: ob.dispatchNoteNumber,
      lot_number: ob.lot.lotNumber,
      billing_party: ob.lot.billingParty,
      book_type: priced.params.bookType,
      quantity_withdrawn_bags: ob.quantityWithdrawnBags,
      outbound_weight_kg: ob.outboundWeightKg == null ? null : Number(ob.outboundWeightKg),
      period_start: priced.params.periodStart.toISOString().slice(0, 10),
      period_end: priced.params.periodEnd.toISOString().slice(0, 10),
      storage_line: {
        description: priced.charge.description,
        quantity: priced.charge.quantity,
        unit_price_pkr: priced.charge.unitPricePkr,
        amount_pkr: priced.charge.amountPkr,
        days: priced.charge.days,
      },
      service_lines: defaults.map((l) => ({
        service_charge_id: l.serviceChargeId,
        description: l.description,
        quantity: l.quantity,
        unit_price_pkr: l.unitPricePkr,
        amount_pkr: l.amountPkr,
        // Priced per ton with no weight recorded: the checkout refuses it until weighed or left off.
        needs_weight: l.needsWeight,
      })),
      sub_total_pkr: subTotal,
      gst_rate: priced.gstRate,
      gst_amount_pkr: gstAmount,
      total_pkr: total,
    };
    return {
      bill,
      lot: ob.lot,
      outboundDate: ob.outboundDate,
      allowance: { managerAllows: ob.managerAllows, managerAllowedAt: ob.managerAllowedAt, managerAllowedBy: ob.managerAllowedBy },
    };
  }

  /** The trucks inside the gate, one per plate (its newest pass), each with what is on it. */
  async trucks(facilityId: string) {
    const passes = await this.prisma.gatePass.findMany({
      where: { facilityId, status: { in: ['ARRIVED', 'WEIGHING'] } },
      select: { id: true, passNumber: true, vehicleNumber: true, driverName: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    const byPlate = new Map<string, (typeof passes)[number]>();
    for (const p of passes) {
      const plate = normalizePlate(p.vehicleNumber);
      if (plate && !byPlate.has(plate)) byPlate.set(plate, p);
    }
    const loads = await openLoads(this.prisma, facilityId, [...byPlate.keys()]);
    return [...byPlate.entries()]
      .map(([plate, pass]) => {
        const lines = loads.get(plate) ?? [];
        return {
          gate_pass_id: pass.id,
          pass_number: pass.passNumber,
          vehicle_number: pass.vehicleNumber,
          driver_name: pass.driverName,
          arrived_at: pass.createdAt.toISOString(),
          ready: lines.some((l) => isReadyToDispatch(l.status)) && !lines.some((l) => NOT_READY.has(l.status)),
          lines: lines.map(truckLine),
        };
      })
      .sort((a, b) => a.arrived_at.localeCompare(b.arrived_at));
  }

  /** A whole truck's review: each line's bill, the payment groups, and whether the munshi may finish it. */
  async truckPreview(caller: CheckoutCaller, passId: string) {
    const { facilityId } = caller;
    const { pass, lines } = await this.truckLoad(this.prisma, facilityId, passId);
    const priced = [];
    for (const l of lines.filter((x) => isReadyToDispatch(x.status))) priced.push(await this.priceLine(facilityId, l.id));

    let solo: { allowed: true } | { allowed: false; reason: string; reason_code?: ManagerReasonCode } =
      priced.length > 0 ? { allowed: true } : { allowed: false, reason: 'nothing on this truck is ready' };
    const approved = new Set<string>();
    for (const p of priced) {
      const verdict = await this.soloVerdict(this.prisma, facilityId, p.lot, p.outboundDate);
      if (!verdict.allowed) {
        solo = {
          allowed: false,
          reason: `${p.bill.dispatch_note_number ?? p.bill.outbound_id}: ${MANAGER_REASON_TEXT[verdict.code]}`,
          reason_code: verdict.code,
        };
        break;
      }
      if (verdict.creditApproved) approved.add(p.lot.billingPartyId);
    }

    // What a manager allowed today, per line (docs/28 O8-O10), and who: names and words, never a figure.
    const liveOf = new Map(priced.map((p) => [p.bill.outbound_id, liveAllows(p.allowance)] as const));
    const byOf = new Map(priced.map((p) => [p.bill.outbound_id, p.allowance.managerAllowedBy] as const));
    const names = await this.namesOf(
      this.prisma,
      priced.flatMap((p) => (liveOf.get(p.bill.outbound_id)!.size > 0 && p.allowance.managerAllowedBy ? [p.allowance.managerAllowedBy] : [])),
    );
    const nameOf = (id: string) => (liveOf.get(id)!.size > 0 && byOf.get(id) ? (names.get(byOf.get(id)!) ?? null) : null);

    const groups = [];
    for (const g of groupBills(priced.map((p) => p.bill))) {
      // A payment mode or credit is the group's: allowed only where every line of the party and book carries it.
      const allows = allowedOnEvery(g.outbound_ids.map((id) => liveOf.get(id)!));
      allows.delete('LEAVE_CHARGE_OFF'); // a line's, not the group's
      // Credit is offered if every bill of the party on this truck fits under its ceiling together, or a manager allowed it.
      const creditAvailable =
        solo.allowed &&
        (allows.has('CREDIT') ||
          (approved.has(g.billing_party.id) &&
            (await standingCreditCover(this.prisma, facilityId, [{ partyId: g.billing_party.id, unbilled: g.total_pkr }])).covered));
      const khata = await this.khataOf(caller, g.billing_party.id, g.book_type);
      groups.push({
        ...g,
        ...(khata ? { khata } : {}),
        credit_available: creditAvailable,
        allows: [...allows],
        allowed_by_name: allows.size > 0 ? (g.outbound_ids.map(nameOf).find((n) => n != null) ?? null) : null,
      });
    }

    return {
      gate_pass_id: pass.id,
      pass_number: pass.passNumber,
      vehicle_number: pass.vehicleNumber,
      lines: priced.map((p) => ({
        ...p.bill,
        allows: [...liveOf.get(p.bill.outbound_id)!],
        allowed_by_name: nameOf(p.bill.outbound_id),
      })),
      not_ready: lines.filter((l) => NOT_READY.has(l.status)).map(dnOf),
      groups,
      total_pkr: sumMoney(priced.map((p) => p.bill.total_pkr)),
      solo,
    };
  }

  /**
   * Check out a whole truck — every line dispatched and billed, one receipt per
   * (party, book) — or nothing. The load and the payment rows are checked before anything is
   * written, and again under the locks.
   */
  async truckDispatchAndCollect(caller: CheckoutCaller, passId: string, body: TruckDispatchRequestType) {
    if (body.lines.length > TRUCK_MAX_LINES) throw Errors.TRUCK_TOO_MANY_LINES(TRUCK_MAX_LINES);
    const { lines } = await this.truckLoad(this.prisma, caller.facilityId, passId);
    checkTruckRequest(lines, body);
    const solo = await this.authorizeTruck(caller, lines, body);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prisma.$transaction((tx) => this.runTruck(tx, caller, passId, body, solo), {
          timeout: 60_000,
          maxWait: 10_000,
        });
      } catch (e) {
        if (attempt < 1 && isDeadlock(e)) continue;
        throw e;
      }
    }
  }

  /** A truck inside the gate and what is on it: the gate's own reading (open-load.ts). */
  private async truckLoad(db: PrismaClient | Prisma.TransactionClient, facilityId: string, passId: string) {
    const pass = await db.gatePass.findFirst({
      where: { id: passId, facilityId },
      select: { id: true, passNumber: true, vehicleNumber: true, status: true },
    });
    if (!pass) throw Errors.GATE_PASS_NOT_FOUND();
    if (pass.status !== 'ARRIVED' && pass.status !== 'WEIGHING') {
      throw Errors.GATE_PASS_INVALID_STATE('This truck is no longer inside the gate');
    }
    const lines = (await openLoads(db, facilityId, [pass.vehicleNumber])).get(normalizePlate(pass.vehicleNumber)) ?? [];
    return { pass, lines };
  }

  /** The truck's version of authorize(): the manager keys, or the solo door for every line and every payment. */
  private async authorizeTruck(caller: CheckoutCaller, lines: OpenLoadLine[], body: TruckDispatchRequestType) {
    const need = ['outbound.finalize', 'invoices.manage'];
    const usesAdvance = body.payments.some((p) => p.advance_pkr);
    if (usesAdvance || body.payments.some((p) => p.mode !== 'CREDIT')) need.push('payments.record');
    if (usesAdvance) need.push('billing.view'); // the preview shows the advance only with it
    const missing = need.find((key) => !caller.permissions.has(key));
    if (!missing) return false;

    const refuse = (code: ManagerReasonCode, reason?: string): never => {
      if (caller.permissions.has('outbound.finalize')) throw Errors.FORBIDDEN(`Missing permission: ${missing}`);
      throw Errors.DISPATCH_NEEDS_MANAGER(code, reason);
    };
    // Never through the solo door: "cash in full" would then be a bill with no cash taken.
    if (usesAdvance) return refuse('PAYMENT_MODE');
    const approved = new Set<string>();
    // Every line that will go out, weighed or not: a booked line meets the solo rules too (docs/27).
    for (const l of lines.filter((x) => isReadyToDispatch(x.status))) {
      const verdict = await this.soloVerdict(
        this.prisma,
        caller.facilityId,
        { bookType: l.lot.bookType, billingPartyId: l.lot.billingParty.id },
        l.outboundDate,
      );
      if (!verdict.allowed) return refuse(verdict.code, `${dnOf(l)}: ${MANAGER_REASON_TEXT[verdict.code]}`);
      if (verdict.creditApproved) approved.add(l.lot.billingParty.id);
    }
    // Beyond cash in full: what the munshi asks for is theirs only where a manager allowed it today (docs/28 O8).
    const ready = lines.filter((x) => isReadyToDispatch(x.status));
    const { live } = await this.allowancesOf(this.prisma, ready.map((l) => l.id));
    const refusal = this.truckAskRefusal(lines, body, approved, live);
    if (refusal) return refuse(refusal.code, refusal.text);
    return true;
  }

  /**
   * The munshi's asks on a truck against what is allowed today: a charge left off is a line's, a payment mode or
   * credit a (party, book) group's and needs every line of the group allowed. The first thing refused, as the
   * single checkout names it (the skipped charge first); one function for the pre-check and the re-check under the locks.
   */
  private truckAskRefusal(
    lines: OpenLoadLine[],
    body: TruckDispatchRequestType,
    approved: ReadonlySet<string>,
    live: ReadonlyMap<string, ReadonlySet<ManagerAllowCode>>,
  ): { code: ManagerReasonCode; text?: string } | null {
    const none: ReadonlySet<ManagerAllowCode> = new Set();
    for (const l of body.lines) {
      const skips = (l.skip_service_charge_ids ?? []).length > 0;
      if (skips && soloAskRefusal({ skips, mode: 'CASH' }, true, live.get(l.outbound_id) ?? none)) return { code: 'SKIP_CHARGE' };
    }
    const ready = lines.filter((x) => isReadyToDispatch(x.status));
    for (const p of body.payments) {
      const group = ready.filter((l) => l.lot.billingParty.id === p.billing_party_id && l.lot.bookType === p.book_type);
      const code = soloAskRefusal(
        { skips: false, mode: p.mode },
        approved.has(p.billing_party_id),
        allowedOnEvery(group.map((l) => live.get(l.id) ?? none)),
      );
      if (code) return { code, text: code === 'NO_STANDING_CREDIT' ? 'a party on this truck has no standing credit approval' : undefined };
    }
    return null;
  }

  /**
   * What a manager has allowed on these withdrawals today, read by id (a plain read, never through `openLoads()`:
   * that SQL is shared with the gate's locked plate query), and who gave it.
   */
  private async allowancesOf(db: PrismaClient | Prisma.TransactionClient, ids: string[]) {
    const rows = await db.outboundEvent.findMany({
      where: { id: { in: ids } },
      select: { id: true, managerAllows: true, managerAllowedAt: true, managerAllowedBy: true },
    });
    return {
      live: new Map(rows.map((r) => [r.id, liveAllows(r)] as const)),
      by: new Map(rows.map((r) => [r.id, r.managerAllowedBy] as const)),
    };
  }

  private async runTruck(
    tx: Prisma.TransactionClient,
    caller: CheckoutCaller,
    passId: string,
    body: TruckDispatchRequestType,
    solo: boolean,
  ) {
    const { facilityId, userId, role } = caller;
    // The truck first (gate_passes → outbound_events → lots), so the gate cannot release it mid-checkout;
    // then its lines and their lots; only then the load again, now that nothing on it can move — a line
    // checked out on its own meanwhile, or this truck sent twice, shows up here as what it is.
    if (!(await lockRow(tx, 'gate_passes', passId, facilityId))) throw Errors.GATE_PASS_NOT_FOUND();
    await this.lockLoad(tx, facilityId, body.lines.map((l) => l.outbound_id));
    const loaded = (await this.truckLoad(tx, facilityId, passId)).lines;
    checkTruckRequest(loaded, body);
    const advanceUses = body.payments.filter((p) => p.advance_pkr);
    const held = await this.payments.holdAdvances(
      tx,
      facilityId,
      role,
      advanceUses.map((p) => ({ partyId: p.billing_party_id, book: p.book_type, amountPkr: p.advance_pkr! })),
    );

    // The munshi's asks, again, now every row is locked: a manager may have taken an allowance back, or the day may
    // have turned, since the pre-check (docs/28 O10). Credit a manager allowed is theirs to let go: no ceiling, and they
    // are the authority on those lines. The same function the pre-check used.
    const creditAllowedBy = new Map<string, string>();
    const allowedParties = new Set<string>();
    if (solo) {
      const ready = loaded.filter((l) => isReadyToDispatch(l.status));
      const allowances = await this.allowancesOf(tx, ready.map((l) => l.id));
      const approved = new Set<string>();
      for (const partyId of new Set(body.payments.filter((p) => p.mode === 'CREDIT').map((p) => p.billing_party_id))) {
        if ((await findActiveApproval(tx, facilityId, partyId)) != null) approved.add(partyId);
      }
      const refusal = this.truckAskRefusal(loaded, body, approved, allowances.live);
      if (refusal) throw Errors.DISPATCH_NEEDS_MANAGER(refusal.code, refusal.text);
      for (const p of body.payments.filter((x) => x.mode === 'CREDIT')) {
        const group = ready.filter((l) => l.lot.billingParty.id === p.billing_party_id && l.lot.bookType === p.book_type);
        if (!allowedOnEvery(group.map((l) => allowances.live.get(l.id) ?? new Set())).has('CREDIT')) continue;
        allowedParties.add(p.billing_party_id);
        for (const l of group) {
          const by = allowances.by.get(l.id);
          if (by) creditAllowedBy.set(l.id, by);
        }
      }
    }
    // Solo credit on a standing approval: each party's credit lock, in party order, before any of its bills post.
    const creditParties = solo
      ? [...new Set(body.payments.filter((p) => p.mode === 'CREDIT').map((p) => p.billing_party_id))].filter((id) => !allowedParties.has(id)).sort()
      : [];
    for (const partyId of creditParties) await advisoryXactLock(tx, `${facilityId}:party-credit:${partyId}`);

    const done = [];
    for (const line of [...body.lines].sort((a, b) => a.outbound_id.localeCompare(b.outbound_id))) {
      done.push(
        await this.dispatchLine(
          tx,
          caller,
          {
            outboundId: line.outbound_id,
            expectedTotal: line.expected_total_pkr,
            skipIds: line.skip_service_charge_ids,
            pickedFrom: line.picked_from?.map((p) => ({ rackId: p.rack_id, bags: p.bags })),
            notes: body.notes,
          },
          { nameLine: true },
        ),
      );
      const stampBy = creditAllowedBy.get(line.outbound_id);
      if (stampBy) await tx.outboundEvent.update({ where: { id: line.outbound_id }, data: { creditAllowedBy: stampBy } });
    }
    // Every bill is in the ledger: each solo credit party must still sit under its ceiling with all of them.
    for (const partyId of creditParties) {
      const cover = await standingCreditCover(tx, facilityId, [{ partyId }]);
      if (!cover.covered) throw Errors.DISPATCH_NEEDS_MANAGER('OVER_CREDIT_CEILING', 'these bills would take a party past its approved credit');
    }

    const payments = [];
    for (const p of body.payments) {
      const bills = await this.payments.applyHeldAdvances(
        tx,
        facilityId,
        userId,
        held[advanceUses.indexOf(p)] ?? [],
        done
          .filter((d) => d.billingPartyId === p.billing_party_id && d.bookType === p.book_type)
          .map((d) => ({ invoiceId: d.invoiceId, due: d.total })),
      );
      if (p.mode === 'CREDIT') continue;
      const amount = sumMoney(bills.map((b) => b.due));
      if (amount <= 0.005) continue;
      const recorded = await this.payments.recordInTransaction(tx, {
        facilityId,
        createdBy: userId,
        role,
        partyId: p.billing_party_id,
        paymentDate: businessDate(),
        amountPkr: amount,
        paymentMethod: p.mode,
        referenceNumber: p.reference_number,
        chequeDate: p.cheque_date,
        allocations: bills
          .filter((b) => b.due > 0)
          .map((b) => ({ target: 'INVOICE' as const, invoice_id: b.invoiceId, allocated_amount_pkr: b.due })),
      });
      payments.push({
        id: recorded.id,
        receipt_number: recorded.receipt_number ?? null,
        billing_party_id: p.billing_party_id,
        book_type: p.book_type,
        amount_pkr: amount,
      });
    }
    return { gate_pass_id: passId, lines: done.map((d) => ({ outbound: d.outbound, invoice: d.invoice })), payments };
  }

  /**
   * Dispatch, bill and collect — or fail whole. Order inside the transaction: the
   * withdrawal and its lot lock and move (finalize), the bill gets its default service
   * lines, the total is checked against what the client reviewed, the bill is finalized
   * (JE-01), and the money is recorded against it (JE-02). A refusal at any step leaves
   * no trace of the earlier ones.
   */
  async dispatchAndCollect(caller: CheckoutCaller, id: string, body: DispatchAndCollectRequestType) {
    const solo = await this.authorize(caller, id, body);

    // Two checkouts racing for the numbering locks can deadlock; the loser is safe to rerun.
    for (let attempt = 0; ; attempt++) {
      try {
        // The checkout does many steps (dispatch, bill, two journal entries): more than Prisma's 5 s default.
        return await this.prisma.$transaction((tx) => this.run(tx, caller, id, body, solo), { timeout: 30_000, maxWait: 10_000 });
      } catch (e) {
        if (attempt < 1 && isDeadlock(e)) continue;
        throw e;
      }
    }
  }

  /**
   * Who may run the checkout. A caller holding every key the steps need (the manager path) always
   * may; the refusal names the missing one, before any write. Anyone else qualifies only through
   * the owner's solo switch — cash in full, or credit a standing approval covers, on a PACCI bill
   * with every default charge kept — and is otherwise told a manager must finish the truck.
   * Returns whether the caller is going through the solo door.
   */
  private async authorize(caller: CheckoutCaller, id: string, body: DispatchAndCollectRequestType): Promise<boolean> {
    const need = ['outbound.finalize', 'invoices.manage'];
    if (body.payment.advance_pkr || body.payment.mode !== 'CREDIT') need.push('payments.record');
    if (body.payment.advance_pkr) need.push('billing.view'); // the preview shows the advance only with it
    const missing = need.find((key) => !caller.permissions.has(key));
    if (!missing) return false;

    // A manager-level caller with an owner-customised matrix keeps the plain message; a munshi is
    // told why a manager is needed.
    const refuse = (code: ManagerReasonCode): never => {
      if (caller.permissions.has('outbound.finalize')) throw Errors.FORBIDDEN(`Missing permission: ${missing}`);
      throw Errors.DISPATCH_NEEDS_MANAGER(code);
    };
    // Never through the solo door: "cash in full" would then be a bill with no cash taken.
    if (body.payment.advance_pkr) return refuse('PAYMENT_MODE');

    const ob = await this.prisma.outboundEvent.findFirst({
      where: { id, facilityId: caller.facilityId },
      select: {
        outboundDate: true,
        managerAllows: true,
        managerAllowedAt: true,
        lot: { select: { bookType: true, billingPartyId: true } },
      },
    });
    if (!ob) throw Errors.OUTBOUND_NOT_FOUND();

    const verdict = await this.soloVerdict(this.prisma, caller.facilityId, ob.lot, ob.outboundDate);
    if (!verdict.allowed) return refuse(verdict.code);
    // Beyond cash in full: what the munshi asks for is theirs only if a manager allowed it today (docs/28 O8).
    const refusal = soloAskRefusal(
      { skips: (body.skip_service_charge_ids ?? []).length > 0, mode: body.payment.mode },
      verdict.creditApproved,
      liveAllows(ob),
    );
    if (refusal) return refuse(refusal);
    return true;
  }

  /**
   * May the munshi finish this truck alone? The solo rules are `soloRefusal()` (solo-rule.ts), shared
   * with the managers' waiting list. `creditApproved` says the billing party holds a live standing
   * approval; whether the bill fits under its ceiling is checked at the checkout, under a lock, once the
   * bill is in the ledger.
   */
  private async soloVerdict(
    db: PrismaClient | Prisma.TransactionClient,
    facilityId: string,
    lot: { bookType: string; billingPartyId: string },
    outboundDate: Date,
  ): Promise<{ allowed: true; creditApproved: boolean } | { allowed: false; code: ManagerReasonCode; creditApproved: false }> {
    const code = soloRefusal(await loadSoloContext(db, facilityId), lot, outboundDate);
    if (code) return { allowed: false, code, creditApproved: false };
    const approval = await findActiveApproval(db, facilityId, lot.billingPartyId);
    return { allowed: true, creditApproved: approval != null };
  }

  private async run(
    tx: Prisma.TransactionClient,
    caller: CheckoutCaller,
    id: string,
    body: DispatchAndCollectRequestType,
    solo: boolean,
  ) {
    const { facilityId, userId, role } = caller;

    const locked = (await this.lockLoad(tx, facilityId, [id])).get(id);
    if (!locked) throw Errors.OUTBOUND_NOT_FOUND();
    // Before the advance is looked at: sent twice, the second would find it used up and say "not enough".
    if (locked.status === 'DISPATCHED') throw Errors.OUTBOUND_ALREADY_FINALIZED();
    if (locked.status === 'CANCELLED') throw Errors.OUTBOUND_CANCELLED();
    const [held = []] = body.payment.advance_pkr
      ? await this.payments.holdAdvances(tx, facilityId, role, [
          { partyId: locked.billingPartyId, book: locked.bookType, amountPkr: body.payment.advance_pkr },
        ])
      : [];
    // Two solo credit dispatches for one party must not both pass the ceiling: take the party's
    // credit lock now (after the outbound/lot locks, the order everything else uses) so the second
    // one sees the first one's bill in the ledger. (The document-number locks taken further down
    // happen to serialise two checkouts too, so the race test passes without this lock; it is here
    // so the ceiling does not depend on that.)
    const soloCredit = solo && body.payment.mode === 'CREDIT';
    if (soloCredit) await advisoryXactLock(tx, `${facilityId}:party-credit:${locked.billingPartyId}`);

    // The munshi's ask, again, now the row is locked: a manager may have taken the allowance back, or the day
    // may have turned, since the pre-check (docs/28 O10). The same function the pre-check used.
    let creditAllowedBy: string | null = null;
    if (solo) {
      const fresh = await tx.outboundEvent.findUniqueOrThrow({
        where: { id },
        select: { managerAllows: true, managerAllowedAt: true, managerAllowedBy: true },
      });
      const live = liveAllows(fresh);
      const creditApproved = soloCredit && (await findActiveApproval(tx, facilityId, locked.billingPartyId)) != null;
      const refusal = soloAskRefusal({ skips: (body.skip_service_charge_ids ?? []).length > 0, mode: body.payment.mode }, creditApproved, live);
      if (refusal) throw Errors.DISPATCH_NEEDS_MANAGER(refusal);
      // Credit on a manager's say: this bill is theirs to let go, so no ceiling, and they are the authority on the slip.
      if (soloCredit && live.has('CREDIT')) creditAllowedBy = fresh.managerAllowedBy;
    }

    const done = await this.dispatchLine(tx, caller, {
      outboundId: id,
      expectedTotal: body.expected_total_pkr,
      skipIds: body.skip_service_charge_ids,
      pickedFrom: body.picked_from?.map((p) => ({ rackId: p.rack_id, bags: p.bags })),
      notes: body.notes,
    });
    if (creditAllowedBy) await tx.outboundEvent.update({ where: { id }, data: { creditAllowedBy } });

    // The bill is in the ledger now, so the party's exposure includes it: it must still sit under the ceiling,
    // unless a manager allowed this credit.
    if (soloCredit && !creditAllowedBy) {
      const cover = await standingCreditCover(tx, facilityId, [{ partyId: done.billingPartyId }]);
      if (!cover.covered) throw Errors.DISPATCH_NEEDS_MANAGER('OVER_CREDIT_CEILING');
    }

    const [bill] = await this.payments.applyHeldAdvances(tx, facilityId, userId, held, [{ invoiceId: done.invoiceId, due: done.total }]);
    const due = bill!.due;
    let payment: { id: string; receipt_number: string | null } | null = null;
    if (body.payment.mode !== 'CREDIT' && due > 0.005) {
      const recorded = await this.payments.recordInTransaction(tx, {
        facilityId,
        createdBy: userId,
        role,
        partyId: done.billingPartyId,
        paymentDate: businessDate(),
        amountPkr: due,
        paymentMethod: body.payment.mode,
        referenceNumber: body.payment.reference_number,
        chequeDate: body.payment.cheque_date,
        allocations: [{ target: 'INVOICE', invoice_id: done.invoiceId, allocated_amount_pkr: due }],
      });
      payment = { id: recorded.id, receipt_number: recorded.receipt_number ?? null };
    }

    return { outbound: done.outbound, invoice: done.invoice, payment };
  }

  /**
   * Lock a checkout's withdrawals, then the lots they draw on — each set in id order, so two
   * checkouts that share lots (two trucks each taking part of the same lots) queue instead of
   * deadlocking. The per-line steps lock the same rows again, which a transaction already holding
   * them passes straight through. Lock order everywhere: gate_passes → outbound_events → lots.
   */
  private async lockLoad(
    tx: Prisma.TransactionClient,
    facilityId: string,
    outboundIds: string[],
  ): Promise<Map<string, { lotId: string; status: string; billingPartyId: string; bookType: BookType }>> {
    for (const id of [...outboundIds].sort()) {
      if (!(await lockRow(tx, 'outbound_events', id, facilityId))) throw Errors.OUTBOUND_NOT_FOUND();
    }
    const rows = await tx.outboundEvent.findMany({
      where: { facilityId, id: { in: outboundIds } },
      select: { id: true, lotId: true, status: true, lot: { select: { billingPartyId: true, bookType: true } } },
    });
    for (const lotId of [...new Set(rows.map((r) => r.lotId))].sort()) {
      if (!(await lockRow(tx, 'lots', lotId, facilityId))) throw Errors.LOT_NOT_FOUND();
    }
    return new Map(
      rows.map((r) => [r.id, { lotId: r.lotId, status: r.status, billingPartyId: r.lot.billingPartyId, bookType: r.lot.bookType }]),
    );
  }

  /**
   * One withdrawal of a checkout: dispatch it (the lot moves), give its bill the default service
   * charges, check its total is the one reviewed, and finalize the bill (JE-01). Credit and money
   * are the caller's: a truck settles each party once, over all of its bills. `nameLine` puts the
   * dispatch note in a changed-total refusal, for a truck of several lines.
   */
  private async dispatchLine(
    tx: Prisma.TransactionClient,
    caller: CheckoutCaller,
    line: CheckoutLine,
    opts: { nameLine?: boolean } = {},
  ) {
    const { facilityId, userId } = caller;
    const { outbound, invoiceId } = await this.outbound.finalizeInTransaction(
      tx,
      facilityId,
      line.outboundId,
      line.notes,
      line.pickedFrom,
      userId,
    );
    const ob = await tx.outboundEvent.findUniqueOrThrow({
      where: { id: line.outboundId },
      select: { quantityWithdrawnBags: true, outboundWeightKg: true, dispatchNoteNumber: true },
    });
    const skip = new Set(line.skipIds ?? []);
    const lines = (
      await this.defaultServiceLines(tx, facilityId, {
        bags: ob.quantityWithdrawnBags,
        weightKg: ob.outboundWeightKg == null ? null : Number(ob.outboundWeightKg),
      })
    ).filter((l) => !skip.has(l.serviceChargeId));
    // A charge priced per ton is never billed at zero (docs/27): weigh it, or leave the charge off.
    const unweighed = lines.find((l) => l.needsWeight);
    if (unweighed) {
      throw Errors.OUTBOUND_WEIGHT_REQUIRED(
        `Record the weight of ${ob.dispatchNoteNumber ?? line.outboundId.slice(0, 8)} first: ${unweighed.description} is charged per ton`,
      );
    }
    const total =
      lines.length > 0
        ? await this.invoices.addServiceLinesInTransaction(tx, invoiceId, lines)
        : Number((await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { totalPkr: true } })).totalPkr);

    // What was reviewed is what posts.
    if (Math.abs(total - line.expectedTotal) > 0.005) {
      throw Errors.DISPATCH_TOTAL_CHANGED(
        line.expectedTotal,
        total,
        opts.nameLine ? (ob.dispatchNoteNumber ?? undefined) : undefined,
      );
    }

    const invoice = await this.invoices.finalizeInTransaction(tx, facilityId, invoiceId, userId, {});
    const bill = await tx.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: { billingPartyId: true, bookType: true },
    });
    return {
      outbound,
      invoice,
      invoiceId,
      total,
      billingPartyId: bill.billingPartyId,
      bookType: bill.bookType,
      dispatchNoteNumber: ob.dispatchNoteNumber,
    };
  }

  /** The service charges marked apply_at_dispatch, priced for this withdrawal. */
  private async defaultServiceLines(
    tx: Prisma.TransactionClient,
    facilityId: string,
    load: { bags: number; weightKg: number | null },
  ) {
    const charges = await tx.serviceCharge.findMany({
      where: { facilityId, isActive: true, applyAtDispatch: true },
      orderBy: { name: 'asc' },
    });
    // A charge priced at nothing adds no line: a zero line would be refused at finalize.
    return charges.filter((c) => Number(c.unitPricePkr) > 0).map((c) => {
      const unitPricePkr = Number(c.unitPricePkr);
      const quantity =
        c.unitType === 'FLAT' ? 1 : c.unitType === 'PER_BAG' ? load.bags : tonnes(load.weightKg ?? 0);
      return {
        serviceChargeId: c.id,
        description: c.name,
        quantity,
        unitPricePkr,
        amountPkr: round2(quantity * unitPricePkr),
        // No weight to price it on: never billed at zero, the checkout refuses it (docs/27).
        needsWeight: c.unitType === 'PER_TON' && load.weightKg == null,
      };
    });
  }
}

/** A line that holds its truck (no partial trucks): only legacy DISPUTED; weight is optional (docs/27). */
const NOT_READY = new Set(['DISPUTED']);

const dnOf = (l: { dispatchNoteNumber: string | null; id: string }) => l.dispatchNoteNumber ?? l.id.slice(0, 8);

function truckLine(l: OpenLoadLine) {
  return {
    outbound_id: l.id,
    dispatch_note_number: l.dispatchNoteNumber,
    status: l.status,
    stage: stageOf({ status: l.status, gatePassId: null, invoice: l.invoice }),
    lot_id: l.lot.id,
    lot_number: l.lot.lotNumber,
    marka: l.lot.marka,
    book_type: l.lot.bookType,
    billing_party: l.lot.billingParty,
    owner_party_name: l.ownerPartySnapshot?.name ?? null,
    quantity_withdrawn_bags: l.quantityWithdrawnBags,
    outbound_weight_kg: l.outboundWeightKg == null ? null : Number(l.outboundWeightKg),
    // A booked line no longer holds its truck, so the desk marks one dated before today: it may be
    // a booking left from an earlier visit of the same plate (docs/27).
    outbound_date: l.outboundDate.toISOString().slice(0, 10),
    invoice: l.invoice && {
      id: l.invoice.id,
      invoice_number: l.invoice.invoiceNumber,
      status: l.invoice.status,
      total_pkr: Number(l.invoice.totalPkr),
      balance_due_pkr: round2(Number(l.invoice.totalPkr) - Number(l.invoice.amountPaidPkr)),
    },
  };
}

/** A truck's bills by who pays and on which book: one payment row, and one receipt, per group. */
function groupBills(bills: { outbound_id: string; billing_party: { id: string; name: string }; book_type: BookType; total_pkr: number }[]) {
  const groups = new Map<string, { billing_party: { id: string; name: string }; book_type: BookType; outbound_ids: string[]; total_pkr: number }>();
  for (const b of bills) {
    const key = `${b.billing_party.id}:${b.book_type}`;
    const g = groups.get(key) ?? { billing_party: b.billing_party, book_type: b.book_type, outbound_ids: [], total_pkr: 0 };
    g.outbound_ids.push(b.outbound_id);
    g.total_pkr = round2(g.total_pkr + b.total_pkr);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** The request covers exactly the truck's ready lines, with one payment row per (party, book) among them. */
function checkTruckRequest(lines: OpenLoadLine[], body: TruckDispatchRequestType) {
  const onTruck = new Map(lines.map((l) => [l.id, l]));
  const asked = new Set(body.lines.map((l) => l.outbound_id));
  // Sent again after it went (a retry, or the second of two at once): everything asked for is
  // already dispatched. The desk treats that as done and offers the slip.
  if (asked.size > 0 && [...asked].every((id) => onTruck.get(id)?.status === 'DISPATCHED')) {
    throw Errors.OUTBOUND_ALREADY_FINALIZED('This truck was already checked out');
  }

  const notReady = lines.filter((l) => NOT_READY.has(l.status));
  if (notReady.length > 0) throw Errors.TRUCK_NOT_READY(notReady.map(dnOf));

  const ready = new Map(lines.filter((l) => isReadyToDispatch(l.status)).map((l) => [l.id, l]));
  const missing = [...ready.values()].filter((l) => !asked.has(l.id)).map(dnOf);
  // A line asked for that is no longer ready on this truck, by its dispatch note while the truck still carries it.
  const extra = [...asked].filter((id) => !ready.has(id)).map((id) => (onTruck.has(id) ? dnOf(onTruck.get(id)!) : id.slice(0, 8)));
  if (missing.length > 0 || extra.length > 0 || asked.size !== body.lines.length) {
    throw Errors.TRUCK_LOAD_CHANGED(missing, extra);
  }

  const needed = new Set([...ready.values()].map((l) => `${l.lot.billingParty.id}:${l.lot.bookType}`));
  const given = body.payments.map((p) => `${p.billing_party_id}:${p.book_type}`);
  if (new Set(given).size !== given.length) throw Errors.TRUCK_PAYMENTS_MISMATCH('a party and book is paid twice');
  if (given.some((k) => !needed.has(k))) throw Errors.TRUCK_PAYMENTS_MISMATCH('a payment row is for a party or book not on this truck');
  if ([...needed].some((k) => !given.includes(k))) throw Errors.TRUCK_PAYMENTS_MISMATCH('a party on this truck has no payment row');
}

function isDeadlock(e: unknown): boolean {
  const err = e as { code?: string; message?: string };
  return err?.code === 'P2034' || /deadlock detected|40P01/.test(err?.message ?? '');
}
