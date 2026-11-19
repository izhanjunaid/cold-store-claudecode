import type { FacilitySettingsType, NumberedPaper, PaperNumbering } from './schemas/facility';
import type { FieldRule } from './field-rules';
import type { Tariff } from './tariff';
import { SEEDED_COMMODITY_REVENUE_ACCOUNT, SYSTEM_ACCOUNTS } from './accounting-accounts';

/**
 * Store templates (docs/32 sections 2.12 and Stage 9).
 *
 * A template is data: the settings, goods and units, rooms, rent plans and charges a kind
 * of store starts with. A new store applies one from the Settings screen on its first day,
 * then the owner adjusts. Nothing here is code a client could not have typed himself on
 * the screens: applying a template goes through the same checks.
 *
 * The three kinds come from the research in docs/29. Where a value is a guess it says so:
 * prices especially are examples to be changed, not rates found in a source. Tax rates
 * must be confirmed with the store's tax adviser before bills are made.
 */

export type TemplateId = 'potato-season' | 'lahore-fruit-mixed' | 'sindh-tax-registered';

export interface TemplateGoods {
  name: string;
  unit_label: string;
  unit_name: string;
  unit_name_urdu: string | null;
  space_factor: number;
  revenue_account_code: string;
  default_storage_days_alert?: number;
}

export interface TemplateRatePlan {
  name: string;
  /** The goods it applies to, by name; null = any goods. */
  goods: string | null;
  rate_type: 'SEASONAL_PER_BAG' | 'MONTHLY_PER_BAG' | 'DAILY_PER_BAG' | 'TARIFF_PER_BAG';
  rate_amount_pkr: number;
  /** The season by month and day ("02-01"); the year is the season running or next, worked out when applied. */
  season?: { start: string; end: string };
  min_billing_days: number;
  tariff?: Tariff;
}

export interface StoreTemplate {
  id: TemplateId;
  name: string;
  /** Who it suits, in one or two sentences, for the owner choosing. */
  description: string;
  /** What the store does differently, as short lines for the screen. */
  points: string[];
  /** Business settings. Tax rules name their goods, resolved to ids when applied. */
  settings: Partial<Omit<FacilitySettingsType, 'tax_rules' | 'numbering' | 'field_rules'>> & {
    field_rules?: Record<string, FieldRule>;
    numbering?: Partial<Record<NumberedPaper, PaperNumbering>>;
  };
  taxRules: { name: string; authority: string; rate_pct: number; goods: 'ALL' | string[] }[];
  /** Turned on with the template, dated the day it is applied. */
  cashTrackingFromApplyDay?: boolean;
  goods: TemplateGoods[];
  rooms: { name: string; max_capacity_bags: number }[];
  ratePlans: TemplateRatePlan[];
  serviceCharges: { name: string; unit_type: 'PER_BAG' | 'PER_TON' | 'FLAT'; unit_price_pkr: number; apply_at_dispatch: boolean }[];
}

const POTATO: TemplateGoods = {
  name: 'Potato',
  unit_label: 'Bags',
  unit_name: 'Bag',
  unit_name_urdu: 'بوری',
  space_factor: 1,
  revenue_account_code: SEEDED_COMMODITY_REVENUE_ACCOUNT['POTATO']!,
  default_storage_days_alert: 180,
};

export const STORE_TEMPLATES: StoreTemplate[] = [
  {
    id: 'potato-season',
    name: 'Potato season store',
    description:
      'A potato store of the Okara and Sahiwal kind: potatoes in bags, one rent per bag for the season, farmers paying before their goods leave, peshgi lent against the stock.',
    points: [
      'Potatoes in bags; no weighing',
      'One rent per bag for the season, then a monthly rent for goods kept longer',
      'Farmers pay before goods leave; peshgi against stock needs a manager at the desk',
      'Marka must be written on every arrival',
      "Urdu on the munshi's screens; one munshi can finish a paid truck alone",
      'No sales tax on bills',
    ],
    settings: {
      hide_weights: true,
      transfer_rent_rule: 'SELLER_BILLED',
      peshgi_leave_rule: 'MANAGER',
      bill_farmer_lots_to_arhti: false,
      dispatch_solo_mode: true,
      language: 'ur',
      field_rules: { 'arrival.marka': 'REQUIRED' },
    },
    taxRules: [],
    cashTrackingFromApplyDay: true,
    goods: [POTATO],
    rooms: [
      { name: 'Room 1', max_capacity_bags: 15000 },
      { name: 'Room 2', max_capacity_bags: 15000 },
      { name: 'Room 3', max_capacity_bags: 15000 },
      { name: 'Room 4', max_capacity_bags: 15000 },
    ],
    ratePlans: [
      {
        // Rs 260 a bag for the season is the figure a Sahiwal district committee fixed in a
        // reported dispute (docs/29, Dawn); the Rs 40 a month after the season is a guess.
        name: 'Potato — season, then by the month',
        goods: 'Potato',
        rate_type: 'TARIFF_PER_BAG',
        rate_amount_pkr: 40,
        season: { start: '02-01', end: '11-30' },
        min_billing_days: 1,
        tariff: {
          day_rate: null,
          month_counting: 'DAYS_30',
          opening: { type: 'SEASON', fee: 260 },
          remainder: { grace_days: 0, mode: 'FULL_MONTH', half_month_days: 15 },
        },
      },
    ],
    serviceCharges: [
      // Rs 30 a bag for loading and unloading is the figure a 2015 Ministry of Commerce study assumed (docs/29).
      { name: 'Labour (palledari) per bag', unit_type: 'PER_BAG', unit_price_pkr: 30, apply_at_dispatch: false },
    ],
  },
  {
    id: 'lahore-fruit-mixed',
    name: 'Lahore fruit and mixed store',
    description:
      'A Lahore store of fruit and potatoes: apples in crates on half a month then months, potatoes in bags by the month, arhtis paying for their farmers, regular traders on khata.',
    points: [
      'Apples in crates; potatoes in bags; no weighing',
      'Apples: half a month, then whole months, then days. Potatoes: by the month',
      "A farmer's lots are billed to his arhti",
      'Peshgi against stock is flagged at the desk',
      'Separate desk, manager and gate: the desk books only trucks the gate has logged in',
      'No sales tax on bills',
    ],
    settings: {
      hide_weights: true,
      transfer_rent_rule: 'SELLER_BILLED',
      peshgi_leave_rule: 'WARN',
      bill_farmer_lots_to_arhti: true,
      dispatch_solo_mode: false,
      book_only_trucks_inside: true,
      language: 'en',
    },
    taxRules: [],
    goods: [
      {
        name: 'Apple',
        unit_label: 'Crates',
        unit_name: 'Crate',
        unit_name_urdu: 'پیٹی',
        // How much room a crate takes against a bag is not known; the owner sets it.
        space_factor: 1,
        revenue_account_code: SEEDED_COMMODITY_REVENUE_ACCOUNT['APPLE']!,
        default_storage_days_alert: 90,
      },
      POTATO,
    ],
    rooms: [
      { name: 'Fruit room 1', max_capacity_bags: 20000 },
      { name: 'Fruit room 2', max_capacity_bags: 20000 },
      { name: 'Potato room', max_capacity_bags: 20000 },
    ],
    ratePlans: [
      {
        // The owner's own rule for apples (PROGRESS.md); the Rs 30 a crate a month is a guess.
        name: 'Apple — half a month, then months',
        goods: 'Apple',
        rate_type: 'TARIFF_PER_BAG',
        rate_amount_pkr: 30,
        min_billing_days: 1,
        tariff: {
          day_rate: null,
          month_counting: 'DAYS_30',
          opening: { type: 'BLOCK', days: 15, months_charged: 0.5 },
          remainder: { grace_days: 0, mode: 'DAILY', half_month_days: 15 },
        },
      },
      { name: 'Potato — by the month', goods: 'Potato', rate_type: 'MONTHLY_PER_BAG', rate_amount_pkr: 40, min_billing_days: 1 },
    ],
    serviceCharges: [
      // Rs 8 a crate and Rs 30 a bag: the 2015 Ministry of Commerce study's assumption (docs/29).
      { name: 'Labour per crate', unit_type: 'PER_BAG', unit_price_pkr: 8, apply_at_dispatch: false },
      { name: 'Labour per bag', unit_type: 'PER_BAG', unit_price_pkr: 30, apply_at_dispatch: false },
    ],
  },
  {
    id: 'sindh-tax-registered',
    name: 'Tax-registered store in Sindh',
    description:
      'A Karachi or Hyderabad store registered for sales tax: onions in bags and frozen goods in cartons, weights recorded, company clients billed with tax on processed goods.',
    points: [
      'Onions in bags; frozen vegetables in cartons; weight recorded on every arrival',
      'Rent by the month',
      'Sales tax (SRB) on processed goods; fresh produce exempt. Confirm the rate with your tax adviser',
      'Its own bill series, continued from the paper book',
      'English papers; rooms called chambers',
    ],
    settings: {
      hide_weights: false,
      transfer_rent_rule: 'SELLER_BILLED',
      peshgi_leave_rule: 'WARN',
      bill_farmer_lots_to_arhti: false,
      dispatch_solo_mode: false,
      language: 'en',
      words: { Room: 'Chamber' },
      field_rules: { 'arrival.accepted_weight_kg': 'REQUIRED' },
      numbering: { invoice: { code: 'SI', period: 'none', start: 1, width: 5 } },
    },
    // Sindh exempts the storage of fresh fruit and vegetables not further processed; the
    // standard rate is 15% (docs/29 section 8). Confirm with your tax adviser before billing.
    taxRules: [{ name: 'Sales tax on services', authority: 'SRB', rate_pct: 15, goods: ['Frozen vegetables'] }],
    goods: [
      {
        name: 'Onion',
        unit_label: 'Bags',
        unit_name: 'Bag',
        unit_name_urdu: 'بوری',
        space_factor: 1,
        revenue_account_code: SEEDED_COMMODITY_REVENUE_ACCOUNT['ONION']!,
        default_storage_days_alert: 120,
      },
      {
        name: 'Frozen vegetables',
        unit_label: 'Cartons',
        unit_name: 'Carton',
        unit_name_urdu: 'کارٹن',
        space_factor: 1,
        revenue_account_code: SYSTEM_ACCOUNTS.STORAGE_REVENUE_OTHER,
        default_storage_days_alert: 270,
      },
    ],
    rooms: [
      { name: 'Chamber A', max_capacity_bags: 12000 },
      { name: 'Chamber B', max_capacity_bags: 12000 },
      { name: 'Freezer', max_capacity_bags: 8000 },
    ],
    ratePlans: [
      { name: 'Onion — by the month', goods: 'Onion', rate_type: 'MONTHLY_PER_BAG', rate_amount_pkr: 60, min_billing_days: 30 },
      { name: 'Frozen — by the month', goods: 'Frozen vegetables', rate_type: 'MONTHLY_PER_BAG', rate_amount_pkr: 45, min_billing_days: 30 },
    ],
    serviceCharges: [{ name: 'Handling per ton', unit_type: 'PER_TON', unit_price_pkr: 250, apply_at_dispatch: false }],
  },
];

/**
 * The season of a template plan as dates: the one running on `today`, or the next one when
 * this year's has ended. Seasons inside one calendar year only.
 */
export function seasonDates(season: { start: string; end: string }, today: string): { start: string; end: string } {
  const year = Number(today.slice(0, 4));
  const end = `${year}-${season.end}`;
  const y = today > end ? year + 1 : year;
  return { start: `${y}-${season.start}`, end: `${y}-${season.end}` };
}
