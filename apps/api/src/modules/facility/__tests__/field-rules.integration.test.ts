import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@coldchain/db';
import type { FastifyInstance } from 'fastify';
import { addDays, businessDate } from '@coldchain/shared';
import { getTestApp, closeTestApp, TEST_FACILITY_ID } from '../../../test/helpers';
import { billingFixture, POTATO_ID, CHAMBER_A } from '../../invoice/__tests__/billing-fixture';

/**
 * Fields a store requires, and who may date an entry outside the window (docs/32
 * section 2.10).
 */
const RATE_PLAN = '00000000-0000-0000-0000-000000000500';
const prisma = new PrismaClient();
let app: FastifyInstance;
let fx: Awaited<ReturnType<typeof billingFixture>>;
let original: unknown;
let party: string;
const today = businessDate();

const rules = (field_rules: Record<string, string>) => fx.call('PATCH', '/v1/facilities/me', fx.tokens.owner, { settings: { field_rules } });
const arrive = (extra: Record<string, unknown> = {}, token = fx.tokens.operator) =>
  fx.call('POST', '/v1/lots', token, {
    owner_party_id: party, commodity_id: POTATO_ID, rate_plan_id: RATE_PLAN, chamber_id: CHAMBER_A, quantity_bags: 10, ...extra,
  });
const book = (lotId: string, extra: Record<string, unknown> = {}) =>
  fx.call('POST', '/v1/outbound-events', fx.tokens.operator, {
    lot_id: lotId, withdrawal_type: 'PARTIAL', quantity_withdrawn_bags: 2, outbound_date: today, ...extra,
  });

beforeAll(async () => {
  app = await getTestApp();
  fx = await billingFixture(app);
  original = (await prisma.facility.findUniqueOrThrow({ where: { id: TEST_FACILITY_ID } })).settings;
  party = await fx.party('Field Rules Party');
});

afterAll(async () => {
  await fx.call('POST', '/v1/permissions/reset', fx.tokens.owner);
  await fx.cleanup(prisma);
  await prisma.facilitySettingVersion.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
  await prisma.facility.update({ where: { id: TEST_FACILITY_ID }, data: { settings: original as never } });
  await prisma.$disconnect();
  await closeTestApp();
});

describe('fields a store requires', () => {
  it('with no rule every optional field may be left empty', async () => {
    expect((await arrive()).status).toBe(201);
  });

  it('a required arrival field is refused when empty, by its name, and accepted when filled', async () => {
    expect((await rules({ 'arrival.marka': 'REQUIRED', 'arrival.vehicle_number': 'REQUIRED' })).status).toBe(200);
    const refused = await arrive({ vehicle_number: 'LEA-1234' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toBe('Marka / brand mark is required at this store');
    expect(refused.body.error.field).toBe('marka');
    expect((await arrive({ vehicle_number: 'LEA-1234', marka: 'AK' })).status).toBe(201);
  });

  it('weight can be required, and then an arrival without it is refused', async () => {
    await rules({ 'arrival.accepted_weight_kg': 'REQUIRED' });
    expect((await arrive()).body.error.message).toBe('Accepted weight is required at this store');
    expect((await arrive({ accepted_weight_kg: 500 })).status).toBe(201);
  });

  it('a required withdrawal field is refused when empty', async () => {
    await rules({ 'withdrawal.vehicle_number': 'REQUIRED' });
    const lot = await arrive();
    expect(lot.status).toBe(201);
    const refused = await book(lot.body.data.id);
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toBe('Vehicle number is required at this store');
    expect((await book(lot.body.data.id, { vehicle_number: 'LEA-1234' })).status).toBe(201);
  });

  it('refuses a field that is not on the list, and hiding weight here', async () => {
    expect((await rules({ 'arrival.owner_party_id': 'HIDDEN' })).status).toBe(400);
    expect((await rules({ 'arrival.accepted_weight_kg': 'HIDDEN' })).status).toBe(400);
    expect((await rules({})).status).toBe(200);
  });
});

describe('dating an entry outside the window is a permission', () => {
  const tomorrow = addDays(today, 1);

  it('by default a munshi is refused a future date and a manager is not, as before', async () => {
    const refused = await arrive({ inbound_date: tomorrow });
    expect(refused.status).toBe(422);
    expect((await arrive({ inbound_date: tomorrow }, fx.tokens.manager)).status).toBe(201);
  });

  it('the owner can let the munshi do it, and take it from the manager', async () => {
    const put = await fx.call('PUT' as never, '/v1/permissions', fx.tokens.owner, {
      overrides: { OPERATOR: { grant: ['entries.backdate'] }, MANAGER: { revoke: ['entries.backdate'] } },
    });
    expect(put.status).toBe(200);
    expect((await arrive({ inbound_date: tomorrow })).status).toBe(201);
    expect((await arrive({ inbound_date: tomorrow }, fx.tokens.manager)).status).toBe(422);
    await fx.call('POST', '/v1/permissions/reset', fx.tokens.owner);
  });
});

describe('who collected a withdrawal (docs/31 W-1)', () => {
  it('the name and CNIC are kept on the withdrawal, and a store can require the name', async () => {
    await rules({});
    const lot = await arrive();
    const ok = await book(lot.body.data.id, { collected_by_name: 'Rafiq (driver)', collected_by_cnic: '35202-1234567-1' });
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ collected_by_name: 'Rafiq (driver)', collected_by_cnic: '35202-1234567-1' });
    expect((await book(lot.body.data.id, { collected_by_cnic: '1234' })).status).toBe(400);

    await rules({ 'withdrawal.collected_by_name': 'REQUIRED' });
    const refused = await book(lot.body.data.id);
    expect(refused.status).toBe(400);
    expect(refused.body.error.message).toBe('Collected by is required at this store');
    await rules({});
  });
});
