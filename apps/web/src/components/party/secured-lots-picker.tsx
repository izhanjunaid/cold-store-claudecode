'use client';

import { useEffect, useState } from 'react';
import { apiClient } from '@/lib/api-client';
import { formatCount } from '@/lib/format';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Units } from '@/lib/units';

interface LotRow {
  id: string;
  lot_number: string;
  commodity_name: string | null;
  current_balance_bags: number | null;
}

/**
 * The lots a peshgi is given against (docs/32 section 2.7): the client's lots still in
 * storage, ticked. With none ticked the peshgi is secured by all his goods.
 */
export function SecuredLotsPicker({ partyId, value, onChange }: { partyId: string; value: string[]; onChange: (lotIds: string[]) => void }) {
  const [lots, setLots] = useState<LotRow[]>([]);

  useEffect(() => {
    let live = true;
    setLots([]);
    if (!partyId) return;
    apiClient<LotRow[]>(`/v1/lots?party_id=${partyId}&status=ACTIVE&per_page=100`)
      .then((rows) => {
        if (live) setLots(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [partyId]);

  if (!partyId || lots.length === 0) return null;
  const toggle = (id: string, on: boolean) => onChange(on ? [...value, id] : value.filter((x) => x !== id));

  return (
    <div className="space-y-1.5">
      <Label>Given against these goods</Label>
      <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2">
        {lots.map((l) => (
          <label key={l.id} className="flex items-center gap-2.5 text-sm">
            <Checkbox checked={value.includes(l.id)} onCheckedChange={(c) => toggle(l.id, c === true)} />
            <span className="font-mono">{l.lot_number}</span>
            <span className="text-muted-foreground">
              {l.commodity_name ?? ''} · {formatCount(l.current_balance_bags)} <Units of={l.commodity_name} />
            </span>
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Tick the lots this peshgi is given against. With none ticked it is held against all of the client&apos;s goods.
      </p>
    </div>
  );
}
