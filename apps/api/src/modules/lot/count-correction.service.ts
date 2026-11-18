import type { Prisma, PrismaClient } from '@coldchain/db';
import {
  COUNT_CORRECTION_REASON_LABEL,
  addDays,
  businessDate,
  fromIsoDate,
  toIsoDate,
  type CreateCountCorrectionRequestType,
} from '@coldchain/shared';
import { Errors, AppError } from '../../common/errors';
import { assertKatchiWriteAllowed } from '../accounting/book-gate';
import { settingsOn } from '../facility/settings-store';
import { buildUnitsRemovedBill } from '../invoice/invoice.builder';
import { billingPeriodStart } from '../invoice/storage-charge';
import { openReservation } from '../outbound/reservation';
import { reconcileWithdrawal } from './placement.service';

/**
 * Count corrections (docs/32 Stage 8, docs/31 Q-1 and X-2): units taken off a lot because
 * they were found short, rotted, were counted wrong at arrival, or were left unclaimed.
 *
 * A correction is never edited or deleted. Undoing one puts the units back (unplaced) and
 * voids its rent bill, and is allowed only while that bill is still a draft: once it is
 * finalised the bill is corrected with a credit note like any other.
 *
 * Nothing is posted to the books for who bears the loss: whether a store ever compensates
 * a client is open (questionnaire question 24). The rent the removed units owed is billed,
 * unless the manager waives it with a reason.
 */
type User = { userId: string; role: string; canBackdate: boolean };

const correctionInclude = {
  author: { select: { name: true } },
  rentInvoice: { select: { id: true, invoiceNumber: true, status: true, totalPkr: true } },
} satisfies Prisma.LotCountCorrectionInclude;

type CorrectionRow = Prisma.LotCountCorrectionGetPayload<{ include: typeof correctionInclude }>;

function format(c: CorrectionRow) {
  return {
    id: c.id,
    lot_id: c.lotId,
    correction_date: toIsoDate(c.correctionDate),
    // A stock quantity: `bags` is a blind key, so the gate guard never reads it.
    bags: c.bags,
    reason: c.reason,
    reason_label: COUNT_CORRECTION_REASON_LABEL[c.reason as keyof typeof COUNT_CORRECTION_REASON_LABEL] ?? c.reason,
    borne_by: c.borneBy,
    note: c.note,
    rent_invoice_id: c.rentInvoiceId,
    rent_invoice_number: c.rentInvoice?.invoiceNumber ?? null,
    rent_invoice_status: c.rentInvoice?.status ?? null,
    rent_waived_reason: c.rentWaivedReason,
    created_by_name: c.author.name,
    created_at: c.createdAt.toISOString(),
    undone_at: c.undoneAt?.toISOString() ?? null,
    undo_reason: c.undoReason,
  };
}

export class CountCorrectionService {
  constructor(private prisma: PrismaClient) {}

  async list(facilityId: string, lotId: string) {
    const rows = await this.prisma.lotCountCorrection.findMany({
      where: { facilityId, lotId },
      include: correctionInclude,
      orderBy: [{ correctionDate: 'desc' }, { createdAt: 'desc' }],
    });
    return rows.map(format);
  }

  async create(facilityId: string, user: User, lotId: string, body: CreateCountCorrectionRequestType) {
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      // The lot first, then (inside reconcileWithdrawal) its placements: the order every writer uses.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM lots WHERE id = ${lotId}::uuid AND facility_id = ${facilityId}::uuid FOR UPDATE`;
      if (locked.length === 0) throw Errors.LOT_NOT_FOUND();
      const lot = await tx.lot.findUniqueOrThrow({
        where: { id: lotId },
        include: { ownershipHistory: { select: { eventType: true, effectiveDate: true } } },
      });
      if (lot.status !== 'ACTIVE') throw Errors.LOT_CLOSED();
      assertKatchiWriteAllowed(user.role, lot.bookType);

      // The day it was found: not ahead, not before the present owner's stay began, and
      // further back than the backdating window only with entries.backdate.
      const today = businessDate();
      const day = body.correction_date ?? today;
      if (day > today) throw Errors.DATE_IN_FUTURE('correction_date');
      if (day < toIsoDate(billingPeriodStart(lot))) {
        throw Errors.VALIDATION_ERROR("The correction date is before the present owner's goods were in the store", 'correction_date');
      }
      const maxBack = (await settingsOn(tx, facilityId)).backdating_max_days;
      if (maxBack !== null && !user.canBackdate && day < addDays(today, -maxBack)) {
        throw Errors.BACKDATING_LIMIT_EXCEEDED(maxBack);
      }

      // Units booked on a withdrawal that has not left belong to that booking.
      const reserved = await openReservation(tx, facilityId, lotId);
      const free = lot.currentBalanceBags - reserved.bags;
      if (body.bags > free) {
        if (reserved.bags > 0) throw Errors.LOT_BALANCE_RESERVED(Math.max(0, free), reserved.dispatchNotes, 'bags');
        throw Errors.LOT_BALANCE_INSUFFICIENT(lot.currentBalanceBags, body.bags);
      }

      const asOf = fromIsoDate(day);
      const bill =
        body.rent === 'BILL'
          ? await buildUnitsRemovedBill(tx, { facilityId, lotId, units: body.bags, asOf, createdBy: user.userId })
          : null;

      const newBalance = lot.currentBalanceBags - body.bags;
      await tx.lot.update({
        where: { id: lotId },
        data: { currentBalanceBags: newBalance, ...(newBalance === 0 ? { status: 'CLOSED', closedAt: asOf } : {}) },
      });
      const label = COUNT_CORRECTION_REASON_LABEL[body.reason];
      // Racks never hold more than the lot: the fullest are trimmed first, as at dispatch.
      await reconcileWithdrawal(tx, {
        facilityId,
        lotId,
        chamberId: lot.chamberId,
        newBalance,
        withdrawnBags: body.bags,
        movedBy: user.userId,
        movementType: 'COUNT_CORRECTION',
        reason: `Count corrected: ${label}`,
      });

      const row = await tx.lotCountCorrection.create({
        data: {
          facilityId,
          lotId,
          correctionDate: asOf,
          bags: body.bags,
          reason: body.reason,
          borneBy: body.borne_by,
          note: body.note || null,
          rentInvoiceId: bill?.id ?? null,
          rentWaivedReason: body.rent === 'WAIVE' ? body.rent_waived_reason ?? null : null,
          createdBy: user.userId,
        },
        include: correctionInclude,
      });
      return format(row);
    });
  }

  async undo(facilityId: string, userId: string, role: string, lotId: string, correctionId: string, reason: string) {
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const correction = await tx.lotCountCorrection.findFirst({ where: { id: correctionId, lotId, facilityId } });
      if (!correction) throw new AppError('COUNT_CORRECTION_NOT_FOUND', 'Count correction does not exist', 404);
      if (correction.undoneAt) throw new AppError('COUNT_CORRECTION_UNDONE', 'This correction is already undone', 409);

      // The bill first (a finaliser locks it), then the lot.
      if (correction.rentInvoiceId) {
        await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${correction.rentInvoiceId}::uuid FOR UPDATE`;
      }
      await tx.$queryRaw`SELECT id FROM lots WHERE id = ${lotId}::uuid AND facility_id = ${facilityId}::uuid FOR UPDATE`;
      const lot = await tx.lot.findUniqueOrThrow({ where: { id: lotId } });
      assertKatchiWriteAllowed(role, lot.bookType);

      // Units come back to the owner they were taken from; after a change of owner that is not known.
      const laterOwner = await tx.ownershipHistory.count({ where: { lotId, createdAt: { gt: correction.createdAt } } });
      if (laterOwner > 0) {
        throw new AppError(
          'COUNT_CORRECTION_NOT_UNDOABLE',
          'The lot has changed owner since this correction, so its units cannot be put back. Correct it with a new entry.',
          409,
        );
      }

      if (correction.rentInvoiceId) {
        const bill = await tx.invoice.findUniqueOrThrow({ where: { id: correction.rentInvoiceId } });
        if (bill.status === 'DRAFT') {
          await tx.invoice.update({
            where: { id: bill.id },
            data: { status: 'VOID', voidedAt: new Date(), voidedBy: userId, voidReason: `Count correction undone: ${reason}` },
          });
        } else if (bill.status !== 'VOID') {
          throw new AppError(
            'COUNT_CORRECTION_NOT_UNDOABLE',
            'The rent bill of this correction is already finalised. Correct that bill with a credit note, then record the units again.',
            409,
          );
        }
      }

      // Back to the lot, unplaced: nobody knows which rack they are on now.
      await tx.lot.update({
        where: { id: lotId },
        data: {
          currentBalanceBags: { increment: correction.bags },
          ...(lot.status === 'CLOSED' ? { status: 'ACTIVE', closedAt: null } : {}),
        },
      });
      const row = await tx.lotCountCorrection.update({
        where: { id: correction.id },
        data: { undoneAt: new Date(), undoneBy: userId, undoReason: reason },
        include: correctionInclude,
      });
      return format(row);
    });
  }
}
