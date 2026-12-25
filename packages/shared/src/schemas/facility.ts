import { z } from 'zod';
import { TaxRule } from '../tax';
import { FieldRulesSchema } from '../field-rules';

export const LatePaymentSurchargeRule = z.object({
  enabled: z.boolean(),
  pct_per_month: z.number().min(0).max(100),
  grace_days: z.number().int().min(0),
});
export type LatePaymentSurchargeRuleType = z.infer<typeof LatePaymentSurchargeRule>;

// Outbound email (SMTP) configuration. The SMTP password is write-only:
// it is accepted via EmailSettingsUpdate.smtp_password, stored encrypted under
// an internal `smtp_password_enc` key, and surfaced only as `smtp_password_set`.
export const EmailSettings = z.object({
  enabled: z.boolean(),
  smtp_host: z.string().min(1).max(200),
  smtp_port: z.number().int().min(1).max(65535),
  smtp_secure: z.boolean(),
  smtp_user: z.string().max(200),
  from_name: z.string().max(100),
  admin_email: z.string().email().max(200).or(z.literal('')),
});
export type EmailSettingsType = z.infer<typeof EmailSettings>;

export const EmailSettingsUpdate = EmailSettings.extend({
  smtp_password: z.string().min(1).max(200).optional(),
});
export type EmailSettingsUpdateType = z.infer<typeof EmailSettingsUpdate>;

export const EmailSettingsResponse = EmailSettings.extend({
  smtp_password_set: z.boolean(),
});
export type EmailSettingsResponseType = z.infer<typeof EmailSettingsResponse>;

// The Help assistant (docs/33). The relay token is write-only, like the SMTP password: accepted as
// AssistantSettingsUpdate.relay_token, stored encrypted under an internal `relay_token_enc` key, and
// surfaced only as relay_token_set. Off by default: each store's owner switches it on.
export const AssistantSettings = z.object({ enabled: z.boolean() });
export type AssistantSettingsType = z.infer<typeof AssistantSettings>;
export const AssistantSettingsUpdate = AssistantSettings.extend({ relay_token: z.string().min(16).max(200).optional() });
export type AssistantSettingsUpdateType = z.infer<typeof AssistantSettingsUpdate>;
export const AssistantSettingsResponse = AssistantSettings.extend({ relay_token_set: z.boolean() });
export type AssistantSettingsResponseType = z.infer<typeof AssistantSettingsResponse>;

// Email notifications. The daily digest emails the facility admin a summary of
// overdue receivables, storage-capacity alerts and aging lots, once a day at
// digest_hour (facility-local, 0–23). Sending requires configured email.

export const NotificationSettings = z.object({
  daily_digest_enabled: z.boolean(),
  digest_hour: z.number().int().min(0).max(23),
});
export type NotificationSettingsType = z.infer<typeof NotificationSettings>;

/**
 * Storage revenue is recognised month by month as it is earned — the fixed policy
 * (docs/25 Q2, IFRS for SMEs s.23); there is no on/off switch. It applies from
 * start_date, prospectively: set it to an open fiscal-year boundary so periods
 * already reported are never restated. No start date = no accrual yet.
 */
export const RevenueAccrualRule = z.object({
  // The pattern had lost its backslashes (`^d{4}-d{2}-d{2}$`), so no real date ever
  // validated and a start date could never be saved (docs/25).
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD').nullable(),
});
export type RevenueAccrualRuleType = z.infer<typeof RevenueAccrualRule>;

/**
 * Statutory payroll figures that change by notification, not by code (docs/25 C-19).
 * They were literals in four places (server, two forms and the run screen), so a
 * revision of the EOBI contribution meant a release. A revision cannot restate a
 * finalised run: each payroll line stores the amounts it was finalised with.
 */
export const PayrollSettings = z.object({
  eobi_employee_monthly_pkr: z.number().min(0),
  eobi_employer_monthly_pkr: z.number().min(0),
  /** Days a daily-wage draft is pre-filled with; gross is always days worked x wage. */
  standard_working_days: z.number().int().min(1).max(31),
});
export type PayrollSettingsType = z.infer<typeof PayrollSettings>;

/**
 * A store's own numbering for one paper (docs/32 section 2.9): its code, when the count
 * starts again, and the number to begin at, so a store can carry on the series of its
 * paper books. A paper with no entry keeps the built-in numbering.
 */
export const PaperNumbering = z.object({
  /** Letters and digits only: it is the first part of every number. */
  code: z.string().regex(/^[A-Z0-9]{1,6}$/, 'Use 1 to 6 capital letters or digits'),
  /** When the count starts again at the first number. `none` = one unbroken series. */
  period: z.enum(['daily', 'monthly', 'yearly', 'none']),
  /** The first number of a series (or of each period). */
  start: z.number().int().min(1).max(99_999_999).default(1),
  /** Digits the number is padded to. */
  width: z.number().int().min(1).max(8).default(4),
});
export type PaperNumbering = z.infer<typeof PaperNumbering>;
export const NUMBERED_PAPERS = ['lot', 'dispatch_note', 'invoice', 'receipt'] as const;
export type NumberedPaper = (typeof NUMBERED_PAPERS)[number];

export const FacilitySettings = z.object({
  weight_dispute_threshold_kg: z.number().nonnegative(),
  storage_alert_thresholds: z.record(z.string().uuid(), z.number().int().positive()),
  gst_registered: z.boolean(),
  number_format: z.enum(['en-PK', 'en-IN']),
  chamber_capacity_warning_pct: z.number().int().min(1).max(100),
  backdating_max_days: z.number().int().min(0).nullable(),
  gst_default_rate: z.number().min(0).max(100),
  // Month (1–12) the fiscal year starts. Drives the balance-sheet virtual
  // closing (current-year P&L is bounded to this FY; earlier years roll into
  // retained earnings) and the web report period presets. Frozen once anything
  // is posted: changing it would silently re-split every past balance sheet
  // between retained earnings and the current-year result (docs/25 L-05).
  fiscal_year_start_month: z.number().int().min(1).max(12),
  late_payment_surcharge: LatePaymentSurchargeRule,
  revenue_accrual: RevenueAccrualRule,
  payroll: PayrollSettings,
  email: EmailSettings,
  notifications: NotificationSettings,
  assistant: AssistantSettings,
  // Cash handovers (fast-dispatch C1c): the business day from which the cash a collector takes is
  // tracked and handed over; null = not tracked. Flat on purpose: settings merge shallowly.
  cash_tracking_from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  // Solo dispatch (fast-dispatch C1b): when on, the munshi may finish a clean truck alone (cash in
  // full, or credit a standing approval covers). Off by default; the owner switches it on.
  dispatch_solo_mode: z.boolean(),
  // "We weigh produce", stored inverted (docs/27): true hides every weight box and weight line.
  // Weight is optional either way. A facility that never saved it shows weights; provision.ts
  // stores true for new client boxes.
  hide_weights: z.boolean(),
  // "Book only trucks inside the gate" (docs/28 D2): when on, anyone below manager books a withdrawal only
  // for a truck the gate has logged in, so a typed plate can no longer hide a load from the gate. Off by
  // default: the owner switches it on once the gate logs every truck on arrival. A manager may still book ahead.
  book_only_trucks_inside: z.boolean(),
  // Rent when goods change owner inside the store (docs/32 2.6). SELLER_BILLED: the seller gets a
  // bill for the rent up to that day and the buyer's rent starts then. BUYER_TAKES_OVER: no bill
  // is made; the buyer pays all the rent not yet billed when the goods leave.
  transfer_rent_rule: z.enum(['SELLER_BILLED', 'BUYER_TAKES_OVER']),
  // Peshgi against stock (docs/32 2.7). What happens when goods that secure an unpaid peshgi
  // are booked to leave: ALLOW (say nothing), WARN (the desk is told), MANAGER (only a manager
  // may book it).
  peshgi_leave_rule: z.enum(['ALLOW', 'WARN', 'MANAGER']),
  // The most that may be lent against one unit of goods; null = no limit.
  peshgi_limit_per_unit_pkr: z.number().positive().nullable(),
  // Arhti pays (docs/32 2.7): a lot of a farmer who has an arhti is billed to that arhti unless
  // the arrival form names someone else. The arhti's statement then carries all his farmers' bills.
  bill_farmer_lots_to_arhti: z.boolean(),
  // Tax on bills as named rules (docs/32 2.8, ../tax.ts). Empty = no tax. When empty, the older
  // gst_registered / gst_default_rate pair above is still honoured for a store that has not moved.
  tax_rules: z.array(TaxRule).max(10),
  // Own document numbers, per paper (docs/32 2.9). Empty = the built-in numbering for every paper.
  // Words on screen (docs/32 2.9): the store's default language, and its own word for a thing
  // ("Room" -> "Chamber"). Display only, so they carry no date.
  // Fields a store hides or requires on the arrival and withdrawal forms (docs/32 2.10, ../field-rules.ts).
  field_rules: FieldRulesSchema,
  language: z.enum(['en', 'ur']),
  words: z.record(z.string().min(1).max(60), z.string().max(60)),
  numbering: z.object({
    lot: PaperNumbering.optional(),
    dispatch_note: PaperNumbering.optional(),
    invoice: PaperNumbering.optional(),
    receipt: PaperNumbering.optional(),
  }),
});
export type FacilitySettingsType = z.infer<typeof FacilitySettings>;

export const DEFAULT_FACILITY_SETTINGS: FacilitySettingsType = {
  weight_dispute_threshold_kg: 5,
  storage_alert_thresholds: {},
  gst_registered: false,
  number_format: 'en-PK',
  chamber_capacity_warning_pct: 90,
  // 7 days: OPERATOR-level entries older than this need a MANAGER (see
  // roleAtLeast checks in lot/outbound create). Dev/test/E2E fixtures
  // explicitly opt back into null (unlimited) so historically-dated test
  // data keeps working — see apps/api/src/test/setup.ts, prisma/seed.ts.
  backdating_max_days: 7,
  // No rate until the owner types one: 18% was a default no province charges on this service (docs/31 TX-1).
  gst_default_rate: 0,
  fiscal_year_start_month: 7, // July — Pakistan's fiscal year (DEFAULT_FY_START_MONTH in fiscal.ts)
  late_payment_surcharge: { enabled: false, pct_per_month: 2, grace_days: 30 },
  revenue_accrual: { start_date: null },
  payroll: { eobi_employee_monthly_pkr: 375, eobi_employer_monthly_pkr: 1875, standard_working_days: 26 },
  email: {
    enabled: false,
    smtp_host: 'smtp.gmail.com',
    smtp_port: 587,
    smtp_secure: false,
    smtp_user: '',
    from_name: 'ColdChain',
    admin_email: '',
  },
  notifications: {
    daily_digest_enabled: false,
    digest_hour: 8,
  },
  cash_tracking_from: null,
  dispatch_solo_mode: false,
  hide_weights: false,
  book_only_trucks_inside: false,
  transfer_rent_rule: 'SELLER_BILLED',
  peshgi_leave_rule: 'WARN',
  peshgi_limit_per_unit_pkr: null,
  bill_farmer_lots_to_arhti: false,
  tax_rules: [],
  numbering: {},
  language: 'en',
  words: {},
  field_rules: {},
  assistant: { enabled: false },
};

/** One saved change of one business setting and the day it takes effect (docs/32 section 2.2). */
export const SettingVersion = z.object({
  id: z.string().uuid(),
  key: z.string(),
  value: z.unknown(),
  effective_from: z.string(),
  note: z.string().nullable(),
  saved_at: z.string(),
  saved_by_name: z.string().nullable(),
  in_force: z.boolean(),
  is_baseline: z.boolean().optional(),
});
export type SettingVersionType = z.infer<typeof SettingVersion>;

export const UpdateFacilityRequest = z.object({
  name: z.string().min(1).max(200).optional(),
  address: z.string().nullable().optional(),
  city: z.string().min(1).max(100).optional(),
  phone: z.string().max(20).nullable().optional(),
  gst_number: z.string().max(50).nullable().optional(),
  settings: FacilitySettings.partial()
    .extend({ email: EmailSettingsUpdate.optional(), assistant: AssistantSettingsUpdate.optional() })
    .optional(),
  /** The day the business settings in this save take effect (today when omitted; never a past day). */
  effective_from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  /** Why the change was made; kept with it in the history. */
  note: z.string().max(500).optional(),
});
export type UpdateFacilityRequestType = z.infer<typeof UpdateFacilityRequest>;

export const FacilityResponse = z.object({
  id: z.string().uuid(),
  name: z.string(),
  address: z.string().nullable(),
  city: z.string(),
  phone: z.string().nullable(),
  gst_number: z.string().nullable(),
  settings: FacilitySettings.extend({ email: EmailSettingsResponse, assistant: AssistantSettingsResponse }),
  /** Changes saved for a day still ahead. `settings` above is what is in force now. */
  pending_settings: z.array(SettingVersion).default([]),
});
export type FacilityResponseType = z.infer<typeof FacilityResponse>;

export const TestEmailRequest = z.object({
  to: z.string().email().optional(),
});
export type TestEmailRequestType = z.infer<typeof TestEmailRequest>;

export const TestEmailResponse = z.object({
  sent: z.boolean(),
  error: z.string().optional(),
});
export type TestEmailResponseType = z.infer<typeof TestEmailResponse>;
