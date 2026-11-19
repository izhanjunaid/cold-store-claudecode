'use client';

import { CONFIGURABLE_FIELDS, defaultFieldRule, type FieldRule } from '@coldchain/shared';

const FORM_NAME = { arrival: 'Arrival form', withdrawal: 'Withdrawal form' } as const;

/**
 * Which optional fields a store hides or requires (docs/32 section 2.10). Every field is
 * optional until the store says otherwise.
 */
export function FieldRulesEditor({ value, onChange }: { value: Record<string, FieldRule>; onChange: (v: Record<string, FieldRule>) => void }) {
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {(['arrival', 'withdrawal'] as const).map((form) => (
        <div key={form} className="space-y-2">
          <p className="text-sm font-medium">{FORM_NAME[form]}</p>
          {CONFIGURABLE_FIELDS.filter((f) => f.form === form).map((f) => (
            <label key={f.key} className="flex items-center justify-between gap-3 text-sm">
              {f.label}
              <select
                value={value[f.key] ?? defaultFieldRule(f.key)}
                onChange={(e) => {
                  const next = { ...value };
                  // The field's own default is not stored, so a later change of default reaches it.
                  if (e.target.value === defaultFieldRule(f.key)) delete next[f.key];
                  else next[f.key] = e.target.value as FieldRule;
                  onChange(next);
                }}
                className="h-8 rounded-md border border-input bg-transparent px-2 text-sm shadow-sm"
                aria-label={`${FORM_NAME[form]}: ${f.label}`}
              >
                <option value="OPTIONAL">Optional</option>
                <option value="REQUIRED">Must be filled</option>
                {f.canHide && <option value="HIDDEN">Hidden</option>}
              </select>
            </label>
          ))}
        </div>
      ))}
    </div>
  );
}
