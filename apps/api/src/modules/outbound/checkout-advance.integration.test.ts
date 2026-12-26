/**
 * The client's khata at the checkout: what they already owe and the advance held for them, shown to
 * whoever may read a khata, and an advance used on the bill being collected. What was reviewed is what
 * posts: the exact advance named, or nothing. The munshi's solo door never opens it.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient } from '@coldchain/db';
import { addDays, businessDate, SYSTEM_ACCOUNTS } from '@coldchain/shared';
import { getTestApp, closeTestApp, loginAsRole, TEST_FACILITY_ID } from '../../test/helpers';
import { billingFixture, CHAMBER_A, POTATO_ID, RATE_PLAN_SEASONAL } from '../invoice/__tests__/billing-fixture';
import { partyBalances, signedBalance } from '../accounting/ledger';
import { buildLoadSlip } from './load-slip';

vi.setConfig({ testTimeout: 45_000 });

const prisma = new PrismaClient();
const today = businessDate();
let fx: Awaited<ReturnType<typeof billingFixture>>;
let security: string;
const passes: string[] = [];

type Book = 'PACCI' | 'KATCHI';

/** A lot of `bags`, all booked to go today; the whole-truck tests give it a plate. */
async function booked(partyId: string, bags: number, opts: { plate?: string; book?: Book } = {}) {
  const token = opts.book === 'KATCHI' ? fx.tokens.owner : fx.tokens.operator;
  const lot = await fx.call('POST', '/v1/lots', token, {
    owner_party_id: partyId, commodity_id: POTATO_ID, rate_plan_id: RATE_PLAN_SEASONAL, chamber_id: CHAMBER_A,
    quantity_bags: bags, inbound_date: addDays(today, -40), ...(opts.book ? { book_type: opts.book } : {}),
  });
  expect(lot.status, JSON.stringify(lot.body)).toBe(201);
  const ob = await fx.call('POST', '/v1/outbound-events', token, {
    lot_id: lot.body.data.id, withdrawal_type: 'FULL', quantity_withdrawn_bags: bags, outbound_date: today,
    ...(opts.plate ? { vehicle_number: opts.plate } : {}),
  });
  expect(ob.status, JSON.stringify(ob.body)).toBe(201);
  return ob.body.data.id as string;
}

async function advance(partyId: string, amount: number, extra: Record<string, unknown> = {}, token = fx.tokens.manager) {
  const r = await fx.call('POST', '/v1/payments', token, {
    party_id: partyId, payment_date: today, amount_pkr: amount, payment_method: 'CASH', is_advance: true, ...extra,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data.id as string;
}

const preview = async (id: string, token = fx.tokens.manager) => {
  const r = await fx.call('GET', `/v1/outbound-events/${id}/checkout-preview`, token);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data;
};
const checkout = (id: string, total: number, payment: Record<string, unknown>, token = fx.tokens.manager) =>
  fx.call('POST', `/v1/outbound-events/${id}/dispatch-and-collect`, token, { expected_total_pkr: total, payment });

const billOf = (id: string) => prisma.invoice.findFirst({ where: { outboundEventId: id } });
/** What is still unpaid on a withdrawal's posted bill. */
const unpaid = async (id: string) => {
  const inv = (await billOf(id))!;
  expect(inv.status).toBe('FINALIZED');
  return Number(inv.totalPkr) - Number(inv.amountPaidPkr);
};
const held = async (partyId: string, book: Book = 'PACCI') =>
  signedBalance(
    (await partyBalances(prisma, { facilityId: TEST_FACILITY_ID, book, partyId, accounts: [SYSTEM_ACCOUNTS.CUSTOMER_ADVANCES] })).get(partyId),
    'CREDIT',
  );
/** Nothing of a refused checkout may stay behind. */
async function expectUntouched(id: string) {
  expect((await prisma.outboundEvent.findUniqueOrThrow({ where: { id } })).status).toBe('PENDING');
  expect(await billOf(id)).toBeNull();
}

async function arrive(plate: string) {
  const r = await fx.call('POST', '/v1/gate-passes/inward', security, { vehicle_number: plate });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  passes.push(r.body.data.id);
  return r.body.data.id as string;
}
const releaseState = async (passId: string) => {
  const r = await fx.call('GET', '/v1/gate-passes?active=true', security);
  return r.body.data.find((g: { id: string }) => g.id === passId)?.release.state;
};

beforeAll(async () => {
  const app = await getTestApp();
  fx = await billingFixture(app);
  security = (await loginAsRole(app, 'SECURITY')).accessToken;
});

afterAll(async () => {
  await fx.call('PATCH', '/v1/facilities/me', fx.tokens.owner, { settings: { dispatch_solo_mode: false } });
  await prisma.outboundEvent.updateMany({ where: { gatePassId: { in: passes } }, data: { gatePassId: null } });
  await prisma.gatePass.deleteMany({ where: { id: { in: passes } } });
  await fx.cleanup(prisma);
  await prisma.$disconnect();
  await closeTestApp();
});

describe('the khata at the checkout', () => {
  it('shows what the client already owes and the advance held, only to those who may read a khata', async () => {
    const party = await fx.party('Khata Preview Party');
    const old = await fx.invoice(party, { bags: 10 });
    await advance(party, 700);
    const id = await booked(party, 20);

    const p = await preview(id);
    // This bill is not in the books yet, so it is not in the old balance.
    expect(p.khata).toEqual({ owed_pkr: old.total, peshgi_pkr: 0, advance_pkr: 700 });
    // The statement says the same.
    const statement = await fx.call('GET', `/v1/parties/${party}/ledger`, fx.tokens.accountant);
    expect(statement.body.data.total_owed_pkr).toBe(p.khata.owed_pkr);

    // The munshi reads the bill, never the khata.
    const munshi = await preview(id, fx.tokens.operator);
    expect(munshi.total_pkr).toBe(p.total_pkr);
    expect(munshi).not.toHaveProperty('khata');
  });

  it('leaves out an advance whose cheque has not cleared: the gate would still count it as owed', async () => {
    const party = await fx.party('Uncleared Advance Party');
    await advance(party, 5000, { payment_method: 'CHEQUE', cheque_date: today, reference_number: 'CHQ-1' });
    const id = await booked(party, 20);
    const p = await preview(id);
    expect(p.khata.advance_pkr).toBe(0);
    const r = await checkout(id, p.total_pkr, { mode: 'CASH', advance_pkr: p.total_pkr });
    expect([r.status, r.body.error.code]).toEqual([409, 'ADVANCE_CHANGED']);
    await expectUntouched(id);
  });
});

describe('an advance used on the bill', () => {
  it('part advance, part cash: the bill is paid, only the rest is collected, and the advance goes down', async () => {
    const party = await fx.party('Part Advance Party');
    // Two advances, the older one used up first.
    const first = await advance(party, 300, { payment_date: addDays(today, -5) });
    const second = await advance(party, 500);
    const id = await booked(party, 20);
    const { total_pkr: total } = await preview(id);
    expect(total).toBeGreaterThan(400);

    const r = await checkout(id, total, { mode: 'CASH', advance_pkr: 400 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await unpaid(id)).toBe(0);
    const cash = await prisma.payment.findUniqueOrThrow({ where: { id: r.body.data.payment.id }, include: { allocations: true } });
    expect([Number(cash.amountPkr), Number(cash.allocations[0]!.allocatedAmountPkr)]).toEqual([total - 400, total - 400]);
    const used = async (paymentId: string) =>
      Number((await prisma.paymentAllocation.aggregate({ where: { paymentId }, _sum: { allocatedAmountPkr: true } }))._sum.allocatedAmountPkr);
    expect([await used(first), await used(second)]).toEqual([300, 100]);
    expect(await held(party)).toBe(400);
    const statement = await fx.call('GET', `/v1/parties/${party}/ledger`, fx.tokens.accountant);
    expect(statement.body.data.closing_balance_pkr).toBe(0);
  });

  it('an advance that covers the whole bill: no receipt is written, and the rest of it stays held', async () => {
    const party = await fx.party('Whole Advance Party');
    await advance(party, 50_000);
    const id = await booked(party, 20);
    const { total_pkr: total } = await preview(id);
    const r = await checkout(id, total, { mode: 'CASH', advance_pkr: total });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.payment).toBeNull();
    expect(await unpaid(id)).toBe(0);
    expect(await held(party)).toBe(50_000 - total);
    expect(await prisma.payment.count({ where: { partyId: party } })).toBe(1);
  });

  it('the day card counts a bill paid from an advance as paid, not as credit given', async () => {
    const party = await fx.party('Day Card Party');
    await advance(party, 400, {}, fx.tokens.owner); // taken by someone else, before this bill
    const id = await booked(party, 20);
    const { total_pkr: total } = await preview(id);
    const mine = async () => {
      const r = await fx.call('GET', '/v1/dispatch/day', fx.tokens.manager);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const rows = r.body.data.rows as { role: string; credit_billed_pkr: number; cash_collected_pkr: number }[];
      const row = rows.find((x) => x.role === 'MANAGER')!;
      return { credit: row.credit_billed_pkr, cash: row.cash_collected_pkr };
    };
    const before = await mine();
    expect((await checkout(id, total, { mode: 'CASH', advance_pkr: 400 })).status).toBe(200);
    const after = await mine();
    expect([after.credit - before.credit, after.cash - before.cash]).toEqual([0, total - 400]);
  });

  it('an advance used the day after leaves the day it went out on credit as it was', async () => {
    const party = await fx.party('Used Later Party');
    // One taken by the owner the day before, one by the same manager on the day itself.
    const [earlier, sameDay] = [await advance(party, 400, {}, fx.tokens.owner), await advance(party, 300)];
    const id = await booked(party, 20);
    const { total_pkr: total } = await preview(id);
    const yesterday = addDays(today, -1);
    const creditOn = async (date: string) => {
      const rows = (await fx.call('GET', `/v1/dispatch/day?date=${date}`, fx.tokens.manager)).body.data.rows;
      return (rows as { role: string; credit_billed_pkr: number }[]).find((x) => x.role === 'MANAGER')!.credit_billed_pkr;
    };
    const before = await creditOn(yesterday);
    expect((await checkout(id, total, { mode: 'CREDIT' })).status).toBe(200);
    // Make it yesterday's checkout, with both advances held then.
    const bill = (await billOf(id))!;
    const noon = new Date(`${yesterday}T07:00:00.000Z`);
    await prisma.payment.update({ where: { id: earlier }, data: { createdAt: new Date(noon.getTime() - 86_400_000) } });
    await prisma.payment.update({ where: { id: sameDay }, data: { createdAt: new Date(noon.getTime() - 3_600_000) } });
    await prisma.invoice.update({ where: { id: bill.id }, data: { finalizedAt: noon } });
    expect((await creditOn(yesterday)) - before).toBe(total);

    for (const [receipt, amount] of [[earlier, 400], [sameDay, 300]] as const) {
      const later = await fx.call('POST', `/v1/payments/${receipt}/allocate`, fx.tokens.manager, {
        allocations: [{ invoice_id: bill.id, allocated_amount_pkr: amount }],
      });
      expect(later.status, JSON.stringify(later.body)).toBe(200);
      expect((await creditOn(yesterday)) - before).toBe(total);
    }
    expect(await unpaid(id)).toBe(total - 700);
  });

  it('one advance used at the checkout and again another day: the day counts only its own part', async () => {
    const party = await fx.party('Used Twice Party');
    const receipt = await advance(party, 700, {}, fx.tokens.owner);
    const id = await booked(party, 20);
    const { total_pkr: total } = await preview(id);
    const credit = async () => {
      const rows = (await fx.call('GET', '/v1/dispatch/day', fx.tokens.manager)).body.data.rows;
      return (rows as { role: string; credit_billed_pkr: number }[]).find((x) => x.role === 'MANAGER')!.credit_billed_pkr;
    };
    const before = await credit();
    expect((await checkout(id, total, { mode: 'CREDIT', advance_pkr: 300 })).status).toBe(200);
    expect((await credit()) - before).toBe(total - 300);

    // Tomorrow's use of the rest: a posted entry cannot be moved, so it is written with its day.
    const bill = (await billOf(id))!;
    const used = await prisma.journalEntry.findFirstOrThrow({ where: { sourceId: receipt, entryType: 'ADVANCE_APPLIED' }, include: { lines: true } });
    await prisma.paymentAllocation.create({ data: { paymentId: receipt, invoiceId: bill.id, allocatedAmountPkr: 400 } });
    await prisma.journalEntry.create({
      data: {
        facilityId: used.facilityId, entryNumber: `T-${receipt.slice(0, 8)}`, entryDate: used.entryDate, entryType: used.entryType, bookType: used.bookType,
        sourceTable: used.sourceTable, sourceId: receipt, description: used.description, periodMonth: used.periodMonth, periodYear: used.periodYear,
        createdBy: used.createdBy, createdAt: new Date(Date.now() + 86_400_000),
        lines: {
          create: used.lines.map((l) => ({
            lineNumber: l.lineNumber, facilityId: used.facilityId, accountCode: l.accountCode, partyId: l.partyId, description: l.description,
            debitAmount: Number(l.debitAmount) ? 400 : 0, creditAmount: Number(l.creditAmount) ? 400 : 0,
          })),
        },
      },
    });
    expect((await credit()) - before).toBe(total - 300);
  });

  it('is not for someone who may not see the khata, on one lot or a whole truck', async () => {
    const party = await fx.party('No Khata Party');
    await advance(party, 50_000);
    const plate = 'ADV-7002';
    const pass = await arrive(plate);
    const id = await booked(party, 20, { plate });
    const { total_pkr: total } = await preview(id);
    const set = await fx.call('PUT', '/v1/permissions', fx.tokens.owner, { overrides: { MANAGER: { grant: [], revoke: ['billing.view'] } } });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    try {
      expect(await preview(id)).not.toHaveProperty('khata');
      const one = await checkout(id, total, { mode: 'CASH', advance_pkr: total });
      expect([one.status, one.body.error?.message]).toEqual([403, 'Missing permission: billing.view']);
      const truck = await fx.call('POST', `/v1/dispatch/trucks/${pass}/dispatch-and-collect`, fx.tokens.manager, {
        lines: [{ outbound_id: id, expected_total_pkr: total }],
        payments: [{ billing_party_id: party, book_type: 'PACCI', mode: 'CASH', advance_pkr: total }],
      });
      expect([truck.status, truck.body.error?.message]).toEqual([403, 'Missing permission: billing.view']);
      await expectUntouched(id);
    } finally {
      await fx.call('POST', '/v1/permissions/reset', fx.tokens.owner);
    }
  });

  it('refuses more than the bill, or more than is held, and writes nothing', async () => {
    const party = await fx.party('Too Much Advance Party');
    await advance(party, 600);
    const id = await booked(party, 20);
    const { total_pkr: total } = await preview(id);
    expect((await checkout(id, total, { mode: 'CASH', advance_pkr: 601 })).body.error.code).toBe('ADVANCE_CHANGED');
    await advance(party, 50_000);
    expect((await checkout(id, total, { mode: 'CASH', advance_pkr: total + 1 })).status).toBe(400);
    await expectUntouched(id);
    expect(await held(party)).toBe(50_600);
  });

  it('the same checkout sent twice, or a cancelled one: says so, never "the advance is not enough"', async () => {
    const party = await fx.party('Sent Twice Party');
    const id = await booked(party, 20);
    const { total_pkr: total } = await preview(id);
    const receipt = await advance(party, total);
    const send = () => checkout(id, total, { mode: 'CASH', advance_pkr: total });
    expect((await send()).status).toBe(200);
    // The advance is used up now: a clerk told so would ask for the money again.
    const again = await send();
    expect([again.status, again.body.error.code]).toEqual([409, 'OUTBOUND_ALREADY_FINALIZED']);
    expect(await prisma.invoice.count({ where: { outboundEventId: id } })).toBe(1);
    expect(await prisma.paymentAllocation.count({ where: { paymentId: receipt } })).toBe(1);

    const gone = await booked(party, 20);
    const cancelled = await fx.call('POST', `/v1/outbound-events/${gone}/cancel`, fx.tokens.manager, { reason: 'Truck did not come' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect((await checkout(gone, total, { mode: 'CASH', advance_pkr: total })).body.error.code).toBe('OUTBOUND_CANCELLED');
  });

  it('two checkouts at once for the same advance: one gets it, the other is refused whole', async () => {
    const party = await fx.party('Raced Advance Party');
    const [a, b] = [await booked(party, 20), await booked(party, 20)];
    const { total_pkr: total } = await preview(a);
    await advance(party, total);
    const done = await Promise.all([a, b].map((id) => checkout(id, total, { mode: 'CASH', advance_pkr: total })));
    expect(done.map((r) => r.status).sort(), JSON.stringify(done.map((r) => r.body))).toEqual([200, 409]);
    const loser = done[0]!.status === 409 ? a : b;
    expect(done.find((r) => r.status === 409)!.body.error.code).toBe('ADVANCE_CHANGED');
    await expectUntouched(loser);
    expect(await held(party)).toBe(0);
  });

  it('a munshi cannot use one, with or without the solo switch', async () => {
    const party = await fx.party('Munshi Advance Party');
    await advance(party, 50_000);
    const id = await booked(party, 20);
    const { total_pkr: total } = await preview(id);
    for (const on of [false, true]) {
      const set = await fx.call('PATCH', '/v1/facilities/me', fx.tokens.owner, { settings: { dispatch_solo_mode: on } });
      expect(set.status).toBe(200);
      for (const advancePkr of [total, 100]) {
        const r = await checkout(id, total, { mode: 'CASH', advance_pkr: advancePkr }, fx.tokens.operator);
        expect([r.status, r.body.error.code]).toEqual([403, 'DISPATCH_NEEDS_MANAGER']);
      }
    }
    await expectUntouched(id);
    // Solo, with cash in full, is still theirs.
    expect((await checkout(id, total, { mode: 'CASH' }, fx.tokens.operator)).status).toBe(200);
    expect(await held(party)).toBe(50_000);
  });

  it('on the informal book only the owner uses one', async () => {
    const party = await fx.party('Katchi Advance Party');
    await advance(party, 50_000, { book_type: 'KATCHI' }, fx.tokens.owner);
    const id = await booked(party, 20, { book: 'KATCHI' });
    const p = await preview(id);
    expect(p.khata.advance_pkr).toBe(50_000);
    // Paid whole from the advance, and part of it with the rest on credit: no cash receipt to stop either.
    for (const payment of [{ mode: 'CASH', advance_pkr: p.total_pkr }, { mode: 'CREDIT', advance_pkr: 100 }]) {
      expect((await checkout(id, p.total_pkr, payment)).status).toBe(403);
    }
    await expectUntouched(id);
    expect((await checkout(id, p.total_pkr, { mode: 'CASH', advance_pkr: p.total_pkr }, fx.tokens.owner)).status).toBe(200);
    expect(await held(party, 'KATCHI')).toBe(50_000 - p.total_pkr);
  });
});

describe('an advance used on a whole truck', () => {
  it('one advance over two bills, the rest in cash on one receipt, and the gate lets the truck go', async () => {
    const party = await fx.party('Truck Advance Party');
    const plate = 'ADV-7001';
    const pass = await arrive(plate);
    await booked(party, 20, { plate });
    await booked(party, 30, { plate });
    await advance(party, 50_000);
    const url = `/v1/dispatch/trucks/${pass}`;
    expect((await fx.call('GET', `${url}/checkout-preview`, fx.tokens.operator)).body.data.groups[0]).not.toHaveProperty('khata');
    const p = (await fx.call('GET', `${url}/checkout-preview`, fx.tokens.manager)).body.data;
    expect(p.groups).toHaveLength(1);
    expect(p.groups[0].khata).toEqual({ owed_pkr: 0, peshgi_pkr: 0, advance_pkr: 50_000 });

    // Covers the larger bill and part of the other, whichever comes first.
    const use = p.total_pkr - 250;
    const body = {
      lines: p.lines.map((l: { outbound_id: string; total_pkr: number }) => ({ outbound_id: l.outbound_id, expected_total_pkr: l.total_pkr })),
      payments: [{ billing_party_id: party, book_type: 'PACCI', mode: 'CASH', advance_pkr: use }],
    };
    // Never through the munshi's door.
    await fx.call('PATCH', '/v1/facilities/me', fx.tokens.owner, { settings: { dispatch_solo_mode: true } });
    const munshi = await fx.call('POST', `${url}/dispatch-and-collect`, fx.tokens.operator, body);
    expect([munshi.status, munshi.body.error.code]).toEqual([403, 'DISPATCH_NEEDS_MANAGER']);

    const r = await fx.call('POST', `${url}/dispatch-and-collect`, fx.tokens.manager, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.payments).toHaveLength(1);
    expect(r.body.data.payments[0].amount_pkr).toBe(250);
    for (const l of p.lines) expect(await unpaid(l.outbound_id)).toBe(0);
    expect(await held(party)).toBe(50_000 - use);
    expect(await releaseState(pass)).toBe('READY');
    // The driver's slip names both receipts, each for what it paid on these bills, and nothing on credit.
    const user = await prisma.user.findFirstOrThrow({ where: { facilityId: TEST_FACILITY_ID }, select: { id: true } });
    const slip = await buildLoadSlip(prisma, TEST_FACILITY_ID, pass, user.id);
    expect(slip.receipts.map((x) => [x.mode, x.amountPkr]).sort()).toEqual([['ADVANCE', use], ['CASH', 250]]);
    expect(slip.credit).toEqual([]);
  });
});
