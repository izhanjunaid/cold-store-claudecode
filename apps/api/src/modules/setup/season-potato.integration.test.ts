import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient } from '@coldchain/db';
import type { FastifyInstance } from 'fastify';
import { SYSTEM_ACCOUNTS } from '@coldchain/shared';
import { getTestApp, closeTestApp } from '../../test/helpers';
import { ago, closeOfSeasonChecks, createSeasonStore, removeSeasonStore, today, type SeasonStore } from '../../test/season-store';

// Papers: each export compiles its real template with the real data, without starting a browser.
vi.mock('../pdf/pdf.service', async (importOriginal) => {
  const real = await importOriginal<typeof import('../pdf/pdf.service')>();
  const paper = <A extends unknown[]>(html: (...a: A) => string) => async (...a: A) => {
    expect(html(...a).length).toBeGreaterThan(200);
    return Buffer.from('%PDF-1.4 season\n');
  };
  return {
    ...real,
    renderStorageReceipt: paper(real.renderStorageReceiptHtml),
    renderTransferAcknowledgment: paper(real.renderTransferAcknowledgmentHtml),
    renderDispatchNote: paper(real.renderDispatchNoteHtml),
    renderInvoice: paper(real.renderInvoiceHtml),
    renderPartyStatement: paper(real.renderPartyStatementHtml),
    renderLoanAcknowledgment: paper(real.renderLoanAcknowledgmentHtml),
    renderPlacementSlip: paper(real.renderPlacementSlipHtml),
  };
});

/**
 * Season 1 (docs/32 Stage 10): a potato store set up from the "Potato season store"
 * template alone, run through a season by its own staff.
 *
 * The plan: Rs 260 a bag for the season, then Rs 40 a month (whole months) after it. Its
 * season is set to run from 200 days ago to 30 days ago ("then the owner adjusts"), so the
 * season has ended when the goods leave and every bag that stays to the end owes 260 + 40.
 * Every figure below is worked out by hand from that rule.
 */
const prisma = new PrismaClient();
const STORE = '00000000-0000-0000-0000-00000000fa01';
let app: FastifyInstance;
let s: SeasonStore;
const ids: Record<string, string> = {};

const bill = async (id: string) => prisma.invoice.findUniqueOrThrow({ where: { id } });
async function finalize(invoiceId: string) {
  const r = await s.manager('POST', `/v1/invoices/${invoiceId}/finalize`, {});
  expect(r.status).toBe(200);
  return Number(r.body.data.total_pkr);
}
async function dispatch(by: 'munshi' | 'manager', lotId: string, bags: number, plate: string) {
  const booked = await s[by]('POST', '/v1/outbound-events', {
    lot_id: lotId, withdrawal_type: 'FULL', quantity_withdrawn_bags: bags, outbound_date: today(), vehicle_number: plate,
  });
  expect(booked.status).toBe(201);
  const fin = await s.manager('POST', `/v1/outbound-events/${booked.body.data.id}/finalize`, {});
  expect(fin.status).toBe(200);
  return { outboundId: booked.body.data.id as string, invoiceId: fin.body.data.invoice_id as string };
}

beforeAll(async () => {
  app = await getTestApp();
  await removeSeasonStore(prisma, STORE);
  s = await createSeasonStore(app, prisma, STORE, 'Season Potato Store');
}, 60_000);

afterAll(async () => {
  await removeSeasonStore(prisma, STORE);
  await prisma.$disconnect();
  await closeTestApp();
}, 60_000);

describe('Season 1: potato season store, set up from its template alone', () => {
  it('the owner sets the store up from the template, then sets the season and brings in his clients', async () => {
    const applied = await s.owner('POST', '/v1/setup/templates/potato-season/apply');
    expect(applied.status).toBe(201);
    ids['potato'] = applied.body.data.goods[0].id;
    ids['labour'] = applied.body.data.service_charges[0].id;
    ids['plan'] = applied.body.data.rate_plans[0].id;
    const season = await s.owner('PATCH', `/v1/rate-plans/${ids['plan']}`, { season_start_date: ago(200), season_end_date: ago(30) });
    expect(season.status).toBe(200);
    for (const room of ['Room 1', 'Room 2']) {
      ids[room] = (await prisma.chamber.findFirstOrThrow({ where: { facilityId: STORE, name: room } })).id;
    }

    const imported = await s.owner('POST', '/v1/setup/import/parties', {
      dry_run: false,
      rows: [
        { name: 'Akbar', type: 'FARMER', phone: '0300-2000001' },
        { name: 'Bashir', type: 'FARMER', phone: '0300-2000002' },
        { name: 'Tariq', type: 'TRADER', phone: '0300-2000003' },
      ],
    });
    expect(imported.body.data.counts.created).toBe(3);
    for (const name of ['Akbar', 'Bashir', 'Tariq']) {
      ids[name] = (await prisma.party.findFirstOrThrow({ where: { facilityId: STORE, name } })).id;
    }
  });

  it('the munshi enters the arrivals; the template makes the marka required', async () => {
    const arrival = (owner: string, bags: number, date: string, room: string, marka?: string) =>
      s.munshi('POST', '/v1/lots', {
        owner_party_id: ids[owner], commodity_id: ids['potato'], rate_plan_id: ids['plan'], chamber_id: ids[room],
        quantity_bags: bags, inbound_date: date, ...(marka ? { marka } : {}),
      });
    const noMarka = await arrival('Akbar', 100, ago(180), 'Room 1');
    expect(noMarka.status).toBe(400);
    expect(noMarka.body.error.message).toBe('Marka / brand mark is required at this store');

    const l1 = await arrival('Akbar', 100, ago(180), 'Room 1', 'AK');
    const l2 = await arrival('Bashir', 50, ago(150), 'Room 2', 'BS');
    expect([l1.status, l2.status]).toEqual([201, 201]);
    ids['L1'] = l1.body.data.id;
    ids['L2'] = l2.body.data.id;
  });

  it('the owner lends Akbar peshgi against his lot', async () => {
    const loan = await s.owner('POST', '/v1/loans/issue', {
      party_id: ids['Akbar'], issue_date: ago(170), principal_pkr: 20000, payment_method: 'CASH', lot_ids: [ids['L1']],
    });
    expect(loan.status).toBe(201);
    ids['loan'] = loan.body.data.id;
  });

  it('Akbar sells 40 bags to Tariq inside the store: Akbar is billed the season on them, Rs 10,400', async () => {
    const t = await s.manager('POST', `/v1/lots/${ids['L1']}/transfer`, {
      transfer_type: 'PARTIAL', to_party_id: ids['Tariq'], quantity_bags: 40, effective_date: ago(120),
    });
    expect(t.status).toBe(201);
    ids['transfer'] = t.body.data.transfer_id;
    ids['T1'] = t.body.data.child_lot_id;
    ids['sellerBill'] = t.body.data.accrued_invoice_id;
    expect(await finalize(ids['sellerBill']!)).toBe(40 * 260);
    expect((await bill(ids['sellerBill']!)).billingPartyId).toBe(ids['Akbar']);
  });

  it('5 of Bashir’s bags rot: taken off, and the season on them billed, Rs 1,300', async () => {
    const c = await s.manager('POST', `/v1/lots/${ids['L2']}/count-corrections`, { bags: 5, reason: 'ROT', correction_date: ago(90) });
    expect(c.status).toBe(201);
    ids['rotBill'] = c.body.data.rent_invoice_id;
    expect(await finalize(ids['rotBill']!)).toBe(5 * 260);
  });

  it('the template stops the munshi taking out goods that secure an unpaid peshgi, until the owner changes the rule', async () => {
    const refused = await s.munshi('POST', '/v1/outbound-events', {
      lot_id: ids['L1'], withdrawal_type: 'FULL', quantity_withdrawn_bags: 60, outbound_date: today(), vehicle_number: 'LEA-1001',
    });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('PESHGI_NEEDS_MANAGER');
    // Mid-season, the owner relaxes the rule to a warning, from today.
    expect((await s.owner('PATCH', '/v1/facilities/me', { settings: { peshgi_leave_rule: 'WARN' }, note: 'trust Akbar' })).status).toBe(200);
    expect((await s.munshi('GET', `/v1/lots/${ids['L1']}`)).body.data.secured_peshgi_unpaid).toBe(true);
  });

  it('the goods leave after the season: Rs 260 + Rs 40 a bag, the buyer only the Rs 40', async () => {
    const w1 = await dispatch('munshi', ids['L1']!, 60, 'LEA-1001');
    ids['w1'] = w1.outboundId;
    ids['w1Bill'] = w1.invoiceId;
    expect(await finalize(w1.invoiceId)).toBe(60 * (260 + 40));

    // Tariq bought bags whose season Akbar paid: only the month after the season.
    const w2 = await dispatch('munshi', ids['T1']!, 40, 'LEA-1002');
    ids['w2Bill'] = w2.invoiceId;
    expect(await finalize(w2.invoiceId)).toBe(40 * 40);
    expect((await bill(w2.invoiceId)).billingPartyId).toBe(ids['Tariq']);

    // Bashir's 45 bags, with the store's labour charge added to the bill.
    const w3 = await dispatch('munshi', ids['L2']!, 45, 'LEA-1003');
    ids['w3Bill'] = w3.invoiceId;
    const line = await s.manager('POST', `/v1/invoices/${w3.invoiceId}/lines`, { line_type: 'SERVICE', service_charge_id: ids['labour'], quantity: 45 });
    expect(line.status).toBeLessThan(300);
    expect(await finalize(w3.invoiceId)).toBe(45 * (260 + 40) + 45 * 30);
  });

  it('receipts come in and Akbar repays his peshgi', async () => {
    const pay = (party: string, amount: number, allocations: [string, number][]) =>
      s.manager('POST', '/v1/payments', {
        party_id: ids[party], payment_date: today(), amount_pkr: amount, payment_method: 'CASH',
        allocations: allocations.map(([key, a]) => ({ invoice_id: ids[key], allocated_amount_pkr: a })),
      });
    expect((await pay('Akbar', 28400, [['sellerBill', 10400], ['w1Bill', 18000]])).status).toBe(201);
    expect((await pay('Tariq', 1600, [['w2Bill', 1600]])).status).toBe(201);
    expect((await pay('Bashir', 10000, [['w3Bill', 10000]])).status).toBe(201);
    const repaid = await s.owner('POST', `/v1/loans/${ids['loan']}/repayments`, {
      repayment_date: today(), amount_pkr: 20000, payment_method: 'CASH', asset_account_code: '1010',
    });
    expect(repaid.status).toBeLessThan(300);
  });

  it('at the close each client stands where the hand-worked figures say', async () => {
    const owes = async (name: string) => (await s.owner('GET', `/v1/parties/${ids[name]}/ledger`)).body.data;
    // Akbar: billed 10,400 + 18,000, paid both, peshgi repaid.
    expect(await owes('Akbar')).toMatchObject({ closing_balance_pkr: 0, peshgi_outstanding_pkr: 0, total_owed_pkr: 0 });
    // Tariq: billed 1,600, paid.
    expect((await owes('Tariq')).closing_balance_pkr).toBe(0);
    // Bashir: billed 1,300 + 14,850, paid 10,000.
    expect((await owes('Bashir')).closing_balance_pkr).toBe(1300 + 14850 - 10000);

    const billed = await prisma.invoice.aggregate({ where: { facilityId: STORE, status: { not: 'VOID' } }, _sum: { totalPkr: true }, _count: true });
    expect(billed._count).toBe(5);
    expect(Number(billed._sum.totalPkr)).toBe(10400 + 1300 + 18000 + 1600 + 14850);

    const lots = await prisma.lot.findMany({ where: { facilityId: STORE }, select: { currentBalanceBags: true, status: true } });
    expect(lots.every((l) => l.currentBalanceBags === 0 && l.status === 'CLOSED')).toBe(true);

    await closeOfSeasonChecks(prisma, s, [ids['Akbar']!, ids['Bashir']!, ids['Tariq']!]);
  });

  it('the accountant reads the farmers’ account a page at a time: the pages add up to the whole', async () => {
    const url = `/v1/accounting/general-ledger?account_code=${SYSTEM_ACCOUNTS.AR_FARMERS}`;
    const whole = (await s.owner('GET', url)).body.data;
    expect(whole.entries.length).toBeGreaterThan(4); // Akbar's and Bashir's bills and receipts
    expect(whole).toMatchObject({ total_lines: whole.entries.length, page: null, per_page: null });
    const joined: unknown[] = [];
    for (let page = 1; joined.length < whole.entries.length; page++) {
      const p = (await s.owner('GET', `${url}&per_page=4&page=${page}`)).body.data;
      expect(p).toMatchObject({
        page,
        per_page: 4,
        total_lines: whole.entries.length,
        opening_balance_pkr: whole.opening_balance_pkr,
        total_debit_pkr: whole.total_debit_pkr,
        total_credit_pkr: whole.total_credit_pkr,
        closing_balance_pkr: whole.closing_balance_pkr,
      });
      expect(p.entries.length).toBeGreaterThan(0);
      joined.push(...p.entries);
    }
    // Same lines, same order, and each running balance carried across the page break.
    expect(joined).toEqual(whole.entries);
  });

  it('every paper of the season is made from its data', async () => {
    for (const url of [
      `/v1/lots/${ids['L1']}/receipt`,
      `/v1/lots/${ids['L2']}/placement-slip`,
      `/v1/outbound-events/${ids['w1']}/dispatch-note`,
      `/v1/invoices/${ids['w1Bill']}/pdf`,
      `/v1/lots/${ids['L1']}/transfer/${ids['transfer']}/acknowledgment`,
      `/v1/loans/${ids['loan']}/acknowledgment`,
      `/v1/reports/party-statement/${ids['Bashir']}?format=pdf`,
    ]) {
      const r = await s.owner('GET', url);
      expect(r.status, url).toBe(200);
    }
  });
});
