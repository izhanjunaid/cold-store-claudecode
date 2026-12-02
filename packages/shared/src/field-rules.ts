import { z } from 'zod';

/**
 * Fields a store can hide or require (docs/32 section 2.10).
 *
 * A fixed list of the optional fields on the arrival and withdrawal forms. Each is
 * OPTIONAL unless the store says otherwise: HIDDEN takes it off the form, REQUIRED makes
 * the form and the server refuse an entry without it. Weight is one of them and stays
 * optional by default; whether weights show at all is the separate "We weigh produce"
 * switch, so weight can only be optional or required here.
 */
export const FIELD_RULE = z.enum(['HIDDEN', 'OPTIONAL', 'REQUIRED']);
export type FieldRule = z.infer<typeof FIELD_RULE>;

export const CONFIGURABLE_FIELDS = [
  { key: 'arrival.variety_id', form: 'arrival', field: 'variety_id', label: 'Variety', canHide: true },
  { key: 'arrival.marka', form: 'arrival', field: 'marka', label: 'Marka / brand mark', canHide: true },
  { key: 'arrival.vehicle_number', form: 'arrival', field: 'vehicle_number', label: 'Vehicle number', canHide: true },
  { key: 'arrival.quality_grade_inbound', form: 'arrival', field: 'quality_grade_inbound', label: 'Quality grade', canHide: true },
  { key: 'arrival.accepted_weight_kg', form: 'arrival', field: 'accepted_weight_kg', label: 'Accepted weight', canHide: false },
  { key: 'arrival.notes', form: 'arrival', field: 'notes', label: 'Notes', canHide: true },
  // The gate matches a truck to its load by this plate, so it can be required but not hidden.
  { key: 'withdrawal.vehicle_number', form: 'withdrawal', field: 'vehicle_number', label: 'Vehicle number', canHide: false },
  { key: 'withdrawal.receiving_party_id', form: 'withdrawal', field: 'receiving_party_id', label: 'Receiving party', canHide: true },
  { key: 'withdrawal.collected_by_name', form: 'withdrawal', field: 'collected_by_name', label: 'Collected by', canHide: true },
  // Personal data, and one more box on the busiest form: off until a store asks for it.
  { key: 'withdrawal.collected_by_cnic', form: 'withdrawal', field: 'collected_by_cnic', label: 'Collector CNIC', canHide: true, defaultRule: 'HIDDEN' },
  { key: 'withdrawal.notes', form: 'withdrawal', field: 'notes', label: 'Notes', canHide: true },
] as const;

export type ConfigurableFieldKey = (typeof CONFIGURABLE_FIELDS)[number]['key'];
export type FieldRules = Partial<Record<ConfigurableFieldKey, FieldRule>>;

export const FieldRulesSchema = z
  .record(z.string(), FIELD_RULE)
  .superRefine((rules, ctx) => {
    for (const [key, rule] of Object.entries(rules)) {
      const def = CONFIGURABLE_FIELDS.find((f) => f.key === key);
      if (!def) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Unknown field ${key}`, path: [key] });
      else if (rule === 'HIDDEN' && !def.canHide) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${def.label} cannot be hidden here`, path: [key] });
      }
    }
  });

/** What a field is when the store has said nothing: OPTIONAL, unless the list says otherwise. */
export function defaultFieldRule(key: string): FieldRule {
  const def = CONFIGURABLE_FIELDS.find((f) => f.key === key) as { defaultRule?: FieldRule } | undefined;
  return def?.defaultRule ?? 'OPTIONAL';
}

/** The rule for one field: the store's, or the field's default. */
export function fieldRule(rules: Record<string, FieldRule> | undefined, key: ConfigurableFieldKey): FieldRule {
  return rules?.[key] ?? defaultFieldRule(key);
}

/** The first required field of a form that the entry leaves empty, or null. */
export function missingRequiredField(
  rules: Record<string, FieldRule> | undefined,
  form: 'arrival' | 'withdrawal',
  values: Record<string, unknown>,
): { field: string; label: string } | null {
  for (const f of CONFIGURABLE_FIELDS) {
    if (f.form !== form || fieldRule(rules, f.key) !== 'REQUIRED') continue;
    const v = values[f.field];
    if (v === undefined || v === null || v === '' || v === 0) return { field: f.field, label: f.label };
  }
  return null;
}
