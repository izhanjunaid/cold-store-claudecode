import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@coldchain/db';
import type { FastifyInstance } from 'fastify';
import { addDays, businessDate } from '@coldchain/shared';
import { getTestApp, closeTestApp } from '../../../test/helpers';
import { billingFixture, POTATO_ID, CHAMBER_A } from './billing-fixture';

/**
 * "What do I pay to be clear today?" The statement answers for what is in the books; the hisab
 * adds what is not: rent on goods still in the room, bills not finalised, less any advance held.
 */
const RATE_PLAN_MONTHLY = '00000000-0000-0000-0000-000000000500'; // Rs 100 per unit per month
const prisma = new PrismaClient();
let app: FastifyInstance;
let fx: Awaited<ReturnType<typeof billingFixture>>;
const today = businessDate();
const ago = (days: number) => addDays(today, -days);

const statement = async (partyId: string, query = '') =>
  (await fx.call('GET', `/v1/reports/party-statement/${partyId}${query}`, fx.tokens.accountant)).body.data;

async function lot(partyId: string, units: number, inbound: string) {
  const r = await fx.call('POST', '/v1/lots', fx.tokens.operator, {
    owner_party_id: partyId, commodity_id: POTATO_ID, rate_plan_id: RATE_PLAN_MONTHLY, chamber_id: CHAMBER_A,
    quantity_bags: units, inbound_date: inbound,
  });
  expect(r.status).toBe(201);
  return r.body.data as { id: string; lot_number: string };
}

beforeAll(async () => {
  app = await getTestApp();
  fx = await billingFixture(app);
});

afterAll(async () => {
  await fx.cleanup(prisma);
  await prisma.$disconnect();
  await closeTestApp();
});

describe('hisab today on the party statement', () => {
  it('adds the rent of goods in store and takes off an advance held', async () => {
    const partyId = await fx.party('Hisab Farmer');
    const goods = await lot(partyId, 10, ago(45)); // two 30-day blocks begun: 10 × 200
    const advance = await fx.call('POST', '/v1/payments', fx.tokens.accountant, {
      party_id: partyId, payment_date: today, amount_pkr: 500, payment_method: 'CASH', is_advance: true,
    });
    expect(advance.status, JSON.stringify(advance.body)).toBe(201);

    const s = await statement(partyId);
    expect(s.total_owed_pkr).toBe(0); // nothing billed yet: the books alone say he owes nothing
    expect(s.hisab).toMatchObject({
      as_of: today,
      unbilled_rent_pkr: 2000,
      draft_bills_pkr: 0,
      advance_held_pkr: 500,
      settle_today_pkr: 1500,
    });
    expect(s.hisab.goods).toEqual([
      expect.objectContaining({ lot_id: goods.id, lot_number: goods.lot_number, bags: 10, since: ago(45), rent_pkr: 2000 }),
    ]);
    // Reading it bills nothing.
    expect(await prisma.invoice.count({ where: { lotId: goods.id } })).toBe(0);
  });

  it('counts a month-end bill once, as a draft and after it is finalised', async () => {
    const partyId = await fx.party('Hisab Khata');
    await lot(partyId, 10, ago(45));
    const billed = await fx.call('POST', '/v1/billing/rent-bills', fx.tokens.manager, { as_of_date: today, party_id: partyId });
    expect(billed.status, JSON.stringify(billed.body)).toBe(201);
    const [bill] = billed.body.data.invoices;

    const draft = await statement(partyId);
    expect(draft.hisab).toMatchObject({ unbilled_rent_pkr: 0, draft_bills_pkr: 2000, settle_today_pkr: 2000 });

    expect((await fx.call('POST', `/v1/invoices/${bill.invoice_id}/finalize`, fx.tokens.manager, {})).status).toBe(200);
    const final = await statement(partyId);
    expect(final.total_owed_pkr).toBe(2000);
    expect(final.hisab).toMatchObject({ unbilled_rent_pkr: 0, draft_bills_pkr: 0, settle_today_pkr: 2000 });
  });

  it('a truck booked ahead and paid today is clear, whatever date the statement ends on', async () => {
    const partyId = await fx.party('Hisab Booked Ahead');
    const goods = await lot(partyId, 10, ago(5));
    const ob = await fx.call('POST', '/v1/outbound-events', fx.tokens.manager, {
      lot_id: goods.id, withdrawal_type: 'FULL', quantity_withdrawn_bags: 10, outbound_date: addDays(today, 1),
    });
    expect(ob.status, JSON.stringify(ob.body)).toBe(201);
    const url = `/v1/outbound-events/${ob.body.data.id}`;
    const total = (await fx.call('GET', `${url}/checkout-preview`, fx.tokens.manager)).body.data.total_pkr;
    const paid = await fx.call('POST', `${url}/dispatch-and-collect`, fx.tokens.manager, { expected_total_pkr: total, payment: { mode: 'CASH' } });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);

    // The bill carries tomorrow's date and the cash today's: a statement to today shows only the cash.
    const toToday = await statement(partyId, `?date_to=${today}`);
    expect(toToday.total_owed_pkr).toBe(-total);
    expect(toToday.hisab).toMatchObject({ later_dated_pkr: total, settle_today_pkr: 0 });
    const all = await statement(partyId);
    expect(all.total_owed_pkr).toBe(0);
    expect(all.hisab).toMatchObject({ later_dated_pkr: 0, settle_today_pkr: 0 });
  });

  it('is left off a statement that ends before today', async () => {
    const partyId = await fx.party('Hisab Past');
    await lot(partyId, 5, ago(10));
    expect((await statement(partyId, `?date_to=${ago(1)}`)).hisab).toBeNull();
    expect((await statement(partyId, `?date_to=${today}`)).hisab).not.toBeNull();
  });
});
