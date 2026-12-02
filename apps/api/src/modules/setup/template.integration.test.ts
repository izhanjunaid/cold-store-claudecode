import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import bcrypt from 'bcryptjs';
import { PrismaClient, seedChartOfAccounts } from '@coldchain/db';
import type { FastifyInstance } from 'fastify';
import { businessDate } from '@coldchain/shared';
import { getTestApp, closeTestApp } from '../../test/helpers';
import { withGuardsDisabled } from '../../test/financial-guards';
import { settingsOn } from '../facility/settings-store';

/**
 * Store templates (docs/32 Stage 9), each applied to a new store of its own: its own
 * facility, chart of accounts and owner, as a client box has on its first day.
 */
const prisma = new PrismaClient();
let app: FastifyInstance;
const STORES = {
  potato: '00000000-0000-0000-0000-00000000f901',
  fruit: '00000000-0000-0000-0000-00000000f902',
  sindh: '00000000-0000-0000-0000-00000000f903',
};
const today = businessDate();

type Store = { id: string; call: (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => Promise<{ status: number; body: any }> };

async function removeStores() {
  const ids = Object.values(STORES);
  await withGuardsDisabled(prisma, async () => {
    const lots = (await prisma.lot.findMany({ where: { facilityId: { in: ids } }, select: { id: true } })).map((l) => l.id);
    await prisma.ownershipHistory.deleteMany({ where: { lotId: { in: lots } } });
    await prisma.lotRackPlacement.deleteMany({ where: { lotId: { in: lots } } });
    await prisma.lotMovement.deleteMany({ where: { lotId: { in: lots } } });
    await prisma.lot.deleteMany({ where: { id: { in: lots } } });
    await prisma.party.deleteMany({ where: { facilityId: { in: ids } } });
    await prisma.ratePlan.deleteMany({ where: { facilityId: { in: ids } } });
    await prisma.serviceCharge.deleteMany({ where: { facilityId: { in: ids } } });
    await prisma.rack.deleteMany({ where: { facilityId: { in: ids } } });
    await prisma.chamber.deleteMany({ where: { facilityId: { in: ids } } });
    await prisma.facilitySettingVersion.deleteMany({ where: { facilityId: { in: ids } } });
    const users = (await prisma.user.findMany({ where: { facilityId: { in: ids } }, select: { id: true } })).map((u) => u.id);
    await prisma.refreshToken.deleteMany({ where: { userId: { in: users } } });
    await prisma.auditLog.deleteMany({ where: { facilityId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.chartOfAccounts.deleteMany({ where: { facilityId: { in: ids } } });
    await prisma.facility.deleteMany({ where: { id: { in: ids } } });
  });
}

async function newStore(id: string, name: string): Promise<Store> {
  await prisma.facility.create({ data: { id, name, city: 'Lahore', settings: { backdating_max_days: null } } });
  await seedChartOfAccounts(prisma, id);
  const email = `owner-${id.slice(-4)}@template.test`;
  await prisma.user.create({
    data: { facilityId: id, email, name: `Owner ${name}`, role: 'OWNER', passwordHash: await bcrypt.hash('admin123', 10) },
  });
  const login = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'x-facility-id': id }, payload: { email, password: 'admin123' } });
  expect(login.statusCode).toBe(200);
  const token = JSON.parse(login.body).data.access_token as string;
  return {
    id,
    call: async (method, url, payload) => {
      const res = await app.inject({ method, url, headers: { authorization: `Bearer ${token}`, 'x-facility-id': id }, payload: payload as never });
      return { status: res.statusCode, body: JSON.parse(res.body || '{}') };
    },
  };
}

let potato: Store;
let fruit: Store;
let sindh: Store;

beforeAll(async () => {
  app = await getTestApp();
  await removeStores();
  potato = await newStore(STORES.potato, 'Template Potato Store');
  fruit = await newStore(STORES.fruit, 'Template Fruit Store');
  sindh = await newStore(STORES.sindh, 'Template Sindh Store');
}, 60_000);

afterAll(async () => {
  await removeStores();
  await prisma.$disconnect();
  await closeTestApp();
}, 60_000);

const settingsOf = async (s: Store) => (await s.call('GET', '/v1/facilities/me')).body.data.settings;

describe('store templates', () => {
  it('lists the three templates to a new store, which may apply one', async () => {
    const r = await fruit.call('GET', '/v1/setup/templates');
    expect(r.status).toBe(200);
    expect(r.body.data.can_apply).toBe(true);
    expect(r.body.data.templates.map((t: { id: string }) => t.id)).toEqual(['potato-season', 'lahore-fruit-mixed', 'sindh-tax-registered']);
  });

  it('the Lahore fruit template: arhtis pay, the gate logs trucks, apples on half a month then months', async () => {
    const r = await fruit.call('POST', '/v1/setup/templates/lahore-fruit-mixed/apply');
    expect(r.status).toBe(201);
    const report = r.body.data;
    expect(report.rooms.map((x: { status: string }) => x.status)).toEqual(['created', 'created', 'created']);
    expect(report.rate_plans.map((x: { name: string }) => x.name)).toEqual(['Apple — half a month, then months', 'Potato — by the month']);
    expect(report.goods.map((g: { status: string }) => g.status).every((s: string) => ['created', 'updated', 'kept'].includes(s))).toBe(true);

    const s = await settingsOf(fruit);
    expect(s).toMatchObject({ bill_farmer_lots_to_arhti: true, book_only_trucks_inside: true, hide_weights: true, peshgi_leave_rule: 'WARN', tax_rules: [] });

    // The apple plan is the owner's adhi-month rule, on the goods as they ended up.
    const plans = (await fruit.call('GET', '/v1/rate-plans')).body.data;
    const apple = plans.find((p: { name: string }) => p.name.startsWith('Apple'));
    expect(apple).toMatchObject({ rate_type: 'TARIFF_PER_BAG', tariff: { opening: { type: 'BLOCK', days: 15, months_charged: 0.5 } } });
    expect(apple.commodity_id).toBe(report.goods.find((g: { name: string }) => g.name.toLowerCase() === 'apple').id);

    // The settings history names the template.
    const history = (await fruit.call('GET', '/v1/facilities/me/settings/history')).body.data;
    expect(history.some((h: { note: string | null }) => h.note === 'Store template: Lahore fruit and mixed store')).toBe(true);
  });

  it('applying the same template again adds nothing', async () => {
    const r = await fruit.call('POST', '/v1/setup/templates/lahore-fruit-mixed/apply');
    expect(r.status).toBe(201);
    for (const list of [r.body.data.rooms, r.body.data.rate_plans, r.body.data.service_charges]) {
      expect(list.every((x: { status: string }) => x.status === 'kept')).toBe(true);
    }
    expect(await prisma.chamber.count({ where: { facilityId: STORES.fruit } })).toBe(3);
  });

  it('the potato template: season rent with monthly overstay, Urdu, a lone munshi whose cash is counted, marka required', async () => {
    const r = await potato.call('POST', '/v1/setup/templates/potato-season/apply');
    expect(r.status).toBe(201);
    const s = await settingsOf(potato);
    expect(s).toMatchObject({
      language: 'ur',
      dispatch_solo_mode: true,
      cash_tracking_from: today,
      peshgi_leave_rule: 'MANAGER',
      field_rules: { 'arrival.marka': 'REQUIRED' },
    });
    const plan = (await potato.call('GET', '/v1/rate-plans')).body.data[0];
    expect(plan).toMatchObject({ rate_type: 'TARIFF_PER_BAG', rate_amount_pkr: 40, tariff: { opening: { type: 'SEASON', fee: 260 } } });
    expect(plan.season_end_date.slice(5)).toBe('11-30');
    expect(plan.season_end_date >= today).toBe(true);
  });

  it('the Sindh template: tax on processed goods only, weights required, its own bill series, chambers', async () => {
    const r = await sindh.call('POST', '/v1/setup/templates/sindh-tax-registered/apply');
    expect(r.status).toBe(201);
    const frozen = r.body.data.goods.find((g: { name: string }) => g.name.toLowerCase() === 'frozen vegetables');
    const s = await settingsOf(sindh);
    expect(s.tax_rules).toEqual([{ name: 'Sales tax on services', authority: 'SRB', rate_pct: 15, goods: [frozen.id] }]);
    expect(s).toMatchObject({
      hide_weights: false,
      field_rules: { 'arrival.accepted_weight_kg': 'REQUIRED' },
      numbering: { invoice: { code: 'SI', period: 'none', start: 1, width: 5 } },
      words: { Room: 'Chamber' },
    });
    // A store that has never traded takes the template from the start: a bill entered for an
    // earlier day is taxed by it too, and no "before" row is written.
    expect((await settingsOn(prisma, STORES.sindh, '2025-01-01')).tax_rules).toEqual(s.tax_rules);
    expect(await prisma.facilitySettingVersion.count({ where: { facilityId: STORES.sindh, note: 'Value before the first saved change' } })).toBe(0);
    // A charge priced per ton is allowed because the template shows weights.
    expect(r.body.data.service_charges[0]).toMatchObject({ name: 'Handling per ton', status: 'created' });
  });

  it('is refused once the store has stored goods', async () => {
    const party = await fruit.call('POST', '/v1/parties', { name: 'First Client', party_type: 'FARMER', phone_primary: '03001112233', credit_terms_days: 0 });
    expect(party.status).toBe(201);
    const room = (await prisma.chamber.findFirstOrThrow({ where: { facilityId: STORES.fruit } })).id;
    const plan = (await prisma.ratePlan.findFirstOrThrow({ where: { facilityId: STORES.fruit, name: 'Potato — by the month' } }));
    const lot = await fruit.call('POST', '/v1/lots', {
      owner_party_id: party.body.data.id, commodity_id: plan.commodityId, rate_plan_id: plan.id, chamber_id: room, quantity_bags: 5,
    });
    expect(lot.status).toBe(201);

    expect((await fruit.call('GET', '/v1/setup/templates')).body.data.can_apply).toBe(false);
    const refused = await fruit.call('POST', '/v1/setup/templates/potato-season/apply');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('TEMPLATE_STORE_STARTED');
  });

  it('an unknown template is refused', async () => {
    expect((await sindh.call('POST', '/v1/setup/templates/nope/apply')).status).toBe(404);
  });
});
