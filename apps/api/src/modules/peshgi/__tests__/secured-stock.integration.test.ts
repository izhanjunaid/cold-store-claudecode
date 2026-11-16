import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@coldchain/db';
import type { FastifyInstance } from 'fastify';
import { businessDate } from '@coldchain/shared';
import { getTestApp, closeTestApp } from '../../../test/helpers';
import { billingFixture, POTATO_ID, CHAMBER_A } from '../../invoice/__tests__/billing-fixture';

/**
 * Peshgi against stock, and arhti billing (docs/32 section 2.7): a peshgi names the lots
 * that secure it, the store limits what it lends per unit, and the store decides what
 * happens when goods that secure an unpaid peshgi are booked to leave.
 */
const RATE_PLAN = '00000000-0000-0000-0000-000000000500';
const prisma = new PrismaClient();
let app: FastifyInstance;
let fx: Awaited<ReturnType<typeof billingFixture>>;
const today = businessDate();

const setting = (settings: Record<string, unknown>) => fx.call('PATCH', '/v1/facilities/me', fx.tokens.owner, { settings });

async function lot(ownerId: string, units = 10, extra: Record<string, unknown> = {}) {
  const r = await fx.call('POST', '/v1/lots', fx.tokens.operator, {
    owner_party_id: ownerId, commodity_id: POTATO_ID, rate_plan_id: RATE_PLAN, chamber_id: CHAMBER_A, quantity_bags: units, ...extra,
  });
  expect(r.status).toBe(201);
  return r.body.data as { id: string; billing_party_id: string };
}

const peshgi = (partyId: string, amount: number, lotIds?: string[]) =>
  fx.call('POST', '/v1/loans/issue', fx.tokens.owner, {
    party_id: partyId, issue_date: today, principal_pkr: amount, payment_method: 'CASH', ...(lotIds ? { lot_ids: lotIds } : {}),
  });

const book = (lotId: string, units: number, token: string) =>
  fx.call('POST', '/v1/outbound-events', token, { lot_id: lotId, withdrawal_type: 'PARTIAL', quantity_withdrawn_bags: units, outbound_date: today });

const lotPage = async (lotId: string, token = fx.tokens.operator) => (await fx.call('GET', `/v1/lots/${lotId}`, token)).body.data;

beforeAll(async () => {
  app = await getTestApp();
  fx = await billingFixture(app);
});

afterAll(async () => {
  await setting({ peshgi_leave_rule: 'WARN', peshgi_limit_per_unit_pkr: null, bill_farmer_lots_to_arhti: false });
  const parties = await prisma.party.findMany({ where: { name: { startsWith: 'Stock ' } }, select: { id: true } });
  await prisma.partyLoanLot.deleteMany({ where: { loan: { partyId: { in: parties.map((p) => p.id) } } } });
  await prisma.party.updateMany({ where: { id: { in: parties.map((p) => p.id) } }, data: { parentArhtiId: null } });
  await fx.cleanup(prisma);
  await prisma.$disconnect();
  await closeTestApp();
});

describe('peshgi secured on lots', () => {
  it('names the lots that secure it, and only the client’s own lots in storage', async () => {
    const client = await fx.party('Stock Client');
    const stranger = await fx.party('Stock Stranger');
    const mine = await lot(client);
    const theirs = await lot(stranger);

    expect((await peshgi(client, 1000, [theirs.id])).status).toBe(400);
    const ok = await peshgi(client, 1000, [mine.id]);
    expect(ok.status).toBe(201);
    expect(await prisma.partyLoanLot.count({ where: { loanId: ok.body.data.id, lotId: mine.id } })).toBe(1);
  });

  it('the store’s limit per unit caps what is lent against the lots named', async () => {
    expect((await setting({ peshgi_limit_per_unit_pkr: 500 })).status).toBe(200);
    const client = await fx.party('Stock Limit Client');
    const l = await lot(client, 10); // 10 units x Rs 500 = Rs 5,000

    expect((await peshgi(client, 3000, [l.id])).status).toBe(201);
    const over = await peshgi(client, 2500, [l.id]); // 3,000 + 2,500 > 5,000
    expect(over.status).toBe(400);
    expect(over.body.error.message).toMatch(/Rs 500 per unit on 10 units/);
    expect((await peshgi(client, 2000, [l.id])).status).toBe(201);
    // A peshgi that names no lot is not held to the per-unit limit.
    expect((await peshgi(client, 9000)).status).toBe(201);
    await setting({ peshgi_limit_per_unit_pkr: null });
  });
});

describe('when goods that secure an unpaid peshgi are booked to leave', () => {
  it('WARN (the default): the lot says so, without the amount, and the munshi may still book', async () => {
    const client = await fx.party('Stock Warn Client');
    const secured = await lot(client);
    const free = await lot(client);
    expect((await peshgi(client, 4000, [secured.id])).status).toBe(201);

    const page = await lotPage(secured.id);
    expect(page.secured_peshgi_unpaid).toBe(true);
    expect(JSON.stringify(page)).not.toMatch(/4000/);
    // The peshgi names the other lot, so this one is free.
    expect((await lotPage(free.id)).secured_peshgi_unpaid).toBe(false);
    expect((await book(secured.id, 3, fx.tokens.operator)).status).toBe(201);
  });

  it('a peshgi that names no lot is secured by all the client’s goods; once repaid nothing is flagged', async () => {
    const client = await fx.party('Stock All Goods Client');
    const a = await lot(client);
    const loan = await peshgi(client, 1500);
    expect((await lotPage(a.id)).secured_peshgi_unpaid).toBe(true);

    const repaid = await fx.call('POST', `/v1/loans/${loan.body.data.id}/repayments`, fx.tokens.owner, {
      repayment_date: today, amount_pkr: 1500, payment_method: 'CASH', asset_account_code: '1010',
    });
    expect(repaid.status).toBeLessThan(300);
    expect((await lotPage(a.id)).secured_peshgi_unpaid).toBe(false);
  });

  it('MANAGER: the munshi is refused, in words that carry no amount; a manager books it', async () => {
    expect((await setting({ peshgi_leave_rule: 'MANAGER' })).status).toBe(200);
    const client = await fx.party('Stock Manager Client');
    const l = await lot(client);
    await peshgi(client, 7777, [l.id]);

    const refused = await book(l.id, 2, fx.tokens.operator);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('PESHGI_NEEDS_MANAGER');
    expect(refused.body.error.message).not.toMatch(/7777|7,777/);
    expect((await book(l.id, 2, fx.tokens.manager)).status).toBe(201);
    // A lot of the same client that secures nothing leaves as usual.
    const free = await lot(client);
    expect((await book(free.id, 2, fx.tokens.operator)).status).toBe(201);
  });

  it('ALLOW: nothing is flagged and nobody is stopped', async () => {
    expect((await setting({ peshgi_leave_rule: 'ALLOW' })).status).toBe(200);
    const client = await fx.party('Stock Allow Client');
    const l = await lot(client);
    await peshgi(client, 900, [l.id]);
    expect((await lotPage(l.id)).secured_peshgi_unpaid).toBe(false);
    expect((await book(l.id, 2, fx.tokens.operator)).status).toBe(201);
    await setting({ peshgi_leave_rule: 'WARN' });
  });
});

describe('arhti pays for his farmers', () => {
  it('off (the default): a farmer’s lot is billed to the farmer', async () => {
    const arhti = await fx.party('Stock Arhti Off', 'ARHTI');
    const farmer = await fx.party('Stock Farmer Off');
    await prisma.party.update({ where: { id: farmer }, data: { parentArhtiId: arhti } });
    expect((await lot(farmer)).billing_party_id).toBe(farmer);
  });

  it('on: a farmer’s lot is billed to his arhti, unless the form names someone else', async () => {
    expect((await setting({ bill_farmer_lots_to_arhti: true })).status).toBe(200);
    const arhti = await fx.party('Stock Arhti On', 'ARHTI');
    const farmer = await fx.party('Stock Farmer On');
    const loner = await fx.party('Stock Farmer Alone');
    const other = await fx.party('Stock Other Payer');
    await prisma.party.update({ where: { id: farmer }, data: { parentArhtiId: arhti } });

    expect((await lot(farmer)).billing_party_id).toBe(arhti);
    expect((await lot(loner)).billing_party_id).toBe(loner); // no arhti: himself
    expect((await lot(farmer, 10, { billing_party_id: other })).billing_party_id).toBe(other);
    await setting({ bill_farmer_lots_to_arhti: false });
  });
});
