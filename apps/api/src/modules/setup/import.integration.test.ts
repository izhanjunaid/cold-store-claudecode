import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import bcrypt from 'bcryptjs';
import { PrismaClient, seedChartOfAccounts } from '@coldchain/db';
import type { FastifyInstance } from 'fastify';
import { addDays, businessDate } from '@coldchain/shared';
import { getTestApp, closeTestApp } from '../../test/helpers';
import { withGuardsDisabled } from '../../test/financial-guards';

/**
 * Bringing a store's old records in (docs/32 Stage 9): clients and the stock already in the
 * rooms, on a new store set up from a template. A dry run writes nothing, the same file run
 * twice adds nothing, and rent already paid in the old records is not billed again.
 */
const prisma = new PrismaClient();
const STORE = '00000000-0000-0000-0000-00000000f911';
let app: FastifyInstance;
let call: (method: 'GET' | 'POST', url: string, payload?: unknown) => Promise<{ status: number; body: any }>;
const today = businessDate();
const ago = (d: number) => addDays(today, -d);

async function removeStore() {
  await withGuardsDisabled(prisma, async () => {
    const lots = (await prisma.lot.findMany({ where: { facilityId: STORE }, select: { id: true } })).map((l) => l.id);
    const invoices = (await prisma.invoice.findMany({ where: { facilityId: STORE }, select: { id: true } })).map((i) => i.id);
    const entries = (await prisma.journalEntry.findMany({ where: { facilityId: STORE }, select: { id: true } })).map((e) => e.id);
    const loans = (await prisma.partyLoan.findMany({ where: { facilityId: STORE }, select: { id: true } })).map((l) => l.id);
    await prisma.partyLoan.updateMany({ where: { id: { in: loans } }, data: { issueJournalEntryId: null, writeOffJournalEntryId: null } });
    await prisma.partyLoanRepayment.updateMany({ where: { loanId: { in: loans } }, data: { journalEntryId: null } });
    await prisma.invoice.updateMany({ where: { id: { in: invoices } }, data: { journalEntryId: null } });
    await prisma.journalEntry.updateMany({ where: { id: { in: entries } }, data: { reversedById: null } });
    await prisma.journalEntryLine.deleteMany({ where: { journalEntryId: { in: entries } } });
    await prisma.journalEntry.deleteMany({ where: { id: { in: entries } } });
    await prisma.partyLoanRepayment.deleteMany({ where: { loanId: { in: loans } } });
    await prisma.partyLoanLot.deleteMany({ where: { loanId: { in: loans } } });
    await prisma.partyLoan.deleteMany({ where: { id: { in: loans } } });
    await prisma.invoiceLineItem.deleteMany({ where: { invoiceId: { in: invoices } } });
    await prisma.invoice.deleteMany({ where: { id: { in: invoices } } });
    await prisma.outboundEvent.deleteMany({ where: { lotId: { in: lots } } });
    await prisma.ownershipHistory.deleteMany({ where: { lotId: { in: lots } } });
    await prisma.lotRackPlacement.deleteMany({ where: { lotId: { in: lots } } });
    await prisma.lotMovement.deleteMany({ where: { lotId: { in: lots } } });
    await prisma.lot.deleteMany({ where: { id: { in: lots } } });
    await prisma.party.updateMany({ where: { facilityId: STORE }, data: { parentArhtiId: null } });
    await prisma.party.deleteMany({ where: { facilityId: STORE } });
    await prisma.ratePlan.deleteMany({ where: { facilityId: STORE } });
    await prisma.serviceCharge.deleteMany({ where: { facilityId: STORE } });
    await prisma.chamber.deleteMany({ where: { facilityId: STORE } });
    await prisma.facilitySettingVersion.deleteMany({ where: { facilityId: STORE } });
    const users = (await prisma.user.findMany({ where: { facilityId: STORE }, select: { id: true } })).map((u) => u.id);
    await prisma.refreshToken.deleteMany({ where: { userId: { in: users } } });
    await prisma.auditLog.deleteMany({ where: { facilityId: STORE } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.chartOfAccounts.deleteMany({ where: { facilityId: STORE } });
    await prisma.facility.deleteMany({ where: { id: STORE } });
  });
}

beforeAll(async () => {
  app = await getTestApp();
  await removeStore();
  await prisma.facility.create({ data: { id: STORE, name: 'Import Store', city: 'Lahore', settings: { backdating_max_days: null } } });
  await seedChartOfAccounts(prisma, STORE);
  await prisma.user.create({
    data: { facilityId: STORE, email: 'owner@import.test', name: 'Import Owner', role: 'OWNER', passwordHash: await bcrypt.hash('admin123', 10) },
  });
  const login = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'x-facility-id': STORE }, payload: { email: 'owner@import.test', password: 'admin123' } });
  const token = JSON.parse(login.body).data.access_token as string;
  call = async (method, url, payload) => {
    const res = await app.inject({ method, url, headers: { authorization: `Bearer ${token}`, 'x-facility-id': STORE }, payload: payload as never });
    return { status: res.statusCode, body: JSON.parse(res.body || '{}') };
  };
  expect((await call('POST', '/v1/setup/templates/lahore-fruit-mixed/apply')).status).toBe(201);
}, 60_000);

afterAll(async () => {
  await removeStore();
  await prisma.$disconnect();
  await closeTestApp();
}, 60_000);

const PARTIES = [
  { name: 'Haji Bashir', type: 'farmer', phone: '0300-1110001', arhti: 'Rana Traders' },
  { name: 'Rana Traders', type: 'ARHTI', phone: '0300-1110002' },
  { name: 'Bad Type', type: 'landlord', phone: '0300-1110003' },
  { name: 'Same Phone', type: 'TRADER', phone: '03001110002' },
  { name: 'Orphan', type: 'FARMER', phone: '0300-1110004', arhti: 'Nobody Known' },
];

describe('importing clients', () => {
  it('a dry run checks every row, finds an arhti further down the file, and writes nothing', async () => {
    const r = await call('POST', '/v1/setup/import/parties', { dry_run: true, rows: PARTIES });
    expect(r.status).toBe(200);
    expect(r.body.data.rows.map((x: { status: string }) => x.status)).toEqual(['would create', 'would create', 'error', 'error', 'error']);
    expect(r.body.data.rows[3].message).toMatch(/appears twice/);
    expect(r.body.data.rows[4].message).toMatch(/No arhti called Nobody Known/);
    expect(await prisma.party.count({ where: { facilityId: STORE } })).toBe(0);
  });

  it('a real run creates the good rows, links the farmer to his arhti, and a second run adds nothing', async () => {
    const r = await call('POST', '/v1/setup/import/parties', { dry_run: false, rows: PARTIES });
    expect(r.body.data.counts).toMatchObject({ created: 2, errors: 3 });
    const farmer = await prisma.party.findFirstOrThrow({ where: { facilityId: STORE, name: 'Haji Bashir' } });
    const arhti = await prisma.party.findFirstOrThrow({ where: { facilityId: STORE, name: 'Rana Traders' } });
    expect(farmer.parentArhtiId).toBe(arhti.id);

    const again = await call('POST', '/v1/setup/import/parties', { dry_run: false, rows: PARTIES.slice(0, 2) });
    expect(again.body.data.rows.map((x: { status: string }) => x.status)).toEqual(['kept', 'kept']);
    expect(await prisma.party.count({ where: { facilityId: STORE } })).toBe(2);
  });
});

describe('importing stock already in the rooms', () => {
  const STOCK = [
    { receipt_no: 'OLD-101', owner: '0300-1110001', goods: 'potato', quantity: '10', arrival_date: ago(70), room: 'Potato room', rate_plan: 'Potato — by the month', marka: 'HB', rent_paid_per_unit: '40' },
    { receipt_no: 'OLD-102', owner: 'Haji Bashir', goods: 'Apple', quantity: 25, arrival_date: ago(20), room: 'Fruit room 1', rate_plan: 'Apple — half a month, then months' },
    { receipt_no: 'OLD-103', owner: 'Haji Bashir', goods: 'Apple', quantity: 5, arrival_date: ago(5), room: 'No Such Room', rate_plan: 'Apple — half a month, then months' },
    { receipt_no: 'OLD-104', owner: 'Somebody Else', goods: 'Apple', quantity: 5, arrival_date: ago(5), room: 'Fruit room 1', rate_plan: 'Apple — half a month, then months' },
    { receipt_no: 'OLD-105', owner: 'Haji Bashir', goods: 'Apple', quantity: 0, arrival_date: '20-11-2026', room: 'Fruit room 1', rate_plan: 'x' },
  ];

  it('a dry run reports each row and writes nothing', async () => {
    const r = await call('POST', '/v1/setup/import/stock', { dry_run: true, rows: STOCK });
    expect(r.body.data.rows.map((x: { status: string }) => x.status)).toEqual(['would create', 'would create', 'error', 'error', 'error']);
    expect(r.body.data.rows[2].message).toBe('No room called No Such Room');
    expect(r.body.data.rows[3].message).toBe('No client Somebody Else');
    expect(r.body.data.rows[4].message).toMatch(/quantity/);
    expect(await prisma.lot.count({ where: { facilityId: STORE } })).toBe(0);
  });

  it('creates lots with their real arrival date and old receipt number; a second run adds nothing', async () => {
    const r = await call('POST', '/v1/setup/import/stock', { dry_run: false, rows: STOCK.slice(0, 2) });
    expect(r.body.data.counts).toMatchObject({ created: 2, errors: 0 });
    const lot = await prisma.lot.findFirstOrThrow({ where: { facilityId: STORE, legacyReceiptNumber: 'OLD-101' } });
    expect(lot).toMatchObject({ quantityBags: 10, marka: 'HB' });
    expect(lot.inboundDate.toISOString().slice(0, 10)).toBe(ago(70));
    expect(Number(lot.rentBilledCarriedPkr)).toBe(40);

    const again = await call('POST', '/v1/setup/import/stock', { dry_run: false, rows: STOCK.slice(0, 2) });
    expect(again.body.data.rows.map((x: { status: string }) => x.status)).toEqual(['kept', 'kept']);
    expect(await prisma.lot.count({ where: { facilityId: STORE } })).toBe(2);
  });

  it('rent already paid in the old records is not billed again, through a period bill and a withdrawal', async () => {
    const lot = await prisma.lot.findFirstOrThrow({ where: { facilityId: STORE, legacyReceiptNumber: 'OLD-101' } });
    // 60 days: 2 months x Rs 40, less Rs 40 paid in the old records.
    const period = await call('POST', '/v1/billing/rent-bills', { lot_id: lot.id, as_of_date: ago(10) });
    expect(period.body.data.invoices[0].total_pkr).toBe(10 * 40);

    const ob = await call('POST', '/v1/outbound-events', {
      lot_id: lot.id, withdrawal_type: 'FULL', quantity_withdrawn_bags: 10, outbound_date: today, vehicle_number: 'LEA-1234',
    });
    expect(ob.status).toBe(201);
    const fin = await call('POST', `/v1/outbound-events/${ob.body.data.id}/finalize`, {});
    expect(fin.status).toBe(200);
    const out = await prisma.invoice.findUniqueOrThrow({ where: { id: fin.body.data.invoice_id } });
    // 70 days: 3 months x Rs 40 = 120 a unit; 40 paid before, 40 billed by the period bill.
    expect(Number(out.subTotalPkr)).toBe(10 * 40);
    // The stay cost 120 a unit; this system billed 80 of it, the old records the other 40.
    expect(10 * 40 + Number(out.subTotalPkr)).toBe(10 * (120 - 40));
  });

  it('peshgi still owed: a dry run writes nothing; a real run makes a full peshgi document tied to the ledger', async () => {
    const ROWS = [
      { reference: 'PG-1', client: '0300-1110001', amount_pkr: '5000', issue_date: ago(60), lots: 'OLD-102' },
      { reference: 'PG-2', client: 'Nobody', amount_pkr: '100', issue_date: ago(60) },
      { reference: 'PG-3', client: 'Haji Bashir', amount_pkr: '100', issue_date: ago(60), lots: 'OLD-999' },
    ];
    const dry = await call('POST', '/v1/setup/import/peshgi', { dry_run: true, rows: ROWS });
    expect(dry.body.data.rows.map((x: { status: string }) => x.status)).toEqual(['would create', 'error', 'error']);
    expect(dry.body.data.rows[2].message).toBe('No stock of this client with receipt OLD-999');
    expect(await prisma.partyLoan.count({ where: { facilityId: STORE } })).toBe(0);

    const r = await call('POST', '/v1/setup/import/peshgi', { dry_run: false, rows: ROWS.slice(0, 1) });
    expect(r.body.data.counts).toMatchObject({ created: 1, errors: 0 });
    const loan = await prisma.partyLoan.findFirstOrThrow({ where: { facilityId: STORE, legacyReference: 'PG-1' }, include: { securedLots: true } });
    expect(loan).toMatchObject({ status: 'ACTIVE', sourceAssetAccountCode: '3010' });
    expect(Number(loan.balanceOutstandingPkr)).toBe(5000);
    expect(loan.securedLots).toHaveLength(1);
    // Its issue entry: Dr peshgi loans for the client, Cr opening balance equity; never cash.
    const lines = await prisma.journalEntryLine.findMany({ where: { journalEntryId: loan.issueJournalEntryId! } });
    expect(lines.map((l) => [l.accountCode, Number(l.debitAmount), Number(l.creditAmount)]).sort()).toEqual([
      ['1140', 5000, 0],
      ['3010', 0, 5000],
    ]);

    expect((await call('POST', '/v1/setup/import/peshgi', { dry_run: false, rows: ROWS.slice(0, 1) })).body.data.rows[0].status).toBe('kept');
  });

  it('an imported peshgi is repaid and written off like any other, and the ledger stays tied to the loans', async () => {
    const loan = await prisma.partyLoan.findFirstOrThrow({ where: { facilityId: STORE, legacyReference: 'PG-1' } });
    const paid = await call('POST', `/v1/loans/${loan.id}/repayments`, {
      repayment_date: today, amount_pkr: 1500, payment_method: 'CASH', asset_account_code: '1010',
    });
    expect(paid.status).toBeLessThan(300);
    const peshgiOnLedger = async () => {
      const agg = await prisma.journalEntryLine.aggregate({
        where: { facilityId: STORE, accountCode: '1140', partyId: loan.partyId, journalEntry: { postingStatus: 'POSTED' } },
        _sum: { debitAmount: true, creditAmount: true },
      });
      return Number(agg._sum.debitAmount ?? 0) - Number(agg._sum.creditAmount ?? 0);
    };
    const after = await prisma.partyLoan.findUniqueOrThrow({ where: { id: loan.id } });
    expect(Number(after.balanceOutstandingPkr)).toBe(3500);
    expect(await peshgiOnLedger()).toBe(3500);

    const wo = await call('POST', `/v1/loans/${loan.id}/write-off`, { reason: 'client left the trade' });
    expect(wo.status).toBeLessThan(300);
    expect((await prisma.partyLoan.findUniqueOrThrow({ where: { id: loan.id } })).status).toBe('WRITTEN_OFF');
    expect(await peshgiOnLedger()).toBe(0);
  });

  it('only someone who manages settings may import', async () => {
    const op = await prisma.user.create({
      data: { facilityId: STORE, email: 'munshi@import.test', name: 'Import Munshi', role: 'OPERATOR', passwordHash: await bcrypt.hash('admin123', 10) },
    });
    const login = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'x-facility-id': STORE }, payload: { email: op.email, password: 'admin123' } });
    const token = JSON.parse(login.body).data.access_token as string;
    const res = await app.inject({
      method: 'POST', url: '/v1/setup/import/parties',
      headers: { authorization: `Bearer ${token}`, 'x-facility-id': STORE },
      payload: { dry_run: true, rows: PARTIES },
    });
    expect(res.statusCode).toBe(403);
  });
});
