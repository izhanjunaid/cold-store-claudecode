import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PrismaClient } from '@coldchain/db';
import type { FastifyInstance } from 'fastify';
import { SYSTEM_ACCOUNTS } from '@coldchain/shared';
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
    renderTransferAcknowledgment: paper(real.renderTransferAcknowledgmentHtml),
    renderDispatchNote: paper(real.renderDispatchNoteHtml),
    renderInvoice: paper(real.renderInvoiceHtml),
    renderPartyStatement: paper(real.renderPartyStatementHtml),
    renderLoanAcknowledgment: paper(real.renderLoanAcknowledgmentHtml),
  };
});

/**
 * Season 3 (docs/32 Stage 10): a tax-registered store in Sindh set up from its template alone.
 *
 * Rent by the month, a started month counted whole, at least 30 days: Rs 45 a carton of
 * frozen vegetables, Rs 60 a bag of onions. Sales tax (SRB) on the frozen goods only, 15%,
 * changed mid-season to 13% from today: a bill dated before the change keeps 15%. Weights
 * are required on arrival. Bills carry the store's own series, SI-00001 onwards. Every
 * figure is worked out by hand.
 */
const prisma = new PrismaClient();
const STORE = '00000000-0000-0000-0000-00000000fa03';
let app: FastifyInstance;
let s: SeasonStore;
const ids: Record<string, string> = {};

async function finalize(invoiceId: string) {
  const r = await s.manager('POST', `/v1/invoices/${invoiceId}/finalize`, {});
  expect(r.status).toBe(200);
  return r.body.data as { total_pkr: number; gst_amount_pkr: number; invoice_number: string; tax_label: string | null };
}
async function dispatch(lotId: string, type: 'FULL' | 'PARTIAL', bags: number, date: string, plate: string) {
  const booked = await s.munshi('POST', '/v1/outbound-events', {
    lot_id: lotId, withdrawal_type: type, quantity_withdrawn_bags: bags, outbound_date: date, vehicle_number: plate,
  });
  expect(booked.status, JSON.stringify(booked.body)).toBe(201);
  const fin = await s.manager('POST', `/v1/outbound-events/${booked.body.data.id}/finalize`, {});
  expect(fin.status).toBe(200);
  return { outboundId: booked.body.data.id as string, invoiceId: fin.body.data.invoice_id as string };
}

beforeAll(async () => {
  app = await getTestApp();
  await removeSeasonStore(prisma, STORE);
  s = await createSeasonStore(app, prisma, STORE, 'Season Sindh Store');
}, 60_000);

afterAll(async () => {
  await removeSeasonStore(prisma, STORE);
  await prisma.$disconnect();
  await closeTestApp();
}, 60_000);

describe('Season 3: tax-registered store in Sindh, set up from its template alone', () => {
  it('the owner sets the store up and brings in two company clients', async () => {
    const applied = await s.owner('POST', '/v1/setup/templates/sindh-tax-registered/apply');
    expect(applied.status).toBe(201);
    for (const g of applied.body.data.goods) ids[g.name.toLowerCase()] = g.id;
    for (const p of applied.body.data.rate_plans) ids[p.name.startsWith('Onion') ? 'onionPlan' : 'frozenPlan'] = p.id;
    for (const room of ['Chamber A', 'Freezer']) {
      ids[room] = (await prisma.chamber.findFirstOrThrow({ where: { facilityId: STORE, name: room } })).id;
    }
    expect((await s.owner('GET', '/v1/facilities/me')).body.data.settings.words).toEqual({ Room: 'Chamber' });
    const imported = await s.owner('POST', '/v1/setup/import/parties', {
      dry_run: false,
      rows: [
        { name: 'Mehran Foods', type: 'TRADER', phone: '0300-4000001' },
        { name: 'Sindh Agro', type: 'TRADER', phone: '0300-4000002' },
      ],
    });
    expect(imported.body.data.counts.created).toBe(2);
    for (const name of ['Mehran Foods', 'Sindh Agro']) {
      ids[name] = (await prisma.party.findFirstOrThrow({ where: { facilityId: STORE, name } })).id;
    }
  });

  it('arrivals need a weight here', async () => {
    const arrive = (owner: string, goods: string, plan: string, room: string, units: number, date: string, kg?: number) =>
      s.munshi('POST', '/v1/lots', {
        owner_party_id: ids[owner], commodity_id: ids[goods], rate_plan_id: ids[plan], chamber_id: ids[room],
        quantity_bags: units, inbound_date: date, ...(kg ? { accepted_weight_kg: kg } : {}),
      });
    const noWeight = await arrive('Mehran Foods', 'frozen vegetables', 'frozenPlan', 'Freezer', 300, ago(90));
    expect(noWeight.status).toBe(400);
    expect(noWeight.body.error.message).toBe('Accepted weight is required at this store');

    const f1 = await arrive('Mehran Foods', 'frozen vegetables', 'frozenPlan', 'Freezer', 300, ago(90), 6000);
    const o1 = await arrive('Sindh Agro', 'onion', 'onionPlan', 'Chamber A', 200, ago(60), 20000);
    expect([f1.status, o1.status]).toEqual([201, 201]);
    ids['F1'] = f1.body.data.id;
    ids['O1'] = o1.body.data.id;
  });

  it('peshgi to Sindh Agro against its onions', async () => {
    const loan = await s.owner('POST', '/v1/loans/issue', {
      party_id: ids['Sindh Agro'], issue_date: ago(55), principal_pkr: 10000, payment_method: 'BANK_TRANSFER', lot_ids: [ids['O1']],
    });
    expect(loan.status).toBe(201);
    ids['loan'] = loan.body.data.id;
  });

  it('Sindh Agro sells 50 bags to Mehran: one month on them to the seller, no tax on onions, the first bill SI-00001', async () => {
    const t = await s.manager('POST', `/v1/lots/${ids['O1']}/transfer`, {
      transfer_type: 'PARTIAL', to_party_id: ids['Mehran Foods'], quantity_bags: 50, effective_date: ago(30),
    });
    expect(t.status).toBe(201);
    ids['transfer'] = t.body.data.transfer_id;
    ids['C1'] = t.body.data.child_lot_id;
    ids['sellerBill'] = t.body.data.accrued_invoice_id;
    expect(await finalize(ids['sellerBill']!)).toMatchObject({ total_pkr: 50 * 60, gst_amount_pkr: 0, invoice_number: 'SI-00001', tax_label: null });
  });

  it('100 cartons leave 30 days ago: 2 months, taxed 15% under SRB', async () => {
    const w1 = await dispatch(ids['F1']!, 'PARTIAL', 100, ago(30), 'KHI-3001');
    ids['w1'] = w1.outboundId;
    ids['w1Bill'] = w1.invoiceId;
    expect(await finalize(w1.invoiceId)).toMatchObject({
      total_pkr: 9000 + 1350,
      gst_amount_pkr: 1350,
      invoice_number: 'SI-00002',
      tax_label: 'SRB Sales tax on services',
    });
  });

  it('mid-season the tax rate changes to 13% from today; the bill dated earlier keeps 15%', async () => {
    const rule = (await s.owner('GET', '/v1/facilities/me')).body.data.settings.tax_rules[0];
    const changed = await s.owner('PATCH', '/v1/facilities/me', { settings: { tax_rules: [{ ...rule, rate_pct: 13 }] }, note: 'new rate' });
    expect(changed.status).toBe(200);
    expect(Number((await prisma.invoice.findUniqueOrThrow({ where: { id: ids['w1Bill'] } })).gstRate)).toBe(15);
  });

  it('5 cartons found short today: three months on them, taxed at the new 13%', async () => {
    const c = await s.manager('POST', `/v1/lots/${ids['F1']}/count-corrections`, { bags: 5, reason: 'SHORTAGE' });
    expect(c.status).toBe(201);
    ids['shortBill'] = c.body.data.rent_invoice_id;
    expect(await finalize(ids['shortBill']!)).toMatchObject({ total_pkr: 675 + 87.75, gst_amount_pkr: 87.75, invoice_number: 'SI-00003' });
  });

  it('the rest leave today: frozen at 13%, onions untaxed, the buyer’s onions one month from his purchase', async () => {
    const w2 = await dispatch(ids['F1']!, 'FULL', 195, today(), 'KHI-3002');
    ids['w2Bill'] = w2.invoiceId;
    expect(await finalize(w2.invoiceId)).toMatchObject({ total_pkr: 26325 + 3422.25, gst_amount_pkr: 3422.25, invoice_number: 'SI-00004' });

    const w3 = await dispatch(ids['O1']!, 'FULL', 150, today(), 'KHI-3003');
    ids['w3Bill'] = w3.invoiceId;
    expect(await finalize(w3.invoiceId)).toMatchObject({ total_pkr: 150 * 2 * 60, gst_amount_pkr: 0, invoice_number: 'SI-00005' });

    const w4 = await dispatch(ids['C1']!, 'FULL', 50, today(), 'KHI-3004');
    ids['w4Bill'] = w4.invoiceId;
    expect(await finalize(w4.invoiceId)).toMatchObject({ total_pkr: 50 * 60, invoice_number: 'SI-00006' });
  });

  it('receipts: Sindh Agro pays in full and repays its peshgi; Mehran pays its first bill', async () => {
    const pay = (party: string, amount: number, allocations: [string, number][]) =>
      s.manager('POST', '/v1/payments', {
        party_id: ids[party], payment_date: today(), amount_pkr: amount, payment_method: 'BANK_TRANSFER',
        allocations: allocations.map(([key, a]) => ({ invoice_id: ids[key], allocated_amount_pkr: a })),
      });
    expect((await pay('Sindh Agro', 21000, [['sellerBill', 3000], ['w3Bill', 18000]])).status).toBe(201);
    expect((await pay('Mehran Foods', 10350, [['w1Bill', 10350]])).status).toBe(201);
    expect((await s.owner('POST', `/v1/loans/${ids['loan']}/repayments`, {
      repayment_date: today(), amount_pkr: 10000, payment_method: 'BANK_TRANSFER', asset_account_code: '1020',
    })).status).toBeLessThan(300);
  });

  it('at the close each client stands where the hand-worked figures say, and the tax collected is on the books', async () => {
    const owes = async (name: string) => (await s.owner('GET', `/v1/parties/${ids[name]}/ledger`)).body.data;
    expect(await owes('Sindh Agro')).toMatchObject({ closing_balance_pkr: 0, peshgi_outstanding_pkr: 0 });
    expect((await owes('Mehran Foods')).closing_balance_pkr).toBe(762.75 + 29747.25 + 3000);

    const tax = await prisma.journalEntryLine.aggregate({
      where: { facilityId: STORE, accountCode: SYSTEM_ACCOUNTS.GST_OUTPUT, journalEntry: { postingStatus: 'POSTED' } },
      _sum: { creditAmount: true, debitAmount: true },
    });
    expect(Number(tax._sum.creditAmount) - Number(tax._sum.debitAmount)).toBe(1350 + 87.75 + 3422.25);

    const numbers = (await prisma.invoice.findMany({ where: { facilityId: STORE }, select: { invoiceNumber: true }, orderBy: { invoiceNumber: 'asc' } })).map((i) => i.invoiceNumber);
    expect(numbers).toEqual(['SI-00001', 'SI-00002', 'SI-00003', 'SI-00004', 'SI-00005', 'SI-00006']);

    await closeOfSeasonChecks(prisma, s, [ids['Mehran Foods']!, ids['Sindh Agro']!]);
  });

  it('every paper of the season is made from its data', async () => {
    for (const url of [
      `/v1/lots/${ids['F1']}/receipt`,
      `/v1/outbound-events/${ids['w1']}/dispatch-note`,
      `/v1/invoices/${ids['w2Bill']}/pdf`,
      `/v1/lots/${ids['O1']}/transfer/${ids['transfer']}/acknowledgment`,
      `/v1/loans/${ids['loan']}/acknowledgment`,
      `/v1/reports/party-statement/${ids['Mehran Foods']}?format=pdf`,
    ]) {
      expect((await s.owner('GET', url)).status, url).toBe(200);
    }
  });
});
