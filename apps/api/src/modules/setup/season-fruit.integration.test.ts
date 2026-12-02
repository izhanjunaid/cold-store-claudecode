import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient } from '@coldchain/db';
import type { FastifyInstance } from 'fastify';
import { getTestApp, closeTestApp } from '../../test/helpers';
import { ago, closeOfSeasonChecks, createSeasonStore, removeSeasonStore, today, type SeasonStore } from '../../test/season-store';

vi.mock('../pdf/pdf.service', async (importOriginal) => {
  const real = await importOriginal<typeof import('../pdf/pdf.service')>();
  const paper = <A extends unknown[]>(html: (...a: A) => string) => async (...a: A) => {
    expect(html(...a).length).toBeGreaterThan(200);
    return Buffer.from('%PDF-1.4 season\n');
  };
  return {
    ...real,
    renderStorageReceipt: paper(real.renderStorageReceiptHtml),
    renderDispatchNote: paper(real.renderDispatchNoteHtml),
    renderInvoice: paper(real.renderInvoiceHtml),
    renderPartyStatement: paper(real.renderPartyStatementHtml),
    renderLoanAcknowledgment: paper(real.renderLoanAcknowledgmentHtml),
  };
});

/**
 * Season 2 (docs/32 Stage 10): a Lahore fruit and mixed store set up from its template alone.
 *
 * Apples: half a month for the first 15 days, then whole months, then the days left over, at
 * Rs 30 a crate a month (Rs 1 a day). Potatoes: Rs 40 a bag a month, a started month counted
 * whole. A farmer's lots are billed to his arhti, the desk books only trucks the gate has
 * logged in, and peshgi against stock is a warning. Every figure is worked out by hand.
 */
const prisma = new PrismaClient();
const STORE = '00000000-0000-0000-0000-00000000fa02';
let app: FastifyInstance;
let s: SeasonStore;
const ids: Record<string, string> = {};
const PLATE = 'LEB-2001';

async function finalize(invoiceId: string) {
  const r = await s.manager('POST', `/v1/invoices/${invoiceId}/finalize`, {});
  expect(r.status).toBe(200);
  return Number(r.body.data.total_pkr);
}
async function dispatch(lotId: string, type: 'FULL' | 'PARTIAL', bags: number, date: string) {
  const booked = await s.munshi('POST', '/v1/outbound-events', {
    lot_id: lotId, withdrawal_type: type, quantity_withdrawn_bags: bags, outbound_date: date, vehicle_number: PLATE,
  });
  expect(booked.status, JSON.stringify(booked.body)).toBe(201);
  const fin = await s.manager('POST', `/v1/outbound-events/${booked.body.data.id}/finalize`, {});
  expect(fin.status).toBe(200);
  return { outboundId: booked.body.data.id as string, invoiceId: fin.body.data.invoice_id as string };
}
const billedTo = async (invoiceId: string) => (await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).billingPartyId;

beforeAll(async () => {
  app = await getTestApp();
  await removeSeasonStore(prisma, STORE);
  s = await createSeasonStore(app, prisma, STORE, 'Season Fruit Store');
}, 60_000);

afterAll(async () => {
  await removeSeasonStore(prisma, STORE);
  await prisma.$disconnect();
  await closeTestApp();
}, 60_000);

describe('Season 2: Lahore fruit and mixed store, set up from its template alone', () => {
  it('the owner sets the store up and brings in an arhti, his farmer and a trader', async () => {
    const applied = await s.owner('POST', '/v1/setup/templates/lahore-fruit-mixed/apply');
    expect(applied.status).toBe(201);
    for (const g of applied.body.data.goods) ids[g.name.toLowerCase()] = g.id;
    for (const p of applied.body.data.rate_plans) ids[p.name.startsWith('Apple') ? 'applePlan' : 'potatoPlan'] = p.id;
    for (const room of ['Fruit room 1', 'Potato room']) {
      ids[room] = (await prisma.chamber.findFirstOrThrow({ where: { facilityId: STORE, name: room } })).id;
    }
    const imported = await s.owner('POST', '/v1/setup/import/parties', {
      dry_run: false,
      rows: [
        { name: 'Haji Karim', type: 'FARMER', phone: '0300-3000002', arhti: 'Rana Traders' },
        { name: 'Rana Traders', type: 'ARHTI', phone: '0300-3000001' },
        { name: 'Saleem', type: 'TRADER', phone: '0300-3000003' },
      ],
    });
    expect(imported.body.data.counts.created).toBe(3);
    for (const name of ['Haji Karim', 'Rana Traders', 'Saleem']) {
      ids[name] = (await prisma.party.findFirstOrThrow({ where: { facilityId: STORE, name } })).id;
    }
  });

  it('arrivals: the farmer’s apples are billed to his arhti, the trader’s potatoes to himself', async () => {
    const a1 = await s.munshi('POST', '/v1/lots', {
      owner_party_id: ids['Haji Karim'], commodity_id: ids['apple'], rate_plan_id: ids['applePlan'], chamber_id: ids['Fruit room 1'],
      quantity_bags: 200, inbound_date: ago(100),
    });
    const a2 = await s.munshi('POST', '/v1/lots', {
      owner_party_id: ids['Saleem'], commodity_id: ids['potato'], rate_plan_id: ids['potatoPlan'], chamber_id: ids['Potato room'],
      quantity_bags: 80, inbound_date: ago(75),
    });
    expect([a1.status, a2.status]).toEqual([201, 201]);
    ids['A1'] = a1.body.data.id;
    ids['A2'] = a2.body.data.id;
    expect(a1.body.data.billing_party_id).toBe(ids['Rana Traders']);
    expect(a2.body.data.billing_party_id).toBe(ids['Saleem']);
  });

  it('peshgi to the farmer against his apples', async () => {
    const loan = await s.owner('POST', '/v1/loans/issue', {
      party_id: ids['Haji Karim'], issue_date: ago(90), principal_pkr: 5000, payment_method: 'CASH', lot_ids: [ids['A1']],
    });
    expect(loan.status).toBe(201);
    ids['loan'] = loan.body.data.id;
  });

  it('10 crates rot because of the store: taken off, the loss and its rent the store’s', async () => {
    const c = await s.manager('POST', `/v1/lots/${ids['A1']}/count-corrections`, {
      bags: 10, reason: 'ROT', borne_by: 'STORE', correction_date: ago(40), rent: 'WAIVE', rent_waived_reason: 'our cooling failed',
    });
    expect(c.status).toBe(201);
    expect(c.body.data.rent_invoice_id).toBeNull();
  });

  it('Saleem’s month-end khata bill: one month on 80 bags, Rs 3,200', async () => {
    const r = await s.manager('POST', '/v1/billing/rent-bills', { party_id: ids['Saleem'], as_of_date: ago(45) });
    expect(r.status).toBe(201);
    ids['periodBill'] = r.body.data.invoices[0].invoice_id;
    expect(await finalize(ids['periodBill']!)).toBe(80 * 40);
  });

  it('the desk books only a truck the gate has logged in', async () => {
    const refused = await s.munshi('POST', '/v1/outbound-events', {
      lot_id: ids['A1'], withdrawal_type: 'PARTIAL', quantity_withdrawn_bags: 120, outbound_date: ago(10), vehicle_number: PLATE,
    });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body.error.code).toBe('OUTBOUND_TRUCK_NOT_INSIDE');
    expect((await s.guard('POST', '/v1/gate-passes/inward', { vehicle_number: PLATE })).status).toBe(201);
    // The goods secure an unpaid peshgi: the desk is warned, not stopped.
    expect((await s.munshi('GET', `/v1/lots/${ids['A1']}`)).body.data.secured_peshgi_unpaid).toBe(true);
  });

  it('120 crates leave after 90 days: ½ month + 2 months + 15 days = Rs 90 a crate, billed to the arhti', async () => {
    const w1 = await dispatch(ids['A1']!, 'PARTIAL', 120, ago(10));
    ids['w1'] = w1.outboundId;
    ids['w1Bill'] = w1.invoiceId;
    expect(await finalize(w1.invoiceId)).toBe(120 * (15 + 60 + 15));
    expect(await billedTo(w1.invoiceId)).toBe(ids['Rana Traders']);
  });

  it('mid-season: a new potato rate from today, and the buyer now takes over the rent at a sale', async () => {
    const rate = await s.owner('POST', `/v1/rate-plans/${ids['potatoPlan']}/new-rate`, { rate_amount_pkr: 45 });
    expect(rate.status).toBe(201);
    ids['potatoPlan45'] = rate.body.data.id;
    expect((await s.owner('PATCH', '/v1/facilities/me', { settings: { transfer_rent_rule: 'BUYER_TAKES_OVER' } })).status).toBe(200);

    const arrive = (planId: string) =>
      s.munshi('POST', '/v1/lots', {
        owner_party_id: ids['Saleem'], commodity_id: ids['potato'], rate_plan_id: planId, chamber_id: ids['Potato room'],
        quantity_bags: 10, inbound_date: today(),
      });
    expect((await arrive(ids['potatoPlan']!)).status).toBe(400); // the old rate takes no new arrivals
    const a3 = await arrive(ids['potatoPlan45']!);
    expect(a3.status).toBe(201);
    ids['A3'] = a3.body.data.id;

    const t = await s.manager('POST', `/v1/lots/${ids['A3']}/transfer`, { transfer_type: 'FULL', to_party_id: ids['Haji Karim'], effective_date: today() });
    expect(t.status).toBe(201);
    expect(t.body.data.accrued_invoice_id).toBeNull();
  });

  it('the rest leave: 70 crates after 100 days at Rs 100; Saleem’s 80 bags, 3 months less the one billed', async () => {
    const w2 = await dispatch(ids['A1']!, 'FULL', 70, today());
    ids['w2Bill'] = w2.invoiceId;
    expect(await finalize(w2.invoiceId)).toBe(70 * (15 + 60 + 25));
    expect(await billedTo(w2.invoiceId)).toBe(ids['Rana Traders']);

    const w3 = await dispatch(ids['A2']!, 'FULL', 80, today());
    ids['w3Bill'] = w3.invoiceId;
    expect(await finalize(w3.invoiceId)).toBe(80 * (3 - 1) * 40);
  });

  it('the arhti pays for his farmer, Saleem pays his month-end bill, the farmer repays his peshgi', async () => {
    const pay = (party: string, amount: number, allocations: [string, number][]) =>
      s.manager('POST', '/v1/payments', {
        party_id: ids[party], payment_date: today(), amount_pkr: amount, payment_method: 'CASH',
        allocations: allocations.map(([key, a]) => ({ invoice_id: ids[key], allocated_amount_pkr: a })),
      });
    expect((await pay('Rana Traders', 17800, [['w1Bill', 10800], ['w2Bill', 7000]])).status).toBe(201);
    expect((await pay('Saleem', 3200, [['periodBill', 3200]])).status).toBe(201);
    expect((await s.owner('POST', `/v1/loans/${ids['loan']}/repayments`, {
      repayment_date: today(), amount_pkr: 5000, payment_method: 'CASH', asset_account_code: '1010',
    })).status).toBeLessThan(300);
  });

  it('at the close each client stands where the hand-worked figures say', async () => {
    const owes = async (name: string) => (await s.owner('GET', `/v1/parties/${ids[name]}/ledger`)).body.data;
    expect((await owes('Rana Traders')).closing_balance_pkr).toBe(0);
    expect(await owes('Haji Karim')).toMatchObject({ closing_balance_pkr: 0, peshgi_outstanding_pkr: 0 });
    expect((await owes('Saleem')).closing_balance_pkr).toBe(80 * 2 * 40);

    const billed = await prisma.invoice.aggregate({ where: { facilityId: STORE, status: { not: 'VOID' } }, _sum: { totalPkr: true }, _count: true });
    expect(billed._count).toBe(4);
    expect(Number(billed._sum.totalPkr)).toBe(3200 + 10800 + 7000 + 6400);

    // The 10 bags bought today stay in the room, now Haji Karim's, on the new rate.
    const a3 = await prisma.lot.findUniqueOrThrow({ where: { id: ids['A3'] } });
    expect(a3).toMatchObject({ currentBalanceBags: 10, ownerPartyId: ids['Haji Karim'], ratePlanId: ids['potatoPlan45'], status: 'ACTIVE' });

    await closeOfSeasonChecks(prisma, s, [ids['Rana Traders']!, ids['Haji Karim']!, ids['Saleem']!]);
  });

  it('every paper of the season is made from its data', async () => {
    for (const url of [
      `/v1/lots/${ids['A1']}/receipt`,
      `/v1/outbound-events/${ids['w1']}/dispatch-note`,
      `/v1/invoices/${ids['w1Bill']}/pdf`,
      `/v1/loans/${ids['loan']}/acknowledgment`,
      `/v1/reports/party-statement/${ids['Rana Traders']}?format=pdf`,
    ]) {
      expect((await s.owner('GET', url)).status, url).toBe(200);
    }
  });
});
