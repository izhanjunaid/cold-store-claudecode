'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ReceiptText } from 'lucide-react';
import { toast } from 'sonner';
import { localIsoDate, sumMoney } from '@coldchain/shared';
import { apiClient } from '@/lib/api-client';
import { formatMoney } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface RentBills {
  as_of_date: string;
  invoices: { invoice_id: string }[];
  /** Every rent bill of this lot or client still to be finalised, today's and any left from before. */
  drafts: { invoice_id: string; lot_number: string; total_pkr: number; period_end: string }[];
}

/**
 * Bill the rent owed up to today with the goods still in the room (docs/32 section 2.6):
 * for one lot, or for every lot of a client (the month-end khata bill). The drafts are
 * then shown to be finalised together, or left to be opened and checked one by one.
 */
export function BillRentButton({ lotId, partyId, onBilled }: { lotId?: string; partyId?: string; onBilled?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<RentBills['drafts']>([]);
  const [error, setError] = useState<string | null>(null);
  const total = sumMoney(drafts.map((d) => d.total_pkr));

  async function bill() {
    setBusy(true);
    setError(null);
    try {
      const r = await apiClient<RentBills>('/v1/billing/rent-bills', {
        method: 'POST',
        body: { as_of_date: localIsoDate(), ...(lotId ? { lot_id: lotId } : {}), ...(partyId ? { party_id: partyId } : {}) },
      });
      if (r.drafts.length === 0) toast.info('No rent is owed up to today that has not been billed already.');
      setDrafts(r.drafts);
      if (r.invoices.length > 0) onBilled?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Rent could not be billed');
    } finally {
      setBusy(false);
    }
  }

  async function finalizeAll() {
    setBusy(true);
    setError(null);
    try {
      await apiClient('/v1/billing/rent-bills/finalize', {
        method: 'POST',
        body: { invoice_ids: drafts.map((d) => d.invoice_id), expected_total_pkr: total },
      });
      toast.success(`${drafts.length} rent ${drafts.length === 1 ? 'bill' : 'bills'} finalised for ${formatMoney(total)}`);
      setDrafts([]);
      onBilled?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The bills could not be finalised');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant="outline" onClick={bill} disabled={busy}>
        <ReceiptText className="h-4 w-4" aria-hidden />
        {busy ? 'Billing…' : 'Bill rent to today'}
      </Button>
      <Dialog open={drafts.length > 0} onOpenChange={(open) => !open && !busy && setDrafts([])}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {drafts.length} rent {drafts.length === 1 ? 'bill' : 'bills'} to finalise
            </DialogTitle>
            <DialogDescription>Finalising adds them to the client’s khata. Open one to check or change it first.</DialogDescription>
          </DialogHeader>
          <ul className="max-h-72 divide-y overflow-y-auto rounded-md border text-sm">
            {drafts.map((d) => (
              <li key={d.invoice_id} className="flex items-baseline justify-between gap-3 px-3 py-2">
                <span>
                  <Link href={`/invoices/${d.invoice_id}`} className="font-mono text-xs text-primary hover:underline">
                    {d.lot_number}
                  </Link>
                  <span className="ml-2 text-xs text-muted-foreground">rent to {d.period_end}</span>
                </span>
                <span className="tabular-nums">{formatMoney(d.total_pkr)}</span>
              </li>
            ))}
          </ul>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDrafts([])} disabled={busy}>
              Keep as drafts
            </Button>
            <Button onClick={finalizeAll} disabled={busy}>
              {busy ? 'Working…' : `Finalise all ${formatMoney(total)}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
