import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { withGuardsDisabled } from '../../../test/financial-guards';
import { getTestApp, closeTestApp, loginAsRole, authHeaders, TEST_FACILITY_ID } from '../../../test/helpers';
import { PrismaClient } from '@coldchain/db';
import type { FastifyInstance } from 'fastify';
import { renderDispatchNote, renderStorageReceipt } from '../../pdf/pdf.service';

vi.mock('../../pdf/pdf.service', () => ({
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
const RATE_PLAN_SEASONAL = '00000000-0000-0000-0000-000000000501';

let app: FastifyInstance;
let managerToken: string;
let operatorToken: string;
let securityToken: string;
let accountantToken: string;
let testPartyId: string;

async function cleanup() {
  await withGuardsDisabled(prisma, async () => {
    await prisma.gatePass.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
    await prisma.paymentAllocation.deleteMany({ where: { payment: { facilityId: TEST_FACILITY_ID } } });
    await prisma.payment.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
    await prisma.invoiceLineItem.deleteMany({ where: { invoice: { facilityId: TEST_FACILITY_ID } } });
    await prisma.invoice.updateMany({ where: { facilityId: TEST_FACILITY_ID }, data: { journalEntryId: null } });
    await prisma.invoice.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
    await prisma.outboundEvent.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
    await prisma.ownershipHistory.deleteMany({ where: { lot: { facilityId: TEST_FACILITY_ID } } });
    await prisma.lot.updateMany({ where: { facilityId: TEST_FACILITY_ID }, data: { status: 'ACTIVE' } });
    await prisma.lot.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
    await prisma.journalEntryLine.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
    await prisma.journalEntry.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
  });
}

async function createLot(extra: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/lots',
    headers: authHeaders(operatorToken),
    payload: {
      owner_party_id: testPartyId,
      commodity_id: POTATO_ID,
      rate_plan_id: RATE_PLAN_SEASONAL,
      chamber_id: CHAMBER_A,
      quantity_bags: 100,
      accepted_weight_kg: 2000,
      inbound_date: '2026-04-10',
      ...extra,
    },
  });
  expect(res.statusCode).toBe(201);
  return JSON.parse(res.body).data as { id: string; lot_number: string };
}

/** Outbound of the whole lot. `finalize: false` leaves it PENDING (no invoice yet). */
async function createOutbound(lotId: string, opts: { finalize?: boolean; extra?: Record<string, unknown> } = {}) {
  const create = await app.inject({
    method: 'POST',
    url: '/v1/outbound-events',
    headers: authHeaders(operatorToken),
    payload: {
      lot_id: lotId,
      withdrawal_type: 'FULL',
      quantity_withdrawn_bags: 100,
      outbound_date: '2026-09-01',
      vehicle_number: 'LHR-7001',
      ...opts.extra,
    },
  });
  expect(create.statusCode).toBe(201);
  const ob = JSON.parse(create.body).data as { id: string; dispatch_note_number: string; invoice_id: string | null };
  if (opts.finalize === false) return ob;

  await app.inject({
    method: 'PATCH',
    url: `/v1/outbound-events/${ob.id}/weight`,
    headers: authHeaders(operatorToken),
    payload: { outbound_weight_kg: 1950 },
  });
  const fin = await app.inject({
    method: 'POST',
    url: `/v1/outbound-events/${ob.id}/finalize`,
    headers: authHeaders(managerToken),
    payload: {},
  });
  expect(fin.statusCode).toBe(200);
  return { ...ob, invoice_id: JSON.parse(fin.body).data.invoice_id as string };
}

async function payInvoice(invoiceId: string) {
  const fin = await app.inject({
    method: 'POST',
    url: `/v1/invoices/${invoiceId}/finalize`,
    headers: authHeaders(managerToken),
    payload: {},
  });
  expect(fin.statusCode).toBe(200);
  const total = Number(JSON.parse(fin.body).data.total_pkr);
  const pay = await app.inject({
    method: 'POST',
    url: '/v1/payments',
    headers: authHeaders(accountantToken),
    payload: {
      party_id: testPartyId,
      payment_date: '2026-09-01',
      amount_pkr: total,
      payment_method: 'CASH',
      allocations: [{ invoice_id: invoiceId, allocated_amount_pkr: total }],
    },
  });
  expect(pay.statusCode).toBe(201);
}

const exit = (token: string, id: string, payload: Record<string, unknown> = {}) =>
  app.inject({ method: 'POST', url: `/v1/gate/outward/${id}/exit`, headers: authHeaders(token), payload });

const lookup = (token: string, number: string) =>
  app.inject({ method: 'GET', url: `/v1/gate/lookup?number=${encodeURIComponent(number)}`, headers: authHeaders(token) });

beforeAll(async () => {
  app = await getTestApp();
  await cleanup();
  managerToken = (await loginAsRole(app, 'MANAGER')).accessToken;
  operatorToken = (await loginAsRole(app, 'OPERATOR')).accessToken;
  securityToken = (await loginAsRole(app, 'SECURITY')).accessToken;
  accountantToken = (await loginAsRole(app, 'ACCOUNTANT')).accessToken;

  const partyRes = await app.inject({
    method: 'POST',
    url: '/v1/parties',
    headers: authHeaders(operatorToken),
    payload: {
      name: `Desk-Farmer-${Date.now()}`,
      party_type: 'FARMER',
      phone_primary: `0302${Date.now()}`.slice(0, 11),
      credit_terms_days: 30,
    },
  });
  testPartyId = JSON.parse(partyRes.body).data.id;
}, 30_000);

afterAll(async () => {
  await cleanup();
  await closeTestApp();
  await prisma.$disconnect();
});

describe('Gate desk — the printed document is the gate pass', () => {
  it('lot and outbound keep the driver details that used to live only in the gate log', async () => {
    await cleanup();
    const lot = await createLot({ driver_name: 'Aslam', driver_phone: '03001112223', bilty_number: 'BLT-9' });
    const got = JSON.parse((await app.inject({ method: 'GET', url: `/v1/lots/${lot.id}`, headers: authHeaders(operatorToken) })).body).data;
    expect(got).toMatchObject({ driver_name: 'Aslam', driver_phone: '03001112223', bilty_number: 'BLT-9' });

    const ob = await createOutbound(lot.id, { finalize: false, extra: { driver_name: 'Bashir', bilty_number: 'BLT-10' } });
    const gotOb = JSON.parse((await app.inject({ method: 'GET', url: `/v1/outbound-events/${ob.id}`, headers: authHeaders(operatorToken) })).body).data;
    expect(gotOb).toMatchObject({ driver_name: 'Bashir', bilty_number: 'BLT-10', gate_exited_at: null, gate_mismatch_flag: false });
  });

  it('prints one page per configured copy, with the commodity filled in', async () => {
    await cleanup();
    const lot = await createLot({ driver_name: 'Aslam' });
    const ob = await createOutbound(lot.id, { finalize: false });

    vi.mocked(renderDispatchNote).mockClear();
    const dn = await app.inject({ method: 'GET', url: `/v1/outbound-events/${ob.id}/dispatch-note`, headers: authHeaders(operatorToken) });
    expect(dn.statusCode).toBe(200);
    const dnArgs = vi.mocked(renderDispatchNote).mock.calls[0]![0];
    expect(dnArgs.copies).toEqual(['Party', 'Driver', 'Office']);
    expect(dnArgs.commodityName).not.toBe('');

    vi.mocked(renderStorageReceipt).mockClear();
    const rc = await app.inject({ method: 'GET', url: `/v1/lots/${lot.id}/receipt`, headers: authHeaders(operatorToken) });
    expect(rc.statusCode).toBe(200);
    const rcArgs = vi.mocked(renderStorageReceipt).mock.calls[0]![0];
    expect(rcArgs.copies).toEqual(['Party', 'Driver', 'Office']);
    expect(rcArgs.driverName).toBe('Aslam');
  });

  it('looks a pass up by its printed number: outward shows payment, inward shows the lot', async () => {
    await cleanup();
    const lot = await createLot();
    const ob = await createOutbound(lot.id);

    const out = JSON.parse((await lookup(securityToken, ob.dispatch_note_number)).body).data;
    expect(out).toMatchObject({ kind: 'OUTWARD', id: ob.id, bags: 100, exited_at: null });
    expect(out.payment.state).toBe('UNPAID');
    expect(out.commodity_name).toBeTruthy();

    const inn = JSON.parse((await lookup(securityToken, lot.lot_number.toLowerCase())).body).data;
    expect(inn).toMatchObject({ kind: 'INWARD', lot_number: lot.lot_number, bags: 100 });
  });

  it('an unknown pass number cannot be looked up', async () => {
    const res = await lookup(securityToken, 'DN-999999-9999');
    expect(res.statusCode).toBe(404);
    expect(JSON.parse(res.body).error.code).toBe('GATE_PASS_NOT_FOUND');
    expect((await lookup(securityToken, 'whatever')).statusCode).toBe(404);
  });

  it('exit is blocked while the invoice is unpaid', async () => {
    await cleanup();
    const ob = await createOutbound((await createLot()).id);
    const res = await exit(securityToken, ob.id, { counted_bags: 100 });
    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body).error.code).toBe('GATE_OUTWARD_BLOCKED');

    // and nothing was stamped
    const row = await prisma.outboundEvent.findUnique({ where: { id: ob.id } });
    expect(row!.gateExitedAt).toBeNull();
  });

  it('exit is blocked while the outbound has no invoice yet (still PENDING)', async () => {
    await cleanup();
    const ob = await createOutbound((await createLot()).id, { finalize: false });
    const res = await exit(securityToken, ob.id);
    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body).error.code).toBe('GATE_OUTWARD_BLOCKED');
  });

  it('SECURITY cannot authorise credit — only a MANAGER+ can', async () => {
    await cleanup();
    const ob = await createOutbound((await createLot()).id);

    const denied = await exit(securityToken, ob.id, { credit_authorization: true });
    expect(denied.statusCode).toBe(403);
    expect(JSON.parse(denied.body).error.code).toBe('GATE_CREDIT_AUTH_REQUIRES_MANAGER');
    expect((await prisma.outboundEvent.findUnique({ where: { id: ob.id } }))!.gateExitedAt).toBeNull();

    const allowed = await exit(managerToken, ob.id, { credit_authorization: true });
    expect(allowed.statusCode).toBe(200);
    const data = JSON.parse(allowed.body).data;
    expect(data.exited_at).toBeTruthy();
    expect(data.credit_authorized).toBe(true);
    const row = await prisma.outboundEvent.findUnique({ where: { id: ob.id } });
    expect(row!.creditAuthorizedBy).toBeTruthy();
    expect(row!.gateExitedBy).toBeTruthy();
  });

  it('a paid invoice lets SECURITY out with no credit needed; a short count raises the mismatch flag', async () => {
    await cleanup();
    const ob = await createOutbound((await createLot()).id);
    await payInvoice(ob.invoice_id!);

    const res = await exit(securityToken, ob.id, { counted_bags: 96 });
    expect(res.statusCode).toBe(200);
    const data = JSON.parse(res.body).data;
    expect(data).toMatchObject({ gate_count: 96, mismatch: true, credit_authorized: false });
    expect(data.payment.state).toBe('PAID');
  });

  it('a matching count does not raise the flag', async () => {
    await cleanup();
    const ob = await createOutbound((await createLot()).id);
    await payInvoice(ob.invoice_id!);
    const data = JSON.parse((await exit(securityToken, ob.id, { counted_bags: 100 })).body).data;
    expect(data.mismatch).toBe(false);
  });

  it('a truck cannot exit twice on the same pass', async () => {
    await cleanup();
    const ob = await createOutbound((await createLot()).id);
    await payInvoice(ob.invoice_id!);
    expect((await exit(securityToken, ob.id)).statusCode).toBe(200);
    const again = await exit(securityToken, ob.id);
    expect(again.statusCode).toBe(409);
    expect(JSON.parse(again.body).error.code).toBe('GATE_PASS_INVALID_STATE');
  });

  it('credit authorised earlier still counts at the gate', async () => {
    await cleanup();
    const ob = await createOutbound((await createLot()).id);
    await prisma.outboundEvent.update({
      where: { id: ob.id },
      data: { creditAuthorizedAt: new Date() },
    });
    expect((await exit(securityToken, ob.id)).statusCode).toBe(200);
  });

  it('the recent list shows today\'s inward and outward passes with their exit state', async () => {
    await cleanup();
    const lot = await createLot();
    const ob = await createOutbound(lot.id);
    const data = JSON.parse((await app.inject({ method: 'GET', url: '/v1/gate/recent', headers: authHeaders(securityToken) })).body).data;
    expect(data.inward.map((p: { pass_number: string }) => p.pass_number)).toContain(lot.lot_number);
    const outward = data.outward.find((p: { id: string }) => p.id === ob.id);
    expect(outward).toMatchObject({ pass_number: ob.dispatch_note_number, exited_at: null });
  });

  it('only users with gate access can use the desk', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/gate/recent' });
    expect(res.statusCode).toBe(401);
  });
});
