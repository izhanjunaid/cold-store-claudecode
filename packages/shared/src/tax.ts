import { z } from 'zod';

/**
 * Tax on bills as named rules (docs/32 section 2.8).
 *
 * Sales tax on cold storage is provincial, differs by province, has changed in each of
 * the last two years, and in some provinces exempts the storage of fresh produce. So a
 * store has zero or more rules, each with a name, the authority it is paid to, a rate
 * and the goods it applies to. No rules means no tax, which is the normal case.
 *
 * The rules are one business setting, so they are dated like every other: "8% from
 * 1 July" is the list saved with that day as its start (Stage 1), and a bill reads the
 * list in force on its own date.
 */
export const TaxRule = z.object({
  /** What the bill prints: "Sales tax on services". */
  name: z.string().min(1).max(60),
  /** Who it is paid to: PRA, SRB, KPRA, BRA, FBR. Printed with the name when given. */
  authority: z.string().max(20).optional().default(''),
  rate_pct: z.number().min(0).max(100),
  /** The goods taxed: every kind, or only those listed (a province that exempts fresh produce lists the rest). */
  goods: z.union([z.literal('ALL'), z.array(z.string().uuid()).max(200)]).default('ALL'),
});
export type TaxRule = z.infer<typeof TaxRule>;

export interface TaxSettings {
  tax_rules?: TaxRule[];
  /** The single switch and rate that came before rules; read only when no rule is saved. */
  gst_registered?: boolean;
  gst_default_rate?: number;
}

/** The rules in force: the saved list, or the old single rate of a store that has not moved to rules. */
export function taxRulesOf(settings: TaxSettings): TaxRule[] {
  if (settings.tax_rules && settings.tax_rules.length > 0) return settings.tax_rules;
  if (settings.gst_registered && (settings.gst_default_rate ?? 0) > 0) {
    return [{ name: 'GST', authority: '', rate_pct: settings.gst_default_rate!, goods: 'ALL' }];
  }
  return [];
}

/** The tax on a bill for one kind of goods: the rate (rules that apply, added up) and what to print. */
export function taxOnGoods(settings: TaxSettings, commodityId: string | null | undefined): { ratePct: number; label: string | null } {
  const rules = taxRulesOf(settings).filter((r) => r.goods === 'ALL' || (commodityId != null && r.goods.includes(commodityId)));
  if (rules.length === 0) return { ratePct: 0, label: null };
  const ratePct = Math.round(rules.reduce((s, r) => s + r.rate_pct, 0) * 100) / 100;
  const label = rules.map((r) => (r.authority ? `${r.authority} ${r.name}` : r.name)).join(' + ');
  return { ratePct, label: label.slice(0, 100) };
}
