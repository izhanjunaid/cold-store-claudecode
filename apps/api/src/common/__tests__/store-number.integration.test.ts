import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@coldchain/db';
import type { FastifyInstance } from 'fastify';
import { businessDate } from '@coldchain/shared';
import { getTestApp, closeTestApp, TEST_FACILITY_ID } from '../../test/helpers';
import { billingFixture, POTATO_ID, CHAMBER_A } from '../../modules/invoice/__tests__/billing-fixture';

/**
 * A store's own document numbers (docs/32 section 2.9): its code, when the count starts
 * again, and the number to begin at. A paper the store has not set keeps the built-in
 * numbering.
 */
const RATE_PLAN = '00000000-0000-0000-0000-000000000500';
const prisma = new PrismaClient();
let app: FastifyInstance;
let fx: Awaited<ReturnType<typeof billingFixture>>;
let original: unknown;
const today = businessDate();
const yymmdd = today.slice(2).replace(/-/g, '');
// Codes no other suite uses, so numbers left by an earlier run cannot collide.
const tag = String(Date.now()).slice(-4);
const RECEIPT = `R${tag}`;
const LOT = `P${tag}`;
const DN = `D${tag}`;

const numbering = (value: Record<string, unknown>) => fx.call('PATCH', '/v1/facilities/me', fx.tokens.owner, { settings: { numbering: value } });

async function lot(partyId: string) {
  const r = await fx.call('POST', '/v1/lots', fx.tokens.operator, {
    owner_party_id: partyId, commodity_id: POTATO_ID, rate_plan_id: RATE_PLAN, chamber_id: CHAMBER_A, quantity_bags: 10,
  });
  expect(r.status).toBe(201);
  return r.body.data as { id: string; lot_number: string };
}

async function receipt(partyId: string) {
  const r = await fx.call('POST', '/v1/payments', fx.tokens.owner, {
    party_id: partyId, payment_date: today, amount_pkr: 100, payment_method: 'CASH',
  });
  expect(r.status).toBe(201);
  return r.body.data.receipt_number as string;
}

beforeAll(async () => {
  app = await getTestApp();
  fx = await billingFixture(app);
  original = (await prisma.facility.findUniqueOrThrow({ where: { id: TEST_FACILITY_ID } })).settings;
});

afterAll(async () => {
  await fx.cleanup(prisma);
  await prisma.facilitySettingVersion.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
  await prisma.facility.update({ where: { id: TEST_FACILITY_ID }, data: { settings: original as never } });
  await prisma.$disconnect();
  await closeTestApp();
});

describe("a store's own document numbers", () => {
  it('with nothing set, every paper keeps the built-in numbering', async () => {
    const party = await fx.party('Numbering Default Party');
    expect((await lot(party)).lot_number).toMatch(new RegExp(`^LOT-${yymmdd}-\\d{4}$`));
    expect(await receipt(party)).toMatch(/^RCP-\d{6}-\d{4}$/);
  });

  it('one unbroken series carries on from the number the store gives', async () => {
    expect((await numbering({ receipt: { code: RECEIPT, period: 'none', start: 4501, width: 4 } })).status).toBe(200);
    const party = await fx.party('Numbering Series Party');
    expect(await receipt(party)).toBe(`${RECEIPT}-4501`);
    expect(await receipt(party)).toBe(`${RECEIPT}-4502`);
    // Raising the start jumps the series; lowering it never reissues a number.
    await numbering({ receipt: { code: RECEIPT, period: 'none', start: 9000, width: 4 } });
    expect(await receipt(party)).toBe(`${RECEIPT}-9000`);
    await numbering({ receipt: { code: RECEIPT, period: 'none', start: 1, width: 4 } });
    expect(await receipt(party)).toBe(`${RECEIPT}-9001`);
  });

  it('a daily count carries the day, and only the papers set are changed', async () => {
    await numbering({ lot: { code: LOT, period: 'daily', start: 1, width: 3 }, dispatch_note: { code: DN, period: 'monthly', start: 1, width: 4 } });
    const party = await fx.party('Numbering Daily Party');
    const first = await lot(party);
    expect(first.lot_number).toBe(`${LOT}-${yymmdd}-001`);
    expect((await lot(party)).lot_number).toBe(`${LOT}-${yymmdd}-002`);

    const ob = await fx.call('POST', '/v1/outbound-events', fx.tokens.operator, {
      lot_id: first.id, withdrawal_type: 'PARTIAL', quantity_withdrawn_bags: 2, outbound_date: today,
    });
    expect(ob.status).toBe(201);
    expect(ob.body.data.dispatch_note_number).toBe(`${DN}-${today.slice(0, 7).replace('-', '')}-0001`);

    // Receipts were not named in this save, so they are back on the built-in numbering.
    expect(await receipt(party)).toMatch(/^RCP-\d{6}-\d{4}$/);
  });

  it('a change of owner still numbers the new part from the lot it came from', async () => {
    const seller = await fx.party('Numbering Seller');
    const buyer = await fx.party('Numbering Buyer');
    const parent = await lot(seller);
    const t = await fx.call('POST', `/v1/lots/${parent.id}/transfer`, fx.tokens.manager, {
      transfer_type: 'PARTIAL', to_party_id: buyer, quantity_bags: 4, effective_date: today,
    });
    expect(t.status).toBe(201);
    expect(t.body.data.child_lot_number).toBe(`${parent.lot_number}-T1`);
    // The part's number does not disturb the day's count.
    expect((await lot(seller)).lot_number).toMatch(new RegExp(`^${LOT}-${yymmdd}-\\d{3}$`));
  });

  it('refuses a code that is not plain letters and digits', async () => {
    expect((await numbering({ invoice: { code: 'IN-V', period: 'monthly', start: 1, width: 4 } })).status).toBe(400);
    expect((await numbering({ invoice: { code: 'inv', period: 'monthly', start: 1, width: 4 } })).status).toBe(400);
    expect((await numbering({ invoice: { code: 'TOOLONGCODE', period: 'monthly', start: 1, width: 4 } })).status).toBe(400);
  });
});
