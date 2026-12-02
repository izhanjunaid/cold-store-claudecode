import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { getTestApp, closeTestApp, loginAsRole, authHeaders, TEST_FACILITY_ID } from '../../test/helpers';
import { PrismaClient } from '@coldchain/db';
import { businessDate } from '@coldchain/shared';
import type { FastifyInstance } from 'fastify';

// Mock PDF rendering so tests don't require Chromium
vi.mock('../pdf/pdf.service', () => ({
  renderStorageReceipt: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4 mock\n')),
  renderStorageReceiptHtml: vi.fn().mockReturnValue('<html>mock</html>'),
  renderTransferAcknowledgment: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4 ack\n')),
  renderTransferAcknowledgmentHtml: vi.fn().mockReturnValue('<html>ack</html>'),
  renderDispatchNote: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4 dn\n')),
  renderDispatchNoteHtml: vi.fn().mockReturnValue('<html>dn</html>'),
  renderInvoice: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4 inv\n')),
  renderInvoiceHtml: vi.fn().mockReturnValue('<html>inv</html>'),
}));

const prisma = new PrismaClient();

const POTATO_ID = '00000000-0000-0000-0000-000000000100';
const CHAMBER_A = '00000000-0000-0000-0000-000000000200';
const RATE_PLAN = '00000000-0000-0000-0000-000000000500';

let app: FastifyInstance;
let operatorToken: string;
let managerToken: string;
let fromPartyId: string;
let toPartyId: string;
let altPartyId: string;

async function createLot(quantity = 100) {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/lots',
    headers: authHeaders(operatorToken),
    payload: {
      owner_party_id: fromPartyId,
      commodity_id: POTATO_ID,
      rate_plan_id: RATE_PLAN,
      chamber_id: CHAMBER_A,
      quantity_bags: quantity,
      accepted_weight_kg: quantity * 20,
    },
  });
  expect(res.statusCode).toBe(201);
  return JSON.parse(res.body).data as {
    id: string;
    lot_number: string;
    current_balance_bags: number;
  };
}

const RATE_PLAN_SEASONAL = '00000000-0000-0000-0000-000000000501';
/** Plans a test makes itself, deleted after the lots that use them. */
const extraPlans: string[] = [];
const daysAgo = (n: number) => {
  const d = new Date(`${businessDate()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

async function datedLot(ratePlanId: string, quantity: number, inboundDate: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/lots',
    headers: authHeaders(operatorToken),
    payload: {
      owner_party_id: fromPartyId, commodity_id: POTATO_ID, rate_plan_id: ratePlanId, chamber_id: CHAMBER_A,
      quantity_bags: quantity, accepted_weight_kg: quantity * 20, inbound_date: inboundDate,
    },
  });
  expect(res.statusCode).toBe(201);
  return JSON.parse(res.body).data as { id: string; lot_number: string };
}

function transfer(lotId: string, payload: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: `/v1/lots/${lotId}/transfer`, headers: authHeaders(managerToken), payload });
}

/** Withdraw and dispatch `bags` of the lot; returns the withdrawal's invoice. */
async function withdrawAll(lotId: string, bags: number, date: string) {
  const ob = await app.inject({
    method: 'POST',
    url: '/v1/outbound-events',
    headers: authHeaders(operatorToken),
    payload: { lot_id: lotId, withdrawal_type: 'FULL', quantity_withdrawn_bags: bags, outbound_date: date },
  });
  expect(ob.statusCode).toBe(201);
  const fin = await app.inject({
    method: 'POST',
    url: `/v1/outbound-events/${JSON.parse(ob.body).data.id}/finalize`,
    headers: authHeaders(managerToken),
    payload: {},
  });
  expect(fin.statusCode).toBe(200);
  return prisma.invoice.findUniqueOrThrow({ where: { id: JSON.parse(fin.body).data.invoice_id } });
}

async function createParty(name: string, phone: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/parties',
    headers: authHeaders(operatorToken),
    payload: {
      name,
      party_type: 'FARMER',
      phone_primary: phone,
      credit_terms_days: 30,
    },
  });
  expect(res.statusCode).toBe(201);
  return JSON.parse(res.body).data.id;
}

beforeAll(async () => {
  app = await getTestApp();

  // Clean slate
  await prisma.invoiceLineItem.deleteMany({ where: { invoice: { facilityId: TEST_FACILITY_ID } } });
  await prisma.invoice.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
  await prisma.outboundEvent.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
  await prisma.ownershipHistory.deleteMany({ where: { lot: { facilityId: TEST_FACILITY_ID } } });
  await prisma.lot.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });

  const op = await loginAsRole(app, 'OPERATOR');
  operatorToken = op.accessToken;
  const mgr = await loginAsRole(app, 'MANAGER');
  managerToken = mgr.accessToken;

  fromPartyId = await createParty('Transfer From Farmer', '03009000101');
  toPartyId = await createParty('Transfer To Trader', '03009000102');
  altPartyId = await createParty('Alt Party', '03009000103');
});

afterAll(async () => {
  await prisma.invoiceLineItem.deleteMany({ where: { invoice: { facilityId: TEST_FACILITY_ID } } });
  await prisma.invoice.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
  await prisma.outboundEvent.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
  await prisma.ownershipHistory.deleteMany({ where: { lot: { facilityId: TEST_FACILITY_ID } } });
  await prisma.lot.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
  await prisma.ratePlan.deleteMany({ where: { id: { in: extraPlans } } });
  await prisma.$disconnect();
  await closeTestApp();
});

describe('Ownership Transfer', () => {
  it('FULL transfer: updates owner, writes TRANSFER_OUT event, balance unchanged', async () => {
    const lot = await createLot(80);

    const res = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'FULL',
        to_party_id: toPartyId,
        effective_date: '2026-04-15',
        notes: 'sale to trader',
      },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.data.transfer_type).toBe('FULL');
    expect(body.data.parent_current_balance_bags).toBe(80);
    expect(body.data.child_lot_id).toBeNull();

    // Verify DB state
    const dbLot = await prisma.lot.findUnique({ where: { id: lot.id } });
    expect(dbLot?.ownerPartyId).toBe(toPartyId);
    expect(dbLot?.billingPartyId).toBe(toPartyId);
    expect(dbLot?.currentBalanceBags).toBe(80);

    const events = await prisma.ownershipHistory.findMany({ where: { lotId: lot.id } });
    expect(events.find((e) => e.eventType === 'TRANSFER_OUT')).toBeDefined();
    // Same-lot TRANSFER_IN so a later invoice bills the new owner only from
    // this date forward, not from the lot's original inbound date.
    const transferIn = events.find((e) => e.eventType === 'TRANSFER_IN');
    expect(transferIn).toBeDefined();
    expect(transferIn?.fromPartyId).toBe(fromPartyId);
    expect(transferIn?.toPartyId).toBe(toPartyId);
    expect(transferIn?.effectiveDate.toISOString().slice(0, 10)).toBe('2026-04-15');
  });

  it('FULL transfer: creates an accrued DRAFT invoice billing the outgoing owner for the pre-transfer period', async () => {
    const lot = await createLot(80); // inbound date defaults to today in createLot()

    const res = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'FULL',
        to_party_id: toPartyId,
        effective_date: '2026-04-15',
        notes: 'sale to trader',
      },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body).data;
    expect(body.accrued_invoice_id).toBeTruthy();

    const invRes = await app.inject({
      method: 'GET',
      url: `/v1/invoices/${body.accrued_invoice_id}`,
      headers: authHeaders(managerToken),
    });
    expect(invRes.statusCode).toBe(200);
    const inv = JSON.parse(invRes.body).data;
    expect(inv.status).toBe('DRAFT');
    expect(inv.lot_id).toBe(lot.id);
    expect(inv.outbound_event_id).toBeNull();
    expect(inv.billing_party_id).toBe(fromPartyId);
    expect(inv.period_end).toBe('2026-04-15');
    expect(inv.line_items.length).toBe(1);
    expect(inv.line_items[0].line_type).toBe('STORAGE');
    expect(inv.line_items[0].amount_pkr).toBeGreaterThan(0);
  });

  it('FULL transfer: a later withdrawal by the new owner bills only from the transfer date onward', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/lots',
      headers: authHeaders(operatorToken),
      payload: {
        owner_party_id: fromPartyId,
        commodity_id: POTATO_ID,
        rate_plan_id: RATE_PLAN, // MONTHLY_PER_BAG, rate 100, minBillingDays 1
        chamber_id: CHAMBER_A,
        quantity_bags: 80,
        accepted_weight_kg: 1600,
        inbound_date: '2026-04-01',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const lot = JSON.parse(createRes.body).data;

    const transferRes = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'FULL',
        to_party_id: toPartyId,
        effective_date: '2026-04-15',
      },
    });
    expect(transferRes.statusCode).toBe(201);

    const outboundRes = await app.inject({
      method: 'POST',
      url: '/v1/outbound-events',
      headers: authHeaders(operatorToken),
      payload: {
        lot_id: lot.id,
        withdrawal_type: 'FULL',
        quantity_withdrawn_bags: 80,
        outbound_date: '2026-05-20',
      },
    });
    expect(outboundRes.statusCode).toBe(201);
    const outboundId = JSON.parse(outboundRes.body).data.id;

    await app.inject({
      method: 'PATCH',
      url: `/v1/outbound-events/${outboundId}/weight`,
      headers: authHeaders(operatorToken),
      payload: { outbound_weight_kg: 1560 },
    });

    const finalizeRes = await app.inject({
      method: 'POST',
      url: `/v1/outbound-events/${outboundId}/finalize`,
      headers: authHeaders(managerToken),
      payload: {},
    });
    expect(finalizeRes.statusCode).toBe(200);
    const invoiceId = JSON.parse(finalizeRes.body).data.invoice_id;

    const invRes = await app.inject({
      method: 'GET',
      url: `/v1/invoices/${invoiceId}`,
      headers: authHeaders(managerToken),
    });
    const inv = JSON.parse(invRes.body).data;
    // New owner is billed from the transfer date (Apr 15), NOT the lot's
    // original inbound date (Apr 1) — that pre-transfer period was already
    // billed to the old owner via the accrued invoice at transfer time.
    expect(inv.billing_party_id).toBe(toPartyId);
    expect(inv.period_start).toBe('2026-04-15');
    expect(inv.period_end).toBe('2026-05-20');
    // MONTHLY_PER_BAG: Apr15->May20 = 35 days -> ceil(35/30) = 2 months
    expect(inv.line_items[0].amount_pkr).toBe(80 * 100 * 2);
  });

  // docs/31 T-1: the rent on the bags sold, from arrival to the sale day, was billed to nobody.
  it('PARTIAL transfer: bills the seller for the rent on the bags sold, up to the transfer date', async () => {
    const lot = await datedLot(RATE_PLAN, 50, '2026-04-01'); // MONTHLY_PER_BAG, rate 100
    const res = await transfer(lot.id, { transfer_type: 'PARTIAL', to_party_id: toPartyId, quantity_bags: 10, effective_date: '2026-04-15' });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body).data;
    expect(body.accrued_invoice_id).toBeTruthy();

    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: body.accrued_invoice_id }, include: { lineItems: true } });
    expect(inv.status).toBe('DRAFT');
    expect(inv.billingPartyId).toBe(fromPartyId);
    expect(inv.lotId).toBe(lot.id);
    expect(inv.periodStart.toISOString().slice(0, 10)).toBe('2026-04-01');
    expect(inv.periodEnd.toISOString().slice(0, 10)).toBe('2026-04-15');
    // 10 bags, Apr 1 -> Apr 15 = 14 days -> 1 month
    expect(Number(inv.lineItems[0]!.amountPkr)).toBe(10 * 100);
  });

  // docs/31 T-2: a seasonal fee is flat per bag, so it is owed once — not by seller and buyer both.
  it('Seasonal rent: the seller is billed the season at the transfer and the buyer is not billed it again', async () => {
    for (const type of ['FULL', 'PARTIAL'] as const) {
      const lot = await datedLot(RATE_PLAN_SEASONAL, 80, '2026-04-01'); // SEASONAL_PER_BAG, rate 50
      const bags = type === 'FULL' ? 80 : 30;
      const res = await transfer(lot.id, {
        transfer_type: type, to_party_id: toPartyId, effective_date: '2026-04-15', ...(type === 'PARTIAL' ? { quantity_bags: bags } : {}),
      });
      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body).data;
      const sellerBill = await prisma.invoice.findUniqueOrThrow({ where: { id: body.accrued_invoice_id } });
      expect(Number(sellerBill.subTotalPkr)).toBe(bags * 50);

      const buyerLotId = body.child_lot_id ?? lot.id;
      const buyerBill = await withdrawAll(buyerLotId, bags, '2026-05-20');
      expect(buyerBill.billingPartyId).toBe(toPartyId);
      expect(Number(buyerBill.subTotalPkr)).toBe(0);

      // A second sale of the same bags bills nobody the season again.
      if (type === 'PARTIAL') {
        const rest = await withdrawAll(lot.id, 50, '2026-05-20');
        expect(Number(rest.subTotalPkr)).toBe(50 * 50); // the seller's own remaining bags, once
      }
    }
  });

  // docs/31 T-2 for custom rules: a season fee in a custom rule is owed once too.
  it('A custom rule with a season fee: the buyer pays only the months after the season', async () => {
    const plan = await prisma.ratePlan.create({
      data: {
        facilityId: TEST_FACILITY_ID,
        name: `Season fee then months ${Date.now()}`,
        rateType: 'TARIFF_PER_BAG',
        rateAmountPkr: 40,
        minBillingDays: 1,
        seasonEndDate: new Date(`${daysAgo(30)}T00:00:00Z`),
        tariff: { day_rate: null, month_counting: 'DAYS_30', opening: { type: 'SEASON', fee: 260 }, remainder: { grace_days: 0, mode: 'FULL_MONTH', half_month_days: 15 } },
      },
    });
    try {
      for (const type of ['FULL', 'PARTIAL'] as const) {
        const lot = await datedLot(plan.id, 20, daysAgo(180));
        const bags = type === 'FULL' ? 20 : 8;
        const t = await transfer(lot.id, {
          transfer_type: type, to_party_id: toPartyId, effective_date: daysAgo(120), ...(type === 'PARTIAL' ? { quantity_bags: bags } : {}),
        });
        expect(t.statusCode).toBe(201);
        const body = JSON.parse(t.body).data;
        // The seller: the season fee on the units sold.
        expect(Number((await prisma.invoice.findUniqueOrThrow({ where: { id: body.accrued_invoice_id } })).subTotalPkr)).toBe(bags * 260);
        // The buyer: 30 days past the season end, one month at Rs 40, never the fee again.
        const buyerBill = await withdrawAll(body.child_lot_id ?? lot.id, bags, daysAgo(0));
        expect(Number(buyerBill.subTotalPkr)).toBe(bags * 40);
        if (type === 'PARTIAL') {
          // The seller's own units still owe their fee once, and the month after the season.
          expect(Number((await withdrawAll(lot.id, 12, daysAgo(0))).subTotalPkr)).toBe(12 * (260 + 40));
        }
      }
    } finally {
      extraPlans.push(plan.id);
    }
  });

  it('PARTIAL transfer: creates child lot with -T1 suffix, decrements parent, writes two events', async () => {
    const lot = await createLot(50);

    const res = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'PARTIAL',
        to_party_id: toPartyId,
        quantity_bags: 10,
        effective_date: '2026-04-15',
        transfer_price_pkr: 15000,
      },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.data.parent_current_balance_bags).toBe(40);
    expect(body.data.child_lot_number).toBe(`${lot.lot_number}-T1`);

    // Parent has TRANSFER_OUT
    const parentEvents = await prisma.ownershipHistory.findMany({ where: { lotId: lot.id } });
    expect(parentEvents.find((e) => e.eventType === 'TRANSFER_OUT')).toBeDefined();

    // Child lot has TRANSFER_IN + correct fields
    const child = await prisma.lot.findFirst({ where: { parentLotId: lot.id } });
    expect(child).not.toBeNull();
    expect(child?.currentBalanceBags).toBe(10);
    expect(child?.quantityBags).toBe(10);
    expect(child?.ownerPartyId).toBe(toPartyId);

    const childEvents = await prisma.ownershipHistory.findMany({ where: { lotId: child!.id } });
    expect(childEvents.find((e) => e.eventType === 'TRANSFER_IN')).toBeDefined();
  });

  it('PARTIAL transfer: child lot inherits the parent marka', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/lots',
      headers: authHeaders(operatorToken),
      payload: {
        owner_party_id: fromPartyId,
        commodity_id: POTATO_ID,
        rate_plan_id: RATE_PLAN,
        chamber_id: CHAMBER_A,
        quantity_bags: 50,
        accepted_weight_kg: 1000,
        marka: 'INHERIT-MARK',
      },
    });
    expect(res.statusCode).toBe(201);
    const lot = JSON.parse(res.body).data;

    const transferRes = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'PARTIAL',
        to_party_id: toPartyId,
        quantity_bags: 10,
        effective_date: '2026-04-15',
      },
    });
    expect(transferRes.statusCode).toBe(201);

    const child = await prisma.lot.findFirst({ where: { parentLotId: lot.id } });
    expect(child?.marka).toBe('INHERIT-MARK');
  });

  it('Second PARTIAL on same parent yields -T2', async () => {
    const lot = await createLot(60);

    const r1 = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'PARTIAL',
        to_party_id: toPartyId,
        quantity_bags: 15,
        effective_date: '2026-04-15',
      },
    });
    expect(r1.statusCode).toBe(201);
    expect(JSON.parse(r1.body).data.child_lot_number).toBe(`${lot.lot_number}-T1`);

    const r2 = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'PARTIAL',
        to_party_id: altPartyId,
        quantity_bags: 20,
        effective_date: '2026-04-15',
      },
    });
    expect(r2.statusCode).toBe(201);
    const body2 = JSON.parse(r2.body);
    expect(body2.data.child_lot_number).toBe(`${lot.lot_number}-T2`);
    expect(body2.data.parent_current_balance_bags).toBe(25); // 60 - 15 - 20
  });

  it('Rejects PARTIAL when quantity >= balance', async () => {
    const lot = await createLot(30);

    const res = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'PARTIAL',
        to_party_id: toPartyId,
        quantity_bags: 30,
        effective_date: '2026-04-15',
      },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error.code).toBe('VALIDATION_ERROR');
  });

  it('Rejects transfer to the same party as current owner', async () => {
    const lot = await createLot(25);

    const res = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'FULL',
        to_party_id: fromPartyId, // same as current owner
        effective_date: '2026-04-15',
      },
    });
    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body).error.code).toBe('TRANSFER_SAME_PARTY');
  });

  it('Rejects transfer on CLOSED lot', async () => {
    const lot = await createLot(20);
    await prisma.lot.update({ where: { id: lot.id }, data: { status: 'CLOSED' } });

    const res = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'FULL',
        to_party_id: toPartyId,
        effective_date: '2026-04-15',
      },
    });
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).error.code).toBe('LOT_CLOSED');
  });

  it('OPERATOR forbidden (403); MANAGER allowed (201)', async () => {
    const lot = await createLot(40);

    const forbidden = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(operatorToken),
      payload: {
        transfer_type: 'FULL',
        to_party_id: toPartyId,
        effective_date: '2026-04-15',
      },
    });
    expect(forbidden.statusCode).toBe(403);

    const ok = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'FULL',
        to_party_id: toPartyId,
        effective_date: '2026-04-15',
      },
    });
    expect(ok.statusCode).toBe(201);
  });

  it('Acknowledgment PDF endpoint returns application/pdf', async () => {
    const lot = await createLot(45);
    const transferRes = await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'PARTIAL',
        to_party_id: toPartyId,
        quantity_bags: 12,
        effective_date: '2026-04-15',
      },
    });
    expect(transferRes.statusCode).toBe(201);
    const transferId = JSON.parse(transferRes.body).data.transfer_id;

    const pdfRes = await app.inject({
      method: 'GET',
      url: `/v1/lots/${lot.id}/transfer/${transferId}/acknowledgment`,
      headers: authHeaders(managerToken),
    });
    expect(pdfRes.statusCode).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(pdfRes.rawPayload.length).toBeGreaterThan(0);
  });

  it('Ownership history endpoint surfaces TRANSFER_OUT rows', async () => {
    const lot = await createLot(35);
    await app.inject({
      method: 'POST',
      url: `/v1/lots/${lot.id}/transfer`,
      headers: authHeaders(managerToken),
      payload: {
        transfer_type: 'PARTIAL',
        to_party_id: toPartyId,
        quantity_bags: 5,
        effective_date: '2026-04-15',
      },
    });

    const res = await app.inject({
      method: 'GET',
      url: `/v1/lots/${lot.id}/ownership-history`,
      headers: authHeaders(managerToken),
    });
    expect(res.statusCode).toBe(200);
    const events = JSON.parse(res.body).data as Array<{ event_type: string }>;
    expect(events.some((e) => e.event_type === 'INITIAL')).toBe(true);
    expect(events.some((e) => e.event_type === 'TRANSFER_OUT')).toBe(true);
  });
});
