import type { RateType } from '@coldchain/db';
import { computeTariffCharge, round2, Tariff } from '@coldchain/shared';

export interface StorageChargeInput {
  rateType: RateType;
  rateAmountPkr: number;
  quantityBags: number;
  periodStart: Date;
  periodEnd: Date;
  minBillingDays: number;
  /** TARIFF_PER_BAG only: the plan's rule, and the season end it may refer to. */
  tariff?: unknown;
  seasonEndDate?: Date | null;
  /** The lot's season rent is already billed (to the owner who sold it): a seasonal plan charges nothing more. */
  seasonFeeBilled?: boolean;
  /**
   * Rent per unit already billed on these units for this same stay (period bills made
   * while the goods were in the room). The charge is what the whole stay costs per unit,
   * less this: so however often a stay is billed in parts, the parts add up to exactly
   * what one bill at the end would have been, and no day is billed twice.
   */
  alreadyBilledPerUnitPkr?: number;
  /** Always state the charge as units x a net price per unit (period bills, which are summed later). */
  perUnitLine?: boolean;
}

export interface StorageChargeResult {
  description: string;
  /** Bags (seasonal), bag-months (monthly) or bag-days (daily): quantity × unit price = amount. */
  quantity: number;
  unitPricePkr: number;
  amountPkr: number;
  days: number;
}

/**
 * Where the current owner's billing window starts: the latest INITIAL or
 * TRANSFER_IN ownership event, else the lot's inbound date. The one rule the
 * withdrawal invoice, the FULL-transfer bill and the revenue accrual share — the
 * accrual and the invoice never converge if they start the window differently
 * (docs/25 R-15).
 */
export function billingPeriodStart(lot: {
  inboundDate: Date;
  ownershipHistory: { eventType: string; effectiveDate: Date }[];
  /** Set when a buyer took the lot over with its unbilled rent: rent runs from the seller's start. */
  rentStartDate?: Date | null;
}): Date {
  if (lot.rentStartDate) return lot.rentStartDate;
  const starts = lot.ownershipHistory
    .filter((h) => h.eventType === 'INITIAL' || h.eventType === 'TRANSFER_IN')
    .map((h) => h.effectiveDate.getTime());
  return starts.length > 0 ? new Date(Math.max(...starts)) : lot.inboundDate;
}

/**
 * Does this plan charge a season fee, owed once per unit per season? A plain seasonal plan,
 * or a custom rule that opens with a season fee (docs/31 T-2). At a change of owner the
 * seller is billed it, and the units the buyer holds are marked so it is not billed again.
 */
export function chargesSeasonFee(plan: { rateType: RateType; tariff?: unknown }): boolean {
  if (plan.rateType === 'SEASONAL_PER_BAG') return true;
  if (plan.rateType !== 'TARIFF_PER_BAG' || !plan.tariff) return false;
  return Tariff.parse(plan.tariff).opening.type === 'SEASON';
}

/**
 * A custom rule for a stay whose season fee was billed already (to the owner who sold the
 * units): no fee, but the season still counts as covered, so only the time after the season
 * end is charged; and no minimum inside the season, which the fee met.
 */
export function withoutBilledSeasonFee(
  tariff: Tariff,
  minBillingDays: number,
  start: Date,
  seasonEndDate: Date | null | undefined,
): { tariff: Tariff; minBillingDays: number } {
  if (tariff.opening.type !== 'SEASON') return { tariff, minBillingDays };
  const inSeason = !!seasonEndDate && start <= seasonEndDate;
  return { tariff: { ...tariff, opening: { type: 'SEASON', fee: 0 } }, minBillingDays: inSeason ? 0 : minBillingDays };
}

export function computeStorageCharge(input: StorageChargeInput): StorageChargeResult {
  const whole = wholeStayCharge(input);
  const billed = input.alreadyBilledPerUnitPkr ?? 0;
  if (billed <= 0 && !input.perUnitLine) return whole;

  // What one unit owes for the whole stay, less what it was already billed.
  const perUnit = wholeStayCharge({ ...input, quantityBags: 1 }).amountPkr;
  const net = Math.max(0, round2(perUnit - billed));
  return {
    description:
      billed > 0 ? `${whole.description}; less Rs.${round2(billed)} per unit already billed` : whole.description,
    quantity: input.quantityBags,
    unitPricePkr: net,
    amountPkr: round2(input.quantityBags * net),
    days: whole.days,
  };
}

/** The rent on these units from the start of the stay to the end date, as one bill. */
function wholeStayCharge(input: StorageChargeInput): StorageChargeResult {
  if (input.quantityBags <= 0) throw new Error('quantityBags must be positive');

  const diffMs = input.periodEnd.getTime() - input.periodStart.getTime();
  const rawDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  const days = Math.max(rawDays, input.minBillingDays);

  const rate = input.rateAmountPkr;
  const bags = input.quantityBags;

  if (input.rateType === 'SEASONAL_PER_BAG') {
    if (input.seasonFeeBilled) {
      return {
        description: `Storage (Seasonal) — ${bags} bags, season rent already billed to the previous owner`,
        quantity: bags,
        unitPricePkr: 0,
        amountPkr: 0,
        days,
      };
    }
    return {
      description: `Storage (Seasonal) — ${bags} bags × Rs.${rate}`,
      quantity: bags,
      unitPricePkr: rate,
      amountPkr: round2(bags * rate),
      days,
    };
  }

  if (input.rateType === 'MONTHLY_PER_BAG') {
    const months = Math.ceil(days / 30);
    return {
      description: `Storage (Monthly) — ${bags} bags × ${months} month(s) = ${bags * months} bag-months × Rs.${rate}`,
      quantity: bags * months,
      unitPricePkr: rate,
      amountPkr: round2(bags * months * rate),
      days,
    };
  }

  if (input.rateType === 'DAILY_PER_BAG') {
    return {
      description: `Storage (Daily) — ${bags} bags × ${days} day(s) = ${bags * days} bag-days × Rs.${rate}`,
      quantity: bags * days,
      unitPricePkr: rate,
      amountPkr: round2(bags * days * rate),
      days,
    };
  }

  if (input.rateType === 'TARIFF_PER_BAG') {
    if (!input.tariff) throw new Error('A TARIFF_PER_BAG rate plan has no tariff');
    const parsed = Tariff.parse(input.tariff);
    const rule = input.seasonFeeBilled
      ? withoutBilledSeasonFee(parsed, input.minBillingDays, input.periodStart, input.seasonEndDate)
      : { tariff: parsed, minBillingDays: input.minBillingDays };
    const t = computeTariffCharge(
      {
        monthRatePkr: rate,
        minBillingDays: rule.minBillingDays,
        seasonEndDate: input.seasonEndDate,
        tariff: rule.tariff,
      },
      bags,
      input.periodStart,
      input.periodEnd,
    );
    return {
      description: `Storage — ${t.breakdown.map((b) => b.label).join(' + ') || 'no charge'} (Rs.${t.perBagPkr} per bag × ${bags} bags)`,
      quantity: bags,
      unitPricePkr: t.perBagPkr,
      amountPkr: t.amountPkr,
      days: t.days,
    };
  }

  // A new RateType must be billed deliberately — never silently as daily.
  const unhandled: never = input.rateType;
  throw new Error(`No storage charge rule for rate type ${String(unhandled)}`);
}
