import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@coldchain/db';
import type { FastifyInstance } from 'fastify';
import { addDays, businessDate } from '@coldchain/shared';
import { getTestApp, closeTestApp, TEST_FACILITY_ID } from '../../../test/helpers';
import { settingsOn } from '../../facility/settings-store';
import { billingFixture, POTATO_ID } from './billing-fixture';

/**
 * Tax as named, dated rules (docs/32 section 2.8): a bill is taxed under the rules in
 * force on its own date, for its own goods, and keeps the rule's name.
 */
const prisma = new PrismaClient();
let app: FastifyInstance;
let fx: Awaited<ReturnType<typeof billingFixture>>;
let original: unknown;
const today = businessDate();
const OTHER_GOODS = '00000000-0000-0000-0000-000000000101'; // not what the fixture stores

const rules = (tax_rules: unknown[], extra: Record<string, unknown> = {}) =>
  fx.call('PATCH', '/v1/facilities/me', fx.tokens.owner, { settings: { tax_rules }, ...extra });

const bill = async (partyId: string) => (await fx.invoice(partyId, { inbound: addDays(today, -40), outbound: today })).invoice;

beforeAll(async () => {
  app = await getTestApp();
  fx = await billingFixture(app);
  original = (await prisma.facility.findUniqueOrThrow({ where: { id: TEST_FACILITY_ID } })).settings;
});

afterAll(async () => {
  await fx.cleanup(prisma);
  await prisma.facilitySettingVersion.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
  await prisma.facility.update({ where: { id: TEST_FACILITY_ID }, data: { settings: original as never } });
  await prisma.$disconnect();
  await closeTestApp();
});

describe('tax rules on bills', () => {
  it('no rule: no tax, and nothing is named', async () => {
    const inv = await bill(await fx.party('Tax None Party'));
    expect(Number(inv.gst_rate)).toBe(0);
    expect(inv.tax_label ?? null).toBeNull();
  });

  it('a rule for all goods taxes the bill and the bill keeps its name', async () => {
    expect((await rules([{ name: 'sales tax on services', authority: 'PRA', rate_pct: 8, goods: 'ALL' }])).status).toBe(200);
    const inv = await bill(await fx.party('Tax Punjab Party'));
    expect(Number(inv.gst_rate)).toBe(8);
    expect(inv.tax_label).toBe('PRA sales tax on services');
    expect(Number(inv.gst_amount_pkr)).toBeCloseTo(Number(inv.sub_total_pkr) * 0.08, 2);

    // Renaming the rule later does not reword the bill already made.
    await rules([{ name: 'provincial tax', authority: 'PRA', rate_pct: 8, goods: 'ALL' }]);
    const again = (await fx.call('GET', `/v1/invoices/${inv.id}`, fx.tokens.owner)).body.data;
    expect(again.tax_label).toBe('PRA sales tax on services');
  });

  it('a rule that lists other goods leaves these goods exempt', async () => {
    await rules([{ name: 'sales tax on services', authority: 'SRB', rate_pct: 15, goods: [OTHER_GOODS] }]);
    expect(Number((await bill(await fx.party('Tax Exempt Party'))).gst_rate)).toBe(0);
    await rules([{ name: 'sales tax on services', authority: 'SRB', rate_pct: 15, goods: [POTATO_ID] }]);
    expect(Number((await bill(await fx.party('Tax Listed Party'))).gst_rate)).toBe(15);
  });

  it('a new rate saved for a future day does not touch today’s bills', async () => {
    await rules([{ name: 'sales tax on services', authority: 'PRA', rate_pct: 5, goods: 'ALL' }]);
    const from = addDays(today, 30);
    const saved = await rules([{ name: 'sales tax on services', authority: 'PRA', rate_pct: 8, goods: 'ALL' }], { effective_from: from });
    expect(saved.status).toBe(200);
    expect(saved.body.data.pending_settings.map((p: { key: string }) => p.key)).toContain('tax_rules');

    expect(Number((await bill(await fx.party('Tax Dated Party'))).gst_rate)).toBe(5);
    expect((await settingsOn(prisma, TEST_FACILITY_ID, from)).tax_rules[0]!.rate_pct).toBe(8);
  });

  it('a malformed rule is refused', async () => {
    expect((await rules([{ name: '', rate_pct: 8 }])).status).toBe(400);
    expect((await rules([{ name: 'x', rate_pct: 140 }])).status).toBe(400);
  });
});
