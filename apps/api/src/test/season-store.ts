import bcrypt from 'bcryptjs';
import { expect } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PrismaClient, seedChartOfAccounts } from '@coldchain/db';
import { AR_CONTROL_ACCOUNTS, SYSTEM_ACCOUNTS, addDays, businessDate } from '@coldchain/shared';
import { withGuardsDisabled } from './financial-guards';

/**
 * A store of its own for the season tests (docs/32 Stage 10): its own facility, chart of
 * accounts and staff (owner, manager, munshi, gate guard), as a client box has on its first
 * day. Each person calls the API with their own login, so the role rules apply.
 */
export type Caller = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown) => Promise<{ status: number; body: any }>;
export interface SeasonStore {
  id: string;
  owner: Caller;
  manager: Caller;
  munshi: Caller;
  guard: Caller;
}

export const today = () => businessDate();
export const ago = (n: number) => addDays(businessDate(), -n);

export async function createSeasonStore(app: FastifyInstance, prisma: PrismaClient, id: string, name: string): Promise<SeasonStore> {
  await prisma.facility.create({ data: { id, name, city: 'Lahore', settings: { backdating_max_days: null } } });
  await seedChartOfAccounts(prisma, id);
  const passwordHash = await bcrypt.hash('admin123', 10);
  const callers: Record<string, Caller> = {};
  for (const role of ['OWNER', 'MANAGER', 'OPERATOR', 'SECURITY'] as const) {
    const email = `${role.toLowerCase()}-${id.slice(-4)}@season.test`;
    await prisma.user.create({ data: { facilityId: id, email, name: `${name} ${role}`, role, passwordHash } });
    const login = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'x-facility-id': id }, payload: { email, password: 'admin123' } });
    expect(login.statusCode).toBe(200);
    const token = JSON.parse(login.body).data.access_token as string;
    callers[role] = async (method, url, payload) => {
      const res = await app.inject({ method, url, headers: { authorization: `Bearer ${token}`, 'x-facility-id': id }, payload: payload as never });
      const ct = String(res.headers['content-type'] ?? '');
      return { status: res.statusCode, body: ct.includes('json') ? JSON.parse(res.body || '{}') : res.rawPayload };
    };
  }
  return { id, owner: callers['OWNER']!, manager: callers['MANAGER']!, munshi: callers['OPERATOR']!, guard: callers['SECURITY']! };
}

/** Everything a season leaves behind, child rows first. */
export async function removeSeasonStore(prisma: PrismaClient, id: string) {
  await withGuardsDisabled(prisma, async () => {
    const where = { facilityId: id };
    const ids = async (rows: Promise<{ id: string }[]>) => (await rows).map((r) => r.id);
    const lots = await ids(prisma.lot.findMany({ where, select: { id: true } }));
    const invoices = await ids(prisma.invoice.findMany({ where, select: { id: true } }));
    const entries = await ids(prisma.journalEntry.findMany({ where, select: { id: true } }));
    const payments = await ids(prisma.payment.findMany({ where, select: { id: true } }));
    const loans = await ids(prisma.partyLoan.findMany({ where, select: { id: true } }));
    const passes = await ids(prisma.gatePass.findMany({ where, select: { id: true } }));
    const users = await ids(prisma.user.findMany({ where, select: { id: true } }));

    await prisma.lotCountCorrection.deleteMany({ where });
    await prisma.invoice.updateMany({ where: { id: { in: invoices } }, data: { journalEntryId: null, surchargeOfInvoiceId: null } });
    await prisma.payment.updateMany({ where: { id: { in: payments } }, data: { journalEntryId: null } });
    await prisma.partyLoan.updateMany({ where: { id: { in: loans } }, data: { issueJournalEntryId: null, writeOffJournalEntryId: null } });
    await prisma.partyLoanRepayment.updateMany({ where: { loanId: { in: loans } }, data: { journalEntryId: null } });
    await prisma.creditNote.updateMany({ where: { originalInvoiceId: { in: invoices } }, data: { journalEntryId: null } });
    await prisma.journalEntry.updateMany({ where: { id: { in: entries } }, data: { reversedById: null } });
    await prisma.journalEntryLine.deleteMany({ where: { journalEntryId: { in: entries } } });
    await prisma.journalEntry.deleteMany({ where: { id: { in: entries } } });
    await prisma.paymentAllocation.deleteMany({ where: { paymentId: { in: payments } } });
    await prisma.cashHandoverPayment.deleteMany({ where: { paymentId: { in: payments } } });
    await prisma.cashHandover.deleteMany({ where });
    await prisma.payment.deleteMany({ where: { id: { in: payments } } });
    await prisma.partyLoanRepayment.deleteMany({ where: { loanId: { in: loans } } });
    await prisma.partyLoanLot.deleteMany({ where: { loanId: { in: loans } } });
    await prisma.partyLoan.deleteMany({ where: { id: { in: loans } } });
    await prisma.creditNoteLineItem.deleteMany({ where: { creditNote: { originalInvoiceId: { in: invoices } } } });
    await prisma.creditNote.deleteMany({ where: { originalInvoiceId: { in: invoices } } });
    await prisma.invoiceLineItem.deleteMany({ where: { invoiceId: { in: invoices } } });
    await prisma.invoice.deleteMany({ where: { id: { in: invoices } } });
    await prisma.outboundEvent.deleteMany({ where });
    await prisma.gateCountAttempt.deleteMany({ where: { gatePassId: { in: passes } } });
    await prisma.gatePass.deleteMany({ where });
    await prisma.lotMovement.deleteMany({ where: { lotId: { in: lots } } });
    await prisma.lotRackPlacement.deleteMany({ where: { lotId: { in: lots } } });
    await prisma.ownershipHistory.deleteMany({ where: { lotId: { in: lots } } });
    await prisma.lot.updateMany({ where: { id: { in: lots } }, data: { parentLotId: null } });
    await prisma.lot.deleteMany({ where: { id: { in: lots } } });
    await prisma.partyCreditApproval.deleteMany({ where });
    await prisma.party.updateMany({ where, data: { parentArhtiId: null } });
    await prisma.party.deleteMany({ where });
    await prisma.ratePlan.deleteMany({ where });
    await prisma.serviceCharge.deleteMany({ where });
    await prisma.rack.deleteMany({ where });
    await prisma.chamber.deleteMany({ where });
    await prisma.periodLock.deleteMany({ where });
    await prisma.facilitySettingVersion.deleteMany({ where });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: users } } });
    await prisma.auditLog.deleteMany({ where });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.chartOfAccounts.deleteMany({ where });
    await prisma.facility.deleteMany({ where: { id } });
  });
}

/** What the ledger says a client owes: debit less credit on the receivable accounts, posted. */
export async function ledgerOwes(prisma: PrismaClient, facilityId: string, partyId: string, accounts: readonly string[] = AR_CONTROL_ACCOUNTS) {
  const agg = await prisma.journalEntryLine.aggregate({
    where: { facilityId, partyId, accountCode: { in: [...accounts] }, journalEntry: { postingStatus: 'POSTED' } },
    _sum: { debitAmount: true, creditAmount: true },
  });
  return Math.round((Number(agg._sum.debitAmount ?? 0) - Number(agg._sum.creditAmount ?? 0)) * 100) / 100;
}

/**
 * The end-of-season checks every store must pass, computed from the event tables, not from
 * the services' own figures: the books balance, the aging and the statements agree with the
 * ledger, peshgi loans agree with the peshgi account, and the stock on the books is what
 * arrived, less what was dispatched, less what was corrected away.
 */
export async function closeOfSeasonChecks(prisma: PrismaClient, s: SeasonStore, clients: string[]) {
  const tb = await s.owner('GET', '/v1/accounting/trial-balance');
  expect(tb.status).toBe(200);
  expect(tb.body.data.is_balanced).toBe(true);

  const aging = await s.owner('GET', '/v1/reports/receivables-aging');
  expect(aging.status).toBe(200);
  expect(aging.body.data.variance_pkr).toBe(0);

  for (const partyId of clients) {
    const st = await s.owner('GET', `/v1/parties/${partyId}/ledger`);
    expect(st.status).toBe(200);
    expect(st.body.data.closing_balance_pkr).toBe(await ledgerOwes(prisma, s.id, partyId));
    const loans = await prisma.partyLoan.findMany({ where: { facilityId: s.id, partyId, status: 'ACTIVE' }, select: { balanceOutstandingPkr: true } });
    const onLoans = loans.reduce((t, l) => t + Number(l.balanceOutstandingPkr), 0);
    expect(await ledgerOwes(prisma, s.id, partyId, [SYSTEM_ACCOUNTS.PESHGI_LOANS])).toBe(Math.round(onLoans * 100) / 100);
    expect(st.body.data.peshgi_outstanding_pkr).toBe(Math.round(onLoans * 100) / 100);
  }

  // Stock: lots that arrived (not the parts made by a change of owner), less what left by
  // dispatch, less what was corrected away, equals what the books hold.
  const lots = await prisma.lot.findMany({ where: { facilityId: s.id }, select: { quantityBags: true, currentBalanceBags: true, parentLotId: true } });
  const arrived = lots.filter((l) => l.parentLotId === null).reduce((t, l) => t + l.quantityBags, 0);
  const dispatched = (
    await prisma.outboundEvent.aggregate({ where: { facilityId: s.id, status: 'DISPATCHED' }, _sum: { quantityWithdrawnBags: true } })
  )._sum.quantityWithdrawnBags ?? 0;
  const corrected = (await prisma.lotCountCorrection.aggregate({ where: { facilityId: s.id, undoneAt: null }, _sum: { bags: true } }))._sum.bags ?? 0;
  const held = lots.reduce((t, l) => t + l.currentBalanceBags, 0);
  expect(arrived - dispatched - corrected).toBe(held);

  const dash = await s.owner('GET', '/v1/reports/dashboard');
  expect(dash.status).toBe(200);
}
