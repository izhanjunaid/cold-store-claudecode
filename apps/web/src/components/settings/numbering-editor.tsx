'use client';

import { NUMBERED_PAPERS, type NumberedPaper, type PaperNumbering } from '@coldchain/shared';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';

export type Numbering = Partial<Record<NumberedPaper, PaperNumbering>>;

const PAPER_NAME: Record<NumberedPaper, string> = {
  lot: 'Lot (storage receipt)',
  dispatch_note: 'Dispatch note',
  invoice: 'Bill (invoice)',
  receipt: 'Payment receipt',
};
/** What each paper is numbered as when the store sets nothing. */
const BUILT_IN: Record<NumberedPaper, PaperNumbering> = {
  lot: { code: 'LOT', period: 'daily', start: 1, width: 4 },
  dispatch_note: { code: 'DN', period: 'daily', start: 1, width: 4 },
  invoice: { code: 'INV', period: 'monthly', start: 1, width: 4 },
  receipt: { code: 'RCP', period: 'monthly', start: 1, width: 4 },
};
const PERIOD_PART = { daily: 'YYMMDD', monthly: 'YYYYMM', yearly: 'YYYY', none: '' } as const;

/** How the first number will read: "RB-4501", "P-YYMMDD-001". */
export function numberPreview(r: PaperNumbering): string {
  const period = PERIOD_PART[r.period];
  return `${r.code || '?'}-${period ? `${period}-` : ''}${String(r.start || 1).padStart(r.width || 4, '0')}`;
}

/**
 * A store's own document numbers (docs/32 section 2.9). Each paper keeps the built-in
 * numbering until the store ticks it and gives its own code and starting number, so it
 * can carry on the series of its paper books.
 */
export function NumberingEditor({ value, onChange }: { value: Numbering; onChange: (v: Numbering) => void }) {
  const set = (paper: NumberedPaper, patch: Partial<PaperNumbering>) =>
    onChange({ ...value, [paper]: { ...(value[paper] ?? BUILT_IN[paper]), ...patch } });

  return (
    <div className="space-y-3">
      {NUMBERED_PAPERS.map((paper) => {
        const rule = value[paper];
        return (
          <div key={paper} className="rounded-md border p-3" data-testid={`numbering-${paper}`}>
            <label className="flex items-center gap-2.5 text-sm font-medium">
              <Checkbox
                checked={rule != null}
                onCheckedChange={(c) => {
                  const next = { ...value };
                  if (c === true) next[paper] = BUILT_IN[paper];
                  else delete next[paper];
                  onChange(next);
                }}
              />
              {PAPER_NAME[paper]}
              <span className="ml-auto font-mono text-xs font-normal text-muted-foreground">
                {numberPreview(rule ?? BUILT_IN[paper])}
              </span>
            </label>
            {rule && (
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <label className="space-y-1 text-xs text-muted-foreground">
                  Code
                  <Input
                    value={rule.code}
                    maxLength={6}
                    onChange={(e) => set(paper, { code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
                    className="font-mono"
                    aria-label={`${PAPER_NAME[paper]} code`}
                  />
                </label>
                <label className="space-y-1 text-xs text-muted-foreground">
                  Count starts again
                  <select
                    value={rule.period}
                    onChange={(e) => set(paper, { period: e.target.value as PaperNumbering['period'] })}
                    className="flex h-8 w-full rounded-md border border-input bg-transparent px-3 text-sm text-foreground shadow-sm"
                    aria-label={`${PAPER_NAME[paper]} count starts again`}
                  >
                    <option value="none">Never (one series)</option>
                    <option value="yearly">Every year</option>
                    <option value="monthly">Every month</option>
                    <option value="daily">Every day</option>
                  </select>
                </label>
                <label className="space-y-1 text-xs text-muted-foreground">
                  First number
                  <Input
                    type="number"
                    min={1}
                    value={rule.start}
                    onChange={(e) => set(paper, { start: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                    className="tabular-nums"
                    aria-label={`${PAPER_NAME[paper]} first number`}
                  />
                </label>
                <label className="space-y-1 text-xs text-muted-foreground">
                  Digits
                  <Input
                    type="number"
                    min={1}
                    max={8}
                    value={rule.width}
                    onChange={(e) => set(paper, { width: Math.min(8, Math.max(1, Math.floor(Number(e.target.value) || 4))) })}
                    className="tabular-nums"
                    aria-label={`${PAPER_NAME[paper]} digits`}
                  />
                </label>
              </div>
            )}
          </div>
        );
      })}
      <p className="text-xs text-muted-foreground">
        Untick a paper to use the built-in numbering. To carry on from your paper book, give the next number in
        &ldquo;First number&rdquo;. A number already used is never given again.
      </p>
    </div>
  );
}
