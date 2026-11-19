import { describe, it, expect } from 'vitest';
import { computeStorageCharge, billingPeriodStart, chargesSeasonFee } from './storage-charge';

const base = {
  rateAmountPkr: 10,
  quantityBags: 100,
  minBillingDays: 1,
};

function days(n: number): { periodStart: Date; periodEnd: Date } {
  const start = new Date('2026-01-01');
  const end = new Date(start);
  end.setDate(start.getDate() + n);
  return { periodStart: start, periodEnd: end };
}

describe('computeStorageCharge', () => {
  it('SEASONAL: amount = qty × rate regardless of period length', () => {
    const r = computeStorageCharge({ ...base, rateType: 'SEASONAL_PER_BAG', ...days(60) });
    expect(r.amountPkr).toBe(1000); // 100 × 10
    expect(r.description).toContain('Seasonal');
  });

  it('SEASONAL: same amount for 30-day and 90-day period', () => {
    const r30 = computeStorageCharge({ ...base, rateType: 'SEASONAL_PER_BAG', ...days(30) });
    const r90 = computeStorageCharge({ ...base, rateType: 'SEASONAL_PER_BAG', ...days(90) });
    expect(r30.amountPkr).toBe(r90.amountPkr);
  });

  it('MONTHLY: 29 days → 1 month; 31 days → 2 months', () => {
    const r29 = computeStorageCharge({ ...base, rateType: 'MONTHLY_PER_BAG', ...days(29) });
    const r31 = computeStorageCharge({ ...base, rateType: 'MONTHLY_PER_BAG', ...days(31) });
    expect(r29.amountPkr).toBe(1000); // 100 × 10 × 1
    expect(r31.amountPkr).toBe(2000); // 100 × 10 × 2
  });

  it('MONTHLY: 60 days → 2 months; 61 days → 3 months', () => {
    const r60 = computeStorageCharge({ ...base, rateType: 'MONTHLY_PER_BAG', ...days(60) });
    const r61 = computeStorageCharge({ ...base, rateType: 'MONTHLY_PER_BAG', ...days(61) });
    expect(r60.amountPkr).toBe(2000);
    expect(r61.amountPkr).toBe(3000);
  });

  it('DAILY: amount = qty × rate × days', () => {
    const r = computeStorageCharge({ ...base, rateType: 'DAILY_PER_BAG', ...days(15) });
    expect(r.amountPkr).toBe(15000); // 100 × 10 × 15
    expect(r.days).toBe(15);
  });

  it('min_billing_days floor: same-day (0 days) uses minBillingDays', () => {
    const sameDay = { periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-01-01') };
    const r = computeStorageCharge({ ...base, rateType: 'DAILY_PER_BAG', minBillingDays: 3, ...sameDay });
    expect(r.days).toBe(3);
    expect(r.amountPkr).toBe(3000); // 100 × 10 × 3
  });

  it('rounding: result is rounded to 2 decimals', () => {
    const r = computeStorageCharge({
      rateType: 'DAILY_PER_BAG',
      rateAmountPkr: 3.33,
      quantityBags: 7,
      minBillingDays: 1,
      ...days(3),
    });
    expect(r.amountPkr).toBe(Math.round(7 * 3.33 * 3 * 100) / 100);
    expect(Number.isFinite(r.amountPkr)).toBe(true);
  });

  // docs/25 R-30: the line reads Qty × Unit Price = Amount on every plan.
  it('quantity is bags, bag-months or bag-days, so quantity × unit price = amount', () => {
    for (const rateType of ['SEASONAL_PER_BAG', 'MONTHLY_PER_BAG', 'DAILY_PER_BAG'] as const) {
      const r = computeStorageCharge({ ...base, rateType, ...days(45) });
      expect(Math.round(r.quantity * r.unitPricePkr * 100) / 100).toBe(r.amountPkr);
    }
    expect(computeStorageCharge({ ...base, rateType: 'MONTHLY_PER_BAG', ...days(45) }).quantity).toBe(200);
    expect(computeStorageCharge({ ...base, rateType: 'DAILY_PER_BAG', ...days(15) }).quantity).toBe(1500);
  });

  // docs/25 R-15: one rule for where the current owner's billing starts.
  it('billingPeriodStart is the latest INITIAL/TRANSFER_IN, else the inbound date', () => {
    const inboundDate = new Date('2026-01-01');
    expect(billingPeriodStart({ inboundDate, ownershipHistory: [] })).toEqual(inboundDate);
    expect(
      billingPeriodStart({
        inboundDate,
        ownershipHistory: [
          { eventType: 'INITIAL', effectiveDate: new Date('2026-01-01') },
          { eventType: 'TRANSFER_IN', effectiveDate: new Date('2026-03-01') },
          { eventType: 'TRANSFER_OUT', effectiveDate: new Date('2026-04-01') },
        ],
      }),
    ).toEqual(new Date('2026-03-01'));
  });

  it('TARIFF: bills the plan rule, with qty × unit price = amount', () => {
    const r = computeStorageCharge({
      ...base,
      rateAmountPkr: 30,
      rateType: 'TARIFF_PER_BAG',
      tariff: { opening: { type: 'BLOCK', days: 15, months_charged: 0.5 } },
      ...days(50),
    });
    expect(r.unitPricePkr).toBe(50); // 15 + 30 + 5
    expect(r.quantity).toBe(100);
    expect(r.amountPkr).toBe(5000);
    expect(r.description).toContain('½ month + 1 month + 5 days');
  });

  it('TARIFF without a rule, and an unknown rate type, fail loudly instead of billing as daily', () => {
    expect(() => computeStorageCharge({ ...base, rateType: 'TARIFF_PER_BAG', ...days(10) })).toThrow('no tariff');
    expect(() => computeStorageCharge({ ...base, rateType: 'WEEKLY_PER_BAG' as never, ...days(10) })).toThrow(
      'No storage charge rule',
    );
  });

  it('zero bags throws an error', () => {
    expect(() =>
      computeStorageCharge({ ...base, rateType: 'SEASONAL_PER_BAG', quantityBags: 0, ...days(10) }),
    ).toThrow('quantityBags must be positive');
  });
});

describe('a season fee is owed once (docs/31 T-2), for custom rules too', () => {
  const SEASON_TARIFF = {
    day_rate: null,
    month_counting: 'DAYS_30',
    opening: { type: 'SEASON', fee: 260 },
    remainder: { grace_days: 0, mode: 'FULL_MONTH', half_month_days: 15 },
  };
  const seasonEnd = new Date('2026-10-31T00:00:00Z');
  const base = {
    rateType: 'TARIFF_PER_BAG' as const,
    rateAmountPkr: 40,
    quantityBags: 10,
    minBillingDays: 1,
    tariff: SEASON_TARIFF,
    seasonEndDate: seasonEnd,
  };

  it('knows which plans charge a season fee', () => {
    expect(chargesSeasonFee({ rateType: 'SEASONAL_PER_BAG' })).toBe(true);
    expect(chargesSeasonFee({ rateType: 'TARIFF_PER_BAG', tariff: SEASON_TARIFF })).toBe(true);
    expect(chargesSeasonFee({ rateType: 'TARIFF_PER_BAG', tariff: { opening: { type: 'BLOCK', days: 15, months_charged: 0.5 } } })).toBe(false);
    expect(chargesSeasonFee({ rateType: 'MONTHLY_PER_BAG' })).toBe(false);
  });

  it('with the fee billed already, a stay inside the season costs nothing, and one past it only the months after', () => {
    const inside = { ...base, periodStart: new Date('2026-06-01T00:00:00Z'), periodEnd: new Date('2026-09-01T00:00:00Z') };
    expect(computeStorageCharge(inside).amountPkr).toBe(10 * 260);
    expect(computeStorageCharge({ ...inside, seasonFeeBilled: true }).amountPkr).toBe(0);

    const past = { ...base, periodStart: new Date('2026-06-01T00:00:00Z'), periodEnd: new Date('2026-11-30T00:00:00Z') };
    expect(computeStorageCharge(past).amountPkr).toBe(10 * (260 + 40));
    expect(computeStorageCharge({ ...past, seasonFeeBilled: true }).amountPkr).toBe(10 * 40);
  });
});
