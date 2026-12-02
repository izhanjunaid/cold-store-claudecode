import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@coldchain/db';
import type { FastifyInstance } from 'fastify';
import { addDays, businessDate } from '@coldchain/shared';
import { getTestApp, closeTestApp, loginAsRole, TEST_FACILITY_ID } from '../../test/helpers';
import { billingFixture, POTATO_ID, CHAMBER_A, RATE_PLAN_SEASONAL } from '../invoice/__tests__/billing-fixture';
import { RevenueAccrualService } from '../accounting/revenue-accrual.service';
import { JournalEntryService } from '../accounting/journal-entry.service';
import { PeriodLockService } from '../accounting/period-lock.service';

/**
 * Count corrections (docs/32 Stage 8, docs/31 Q-1, X-2): units taken off a lot because they
 * were found short, rotted, miscounted, or left unclaimed. The rent they owed up to the day is
 * billed (or waived with a reason), the racks never hold more than the lot, reserved units
 * stay reserved, and a correction can be undone while its bill is a draft.
 */
const RATE_PLAN_MONTHLY = '00000000-0000-0000-0000-000000000500'; // Rs 100 per unit per month
const RACK_A1 = '00000000-0000-0000-0000-000000000210';
const RACK_A2 = '00000000-0000-0000-0000-000000000211';
const prisma = new PrismaClient();
let app: FastifyInstance;
let fx: Awaited<ReturnType<typeof billingFixture>>;
let security: string;
let original: unknown;
const today = businessDate();
const ago = (d: number) => addDays(today, -d);

async function lot(partyId: string, units: number, inbound: string, ratePlanId = RATE_PLAN_MONTHLY, extra: Record<string, unknown> = {}) {
  const r = await fx.call('POST', '/v1/lots', fx.tokens.manager, {
    owner_party_id: partyId, commodity_id: POTATO_ID, rate_plan_id: ratePlanId, chamber_id: CHAMBER_A,
    quantity_bags: units, inbound_date: inbound, ...extra,
  });
  expect(r.status).toBe(201);
  return r.body.data.id as string;
}

const correct = (lotId: string, body: Record<string, unknown>, token = fx.tokens.manager) =>
  fx.call('POST', `/v1/lots/${lotId}/count-corrections`, token, body);
const undo = (lotId: string, id: string, token = fx.tokens.manager) =>
  fx.call('POST', `/v1/lots/${lotId}/count-corrections/${id}/undo`, token, { reason: 'entered by mistake' });
const lotRow = (id: string) => prisma.lot.findUniqueOrThrow({ where: { id } });
const bill = (id: string) => prisma.invoice.findUniqueOrThrow({ where: { id }, include: { lineItems: true } });

async function withdraw(lotId: string, units: number, date: string) {
  const balance = (await lotRow(lotId)).currentBalanceBags;
  const ob = await fx.call('POST', '/v1/outbound-events', fx.tokens.manager, {
    lot_id: lotId, withdrawal_type: units === balance ? 'FULL' : 'PARTIAL', quantity_withdrawn_bags: units, outbound_date: date,
  });
  expect(ob.status).toBe(201);
  const fin = await fx.call('POST', `/v1/outbound-events/${ob.body.data.id}/finalize`, fx.tokens.manager, {});
  expect(fin.status).toBe(200);
  return Number((await bill(fin.body.data.invoice_id)).subTotalPkr);
}

beforeAll(async () => {
  app = await getTestApp();
  fx = await billingFixture(app);
  security = (await loginAsRole(app, 'SECURITY')).accessToken;
  original = (await prisma.facility.findUniqueOrThrow({ where: { id: TEST_FACILITY_ID } })).settings;
});

afterAll(async () => {
  await prisma.facility.update({ where: { id: TEST_FACILITY_ID }, data: { settings: original as never } });
  await fx.cleanup(prisma);
  await prisma.$disconnect();
  await closeTestApp();
});

describe('correcting a lot’s count', () => {
  it('takes the units off, records why and who bears it, and bills the rent they owed to that day', async () => {
    const party = await fx.party('Correction Rot Party');
    const id = await lot(party, 10, ago(40));
    const r = await correct(id, { bags: 3, reason: 'ROT', borne_by: 'CLIENT', note: 'wet corner' });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ bags: 3, reason: 'ROT', borne_by: 'CLIENT', correction_date: today, note: 'wet corner', undone_at: null });

    expect((await lotRow(id)).currentBalanceBags).toBe(7);
    // 40 days = 2 months x Rs 100 on the 3 units, billed to the client as a DRAFT, not as a period bill.
    const b = await bill(r.body.data.rent_invoice_id);
    expect(b).toMatchObject({ status: 'DRAFT', billingPartyId: party, rentPeriodBill: false, outboundEventId: null });
    expect(Number(b.subTotalPkr)).toBe(3 * 2 * 100);
  });

  it('the rent can be waived, with a reason', async () => {
    const party = await fx.party('Correction Waive Party');
    const id = await lot(party, 10, ago(40));
    expect((await correct(id, { bags: 2, reason: 'SHORTAGE', rent: 'WAIVE' })).status).toBe(400);
    const r = await correct(id, { bags: 2, reason: 'SHORTAGE', borne_by: 'STORE', rent: 'WAIVE', rent_waived_reason: 'our loss, no rent' });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ rent_invoice_id: null, rent_waived_reason: 'our loss, no rent', borne_by: 'STORE' });
  });

  it('racks never hold more than the lot, and the trim shows on the timeline as a correction', async () => {
    const party = await fx.party('Correction Rack Party');
    const id = await lot(party, 10, ago(10));
    const placed = await fx.call('PUT' as never, `/v1/lots/${id}/placements`, fx.tokens.manager, {
      placements: [{ rack_id: RACK_A1, bags: 7 }, { rack_id: RACK_A2, bags: 3 }],
    });
    expect(placed.status).toBe(200);
    expect((await correct(id, { bags: 4, reason: 'ROT' })).status).toBe(201);
    const racks = await prisma.lotRackPlacement.findMany({ where: { lotId: id } });
    expect(racks.reduce((s, p) => s + p.bags, 0)).toBe(6);
    expect(racks.find((p) => p.rackId === RACK_A1)?.bags).toBe(3); // the fullest rack first
    const moves = await prisma.lotMovement.findMany({ where: { lotId: id, movementType: 'COUNT_CORRECTION' } });
    expect(moves.reduce((s, m) => s + m.bags, 0)).toBe(4);
    expect(moves[0]!.reason).toBe('Count corrected: Rotted or spoiled');
  });

  it('units booked on a withdrawal that has not left cannot be corrected away', async () => {
    const party = await fx.party('Correction Reserved Party');
    const id = await lot(party, 10, ago(5));
    const ob = await fx.call('POST', '/v1/outbound-events', fx.tokens.manager, {
      lot_id: id, withdrawal_type: 'PARTIAL', quantity_withdrawn_bags: 8, outbound_date: today,
    });
    expect(ob.status).toBe(201);
    const refused = await correct(id, { bags: 3, reason: 'SHORTAGE' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('LOT_BALANCE_RESERVED');
    expect((await correct(id, { bags: 2, reason: 'SHORTAGE' })).status).toBe(201);
  });

  it('correcting away everything closes the lot; nothing more can be done to it', async () => {
    const party = await fx.party('Correction Unclaimed Party');
    const id = await lot(party, 5, ago(20));
    const r = await correct(id, { bags: 5, reason: 'UNCLAIMED', note: 'owner never came; disposed' });
    expect(r.status).toBe(201);
    expect(await lotRow(id)).toMatchObject({ status: 'CLOSED', currentBalanceBags: 0 });
    expect((await correct(id, { bags: 1, reason: 'ROT' })).status).toBe(409);
  });

  it('no date ahead, and none before the goods were in', async () => {
    const party = await fx.party('Correction Date Party');
    const id = await lot(party, 5, ago(3));
    expect((await correct(id, { bags: 1, reason: 'ROT', correction_date: addDays(today, 1) })).status).toBe(422);
    expect((await correct(id, { bags: 1, reason: 'ROT', correction_date: ago(10) })).status).toBe(400);
  });

  it('a season already billed to a previous owner is not billed again', async () => {
    const seller = await fx.party('Correction Season Seller');
    const buyer = await fx.party('Correction Season Buyer');
    const id = await lot(seller, 10, ago(30), RATE_PLAN_SEASONAL);
    expect((await fx.call('POST', `/v1/lots/${id}/transfer`, fx.tokens.manager, { transfer_type: 'FULL', to_party_id: buyer, effective_date: ago(10) })).status).toBe(201);
    const r = await correct(id, { bags: 2, reason: 'ROT' });
    expect(r.status).toBe(201);
    expect(r.body.data.rent_invoice_id).toBeNull();
  });
});

describe('no unit-day is billed twice or missed', () => {
  it('a period bill, a correction and a withdrawal add up to each unit’s own stay', async () => {
    const party = await fx.party('Correction Sum Party');
    const id = await lot(party, 10, ago(70));
    const period = await fx.call('POST', '/v1/billing/rent-bills', fx.tokens.manager, { lot_id: id, as_of_date: ago(40) });
    expect(period.body.data.invoices[0].total_pkr).toBe(10 * 100); // 30 days: 1 month on 10 units

    const r = await correct(id, { bags: 3, reason: 'ROT', correction_date: ago(20) });
    expect(Number((await bill(r.body.data.rent_invoice_id)).subTotalPkr)).toBe(3 * 1 * 100); // 50 days: 2 months, 1 billed

    const out = await withdraw(id, 7, today); // 70 days: 3 months, 1 billed
    expect(out).toBe(7 * 2 * 100);
    // 3 units x 2 months + 7 units x 3 months
    expect(10 * 100 + 3 * 100 + out).toBe(3 * 2 * 100 + 7 * 3 * 100);
  });
});

describe('undoing a correction', () => {
  it('while its bill is a draft: the units come back unplaced, the bill is void, a closed lot reopens', async () => {
    const party = await fx.party('Correction Undo Party');
    const id = await lot(party, 4, ago(20));
    const r = await correct(id, { bags: 4, reason: 'SHORTAGE' });
    expect((await lotRow(id)).status).toBe('CLOSED');

    const u = await undo(id, r.body.data.id);
    expect(u.status).toBe(200);
    expect(u.body.data.undone_at).not.toBeNull();
    expect(await lotRow(id)).toMatchObject({ status: 'ACTIVE', currentBalanceBags: 4 });
    expect((await bill(r.body.data.rent_invoice_id)).status).toBe('VOID');
    expect((await undo(id, r.body.data.id)).status).toBe(409);
  });

  it('refused once its bill is finalised', async () => {
    const party = await fx.party('Correction Final Party');
    const id = await lot(party, 6, ago(20));
    const r = await correct(id, { bags: 2, reason: 'ROT' });
    expect((await fx.call('POST', `/v1/invoices/${r.body.data.rent_invoice_id}/finalize`, fx.tokens.manager, {})).status).toBe(200);
    const refused = await undo(id, r.body.data.id);
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/credit note/);
    expect((await lotRow(id)).currentBalanceBags).toBe(4);
  });
});

describe('who may correct a count', () => {
  it('a munshi may not by default; the gate guard never sees corrections', async () => {
    const party = await fx.party('Correction Perm Party');
    const id = await lot(party, 5, ago(5));
    expect((await correct(id, { bags: 1, reason: 'ROT' }, fx.tokens.operator)).status).toBe(403);
    expect((await fx.call('GET', `/v1/lots/${id}/count-corrections`, security)).status).toBe(403);
    expect((await correct(id, { bags: 1, reason: 'ROT' })).status).toBe(201);
    const list = await fx.call('GET', `/v1/lots/${id}/count-corrections`, fx.tokens.operator);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
  });
});

describe('the monthly accrual counts only what is left', () => {
  it('a lot corrected in a month is accrued at its count after the correction', async () => {
    const facility = await prisma.facility.findUniqueOrThrow({ where: { id: TEST_FACILITY_ID } });
    await prisma.facility.update({
      where: { id: TEST_FACILITY_ID },
      data: { settings: { ...(facility.settings as object), revenue_accrual: { start_date: '2025-07-01' } } },
    });
    const party = await fx.party('Correction Accrual Party');
    const inbound = ago(70);
    const id = await lot(party, 10, inbound);
    const day = ago(35);
    expect((await correct(id, { bags: 4, reason: 'ROT', correction_date: day })).status).toBe(201);

    const accrual = new RevenueAccrualService(prisma, new JournalEntryService(prisma, new PeriodLockService(prisma)));
    const monthOf = (iso: string) => ({ y: Number(iso.slice(0, 4)), m: Number(iso.slice(5, 7)) });
    const at = monthOf(day);
    const share = (await accrual.preview(TEST_FACILITY_ID, at.y, at.m)).lots.find((l) => l.lot_id === id);
    expect(share?.bags).toBe(6);
    // The month before the correction, if the goods were in by its end, still had all 10.
    const prev = at.m === 1 ? { y: at.y - 1, m: 12 } : { y: at.y, m: at.m - 1 };
    const before = (await accrual.preview(TEST_FACILITY_ID, prev.y, prev.m)).lots.find((l) => l.lot_id === id);
    if (before) expect(before.bags).toBe(10);
  });
});
