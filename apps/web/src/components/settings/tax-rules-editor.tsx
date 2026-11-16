'use client';

import { Plus, Trash2 } from 'lucide-react';
import type { TaxRule } from '@coldchain/shared';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * The store's tax rules (docs/32 section 2.8). No rule means no tax on bills, which is
 * the normal case. A rule has a name, the authority it is paid to, a rate, and the goods
 * it applies to. To change a rate from a date, edit it here and set "Takes effect from"
 * at the foot of the page: bills dated before that day keep the old rate.
 */
export function TaxRulesEditor({
  rules,
  onChange,
  goods,
}: {
  rules: TaxRule[];
  onChange: (rules: TaxRule[]) => void;
  goods: { id: string; name: string }[];
}) {
  const set = (i: number, patch: Partial<TaxRule>) => onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="space-y-3">
      {rules.length === 0 && <p className="text-sm text-muted-foreground">No tax is charged on bills.</p>}
      {rules.map((r, i) => {
        const listed = r.goods !== 'ALL';
        const ids = r.goods === 'ALL' ? [] : r.goods;
        return (
          <div key={i} className="space-y-3 rounded-md border p-3" data-testid="tax-rule">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 sm:items-end">
              <div className="space-y-1 sm:col-span-2">
                <Label>Name on the bill</Label>
                <Input value={r.name} maxLength={60} onChange={(e) => set(i, { name: e.target.value })} placeholder="Sales tax on services" />
              </div>
              <div className="space-y-1">
                <Label>Paid to</Label>
                <Input value={r.authority ?? ''} maxLength={20} onChange={(e) => set(i, { authority: e.target.value })} placeholder="PRA, SRB, KPRA, BRA" />
              </div>
              <div className="space-y-1">
                <Label>Rate (%)</Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  value={Number.isFinite(r.rate_pct) ? r.rate_pct : ''}
                  onChange={(e) => set(i, { rate_pct: Number(e.target.value) })}
                  className="tabular-nums"
                  aria-label="Rate (%)"
                />
              </div>
            </div>
            <label className="flex items-center gap-2.5 text-sm">
              <Checkbox checked={listed} onCheckedChange={(c) => set(i, { goods: c === true ? [] : 'ALL' })} />
              Only some goods are taxed (the rest are exempt)
            </label>
            {listed && (
              <div className="flex flex-wrap gap-x-4 gap-y-1.5 pl-6">
                {goods.map((g) => (
                  <label key={g.id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={ids.includes(g.id)}
                      onCheckedChange={(c) => set(i, { goods: c === true ? [...ids, g.id] : ids.filter((x) => x !== g.id) })}
                    />
                    {g.name}
                  </label>
                ))}
              </div>
            )}
            <Button type="button" variant="ghost" size="sm" onClick={() => onChange(rules.filter((_, j) => j !== i))}>
              <Trash2 className="h-4 w-4" aria-hidden />
              Remove this tax
            </Button>
          </div>
        );
      })}
      <Button type="button" variant="outline" size="sm" onClick={() => onChange([...rules, { name: 'Sales tax on services', authority: '', rate_pct: 0, goods: 'ALL' }])}>
        <Plus className="h-4 w-4" aria-hidden />
        Add a tax
      </Button>
      <p className="text-xs text-muted-foreground">
        Tax on cold storage differs by province and has changed in recent years. Confirm the rate, and whether your goods are
        exempt, with your tax adviser. To start a new rate on a date, change it here and set &ldquo;Takes effect from&rdquo;
        below.
      </p>
    </div>
  );
}
