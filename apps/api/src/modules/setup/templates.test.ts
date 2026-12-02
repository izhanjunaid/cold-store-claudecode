import { describe, it, expect } from 'vitest';
import {
  STORE_TEMPLATES,
  seasonDates,
  FacilitySettings,
  TaxRule,
  CreateCommodityRequest,
  CreateChamberRequest,
  CreateRatePlanRequest,
  CreateServiceChargeRequest,
} from '@coldchain/shared';
import { CHART_OF_ACCOUNTS } from '@coldchain/db';

/**
 * Every store template must pass the same checks the screens apply (docs/32 Stage 9), so a
 * later change to a schema breaks a template here, not on a client's first day.
 */
const FAKE_ID = '00000000-0000-0000-0000-00000000abcd';

describe.each(STORE_TEMPLATES.map((t) => [t.id, t] as const))('template %s', (_id, t) => {
  it('its settings are valid settings', () => {
    expect(() => FacilitySettings.partial().parse(t.settings)).not.toThrow();
  });

  it('its goods are valid goods, with a revenue account that exists in the chart', () => {
    for (const g of t.goods) {
      expect(() => CreateCommodityRequest.parse(g)).not.toThrow();
      const account = CHART_OF_ACCOUNTS.find((a) => a.code === g.revenue_account_code);
      expect(account, `${g.name}: account ${g.revenue_account_code}`).toBeDefined();
      expect(account!.cls).toBe('REVENUE');
      expect(account!.type).toBe('DETAIL');
    }
  });

  it('its rooms, rent plans and charges are what the screens would accept', () => {
    for (const r of t.rooms) expect(() => CreateChamberRequest.parse(r)).not.toThrow();
    for (const p of t.ratePlans) {
      if (p.goods) expect(t.goods.map((g) => g.name)).toContain(p.goods);
      const season = p.season ? seasonDates(p.season, '2026-11-18') : undefined;
      expect(() =>
        CreateRatePlanRequest.parse({
          name: p.name,
          commodity_id: p.goods ? FAKE_ID : null,
          rate_type: p.rate_type,
          rate_amount_pkr: p.rate_amount_pkr,
          min_billing_days: p.min_billing_days,
          ...(season ? { season_start_date: season.start, season_end_date: season.end } : {}),
          ...(p.tariff ? { tariff: p.tariff } : {}),
        }),
      ).not.toThrow();
    }
    for (const c of t.serviceCharges) expect(() => CreateServiceChargeRequest.parse(c)).not.toThrow();
    // A charge priced per ton cannot be billed without a weight.
    if (t.serviceCharges.some((c) => c.unit_type === 'PER_TON')) expect(t.settings.hide_weights).toBe(false);
  });

  it('its tax rules are valid and name goods the template has', () => {
    for (const r of t.taxRules) {
      if (r.goods !== 'ALL') for (const g of r.goods) expect(t.goods.map((x) => x.name)).toContain(g);
      expect(() => TaxRule.parse({ ...r, goods: r.goods === 'ALL' ? 'ALL' : r.goods.map(() => FAKE_ID) })).not.toThrow();
    }
  });

  it('a store that lets the munshi dispatch alone also counts his cash', () => {
    if (t.settings.dispatch_solo_mode) expect(t.cashTrackingFromApplyDay).toBe(true);
  });
});

describe('templates', () => {
  it('have distinct ids and names', () => {
    expect(new Set(STORE_TEMPLATES.map((t) => t.id)).size).toBe(STORE_TEMPLATES.length);
    expect(new Set(STORE_TEMPLATES.map((t) => t.name)).size).toBe(STORE_TEMPLATES.length);
  });

  it('a season is the one running, or the next when this year’s has ended', () => {
    expect(seasonDates({ start: '02-01', end: '11-30' }, '2026-06-10')).toEqual({ start: '2026-02-01', end: '2026-11-30' });
    expect(seasonDates({ start: '02-01', end: '11-30' }, '2026-12-05')).toEqual({ start: '2027-02-01', end: '2027-11-30' });
  });
});
