import { round2 } from '@coldchain/shared';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { formatMoney } from '@/lib/format';

/** What the client already owes on the bill's book, and the advance that can pay it today. Absent for a caller who may not read a khata. */
export interface Khata {
  owed_pkr: number;
  /** The part of it that is unpaid peshgi. */
  peshgi_pkr: number;
  advance_pkr: number;
}

/** How much of a bill the advance pays when it is used: all of it, or as far as it goes. */
export const advanceFor = (khata: Khata | undefined, use: boolean, total: number) =>
  use ? round2(Math.min(khata?.advance_pkr ?? 0, total)) : 0;

/** The client's khata at the checkout: the old balance, and a tick to pay this bill from their advance. */
export function KhataLine({
  id,
  khata,
  total,
  use,
  onUse,
  canUse,
}: {
  id: string;
  khata: Khata;
  total: number;
  use: boolean;
  onUse: (use: boolean) => void;
  canUse: boolean;
}) {
  const used = advanceFor(khata, use, total);
  return (
    <div className="space-y-2 rounded-md border px-3 py-2 text-sm">
      <div className="flex justify-between gap-3">
        <span>
          {khata.owed_pkr < 0 ? 'In credit before today' : 'Already owed before today’s bill'}
          {khata.peshgi_pkr > 0 && <span className="block text-xs text-muted-foreground">{formatMoney(khata.peshgi_pkr)} of it is peshgi</span>}
        </span>
        <span className="tabular-nums">{formatMoney(Math.abs(khata.owed_pkr))}</span>
      </div>
      {khata.advance_pkr > 0 && (
        <div className="flex items-center gap-2">
          {canUse && <Checkbox id={id} checked={use} onCheckedChange={(c) => onUse(c === true)} />}
          <Label htmlFor={canUse ? id : undefined} className="flex-1">
            {canUse ? 'Pay from their advance' : 'Advance held for them'} ({formatMoney(khata.advance_pkr)} left)
          </Label>
          {used > 0 && <span className="tabular-nums">−{formatMoney(used)}</span>}
        </div>
      )}
      {used > 0 && (
        <div className="flex justify-between font-semibold">
          <span>Left to pay</span>
          <span className="tabular-nums">{formatMoney(round2(total - used))}</span>
        </div>
      )}
    </div>
  );
}
