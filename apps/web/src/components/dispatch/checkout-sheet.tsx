'use client';

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { MANAGER_ALLOW_TEXT, round2, type ManagerAllowCode, type ManagerAskCode } from '@coldchain/shared';
import { apiClient, ApiError } from '@/lib/api-client';
import { can } from '@/lib/permissions';
import { hasMinRole } from '@/lib/rbac';
import { qk } from '@/lib/query-keys';
import { formatMoney } from '@/lib/format';
import { openPdfTab } from '@/lib/open-pdf';
import { useAuthStore } from '@/stores/auth.store';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RackPicks, picksTotal, toPickedFrom, type RackPicksValue } from '@/components/outbound/rack-picks';
import { CallManager, askForRefusal } from './call-manager';
import { KhataLine, advanceFor, type Khata } from './khata-line';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

export interface CheckoutPreview {
  outbound_id: string;
  dispatch_note_number: string | null;
  lot_number: string;
  billing_party: { id: string; name: string };
  book_type: 'PACCI' | 'KATCHI';
  quantity_withdrawn_bags: number;
  outbound_weight_kg: number | null;
  period_start: string;
  period_end: string;
  storage_line: { description: string; quantity: number; unit_price_pkr: number; amount_pkr: number; days: number };
  service_lines: {
    service_charge_id: string;
    description: string;
    quantity: number;
    unit_price_pkr: number;
    amount_pkr: number;
    /** Priced per ton, but the withdrawal has no weight: refused until weighed or left off (docs/27). */
    needs_weight?: boolean;
  }[];
  sub_total_pkr: number;
  gst_rate: number;
  gst_amount_pkr: number;
  total_pkr: number;
  khata?: Khata;
  /** On a truck's line: what a manager allowed this withdrawal today (a charge left off is a line's), and who. */
  allows?: ManagerAllowCode[];
  allowed_by_name?: string | null;
  /** May the munshi finish this truck alone (the owner's solo switch)? Booleans and a reason only. */
  solo?: {
    allowed: boolean;
    reason?: string;
    credit_available: boolean;
    /** What a manager allowed today (docs/28 O8-O10), and who: words and a name, never a figure. */
    allows?: ManagerAllowCode[];
    allowed_by_name?: string | null;
  };
}

export interface CheckoutResult {
  outbound: { id: string; dispatch_note_number: string | null };
  invoice: { id: string; invoice_number: string | null; total_pkr: number };
  payment: { id: string; receipt_number: string | null } | null;
}

export const MODES = [
  { value: 'CASH', label: 'Cash' },
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'MOBILE_WALLET', label: 'Mobile wallet' },
  { value: 'CREDIT', label: 'On credit' },
] as const;
export type Mode = (typeof MODES)[number]['value'];

/**
 * Dispatch a booked withdrawal, finalize its bill and take the money — one button,
 * one transaction. The sheet is the review: storage as the server priced it, the
 * charges that go on every dispatch (removable, deliberately), GST and the total; the
 * button names the amount, and the server refuses it if the bill changed meanwhile.
 */
export function CheckoutSheet({
  open,
  onOpenChange,
  outboundId,
  lotId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  outboundId: string;
  /** The withdrawal's lot: lets the sheet offer "picked from which racks" (optional). */
  lotId?: string;
  /** `tab` is the dispatch note's tab, opened on the click for the caller to fill. */
  onDone: (result: CheckoutResult, tab?: Window | null) => void;
}) {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const holdsKeys = can(user, 'invoices.manage') && can(user, 'outbound.finalize');
  const canCollect = can(user, 'payments.record');

  const [mode, setMode] = useState<Mode>('CASH');
  const [reference, setReference] = useState('');
  const [chequeDate, setChequeDate] = useState('');
  const [useAdvance, setUseAdvance] = useState(false);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [picks, setPicks] = useState<RackPicksValue>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A refusal the preview did not foresee (it went stale): the call to a manager it offers.
  const [refusedAsk, setRefusedAsk] = useState<ManagerAskCode | null>(null);

  const {
    data: preview,
    isLoading,
    error: loadError,
  } = useQuery({
    queryKey: qk.outbound.preview(outboundId),
    queryFn: () => apiClient<CheckoutPreview>(`/v1/outbound-events/${outboundId}/checkout-preview`),
    enabled: open && !!outboundId,
    // A bill that changed under the sheet must be seen again, never reused.
    staleTime: 0,
  });

  useEffect(() => {
    if (open) {
      setMode(holdsKeys && !canCollect ? 'CREDIT' : 'CASH');
      setReference('');
      setChequeDate('');
      setUseAdvance(false);
      setSkipped(new Set());
      setPicks({});
      setError(null);
      setRefusedAsk(null);
    }
  }, [open, outboundId, canCollect, holdsKeys]);

  // The same arithmetic the server applies when it builds and re-prices the bill.
  const keptServices = preview?.service_lines.filter((l) => !skipped.has(l.service_charge_id)) ?? [];
  // A charge priced per ton cannot be billed without a weight (docs/27); the server refuses it too.
  const unweighed = keptServices.filter((l) => l.needs_weight);
  const subTotal = round2((preview?.storage_line.amount_pkr ?? 0) + keptServices.reduce((s, l) => s + l.amount_pkr, 0));
  const gst = round2(subTotal * ((preview?.gst_rate ?? 0) / 100));
  const total = round2(subTotal + gst);
  // The server takes exactly this much from the advance, or refuses the checkout.
  const fromAdvance = advanceFor(preview?.khata, useAdvance, total);
  const due = round2(total - fromAdvance);
  const paidByAdvance = fromAdvance > 0 && due === 0;

  // Without the manager keys the owner's solo switch is the only way in: cash in full, or credit a
  // standing approval covers, with every charge kept. The server enforces the same rules.
  const solo = !holdsKeys && !!preview?.solo?.allowed;
  const canFinish = holdsKeys || solo;
  // What a manager has allowed today opens exactly that up for the munshi (docs/28 O8-O11).
  const allows = solo ? (preview?.solo?.allows ?? []) : [];
  const creditOffered = holdsKeys || (solo && !!preview?.solo?.credit_available);
  const modeOffered = (m: Mode) =>
    holdsKeys
      ? m === 'CREDIT' || canCollect
      : solo
        ? m === 'CASH' || (m === 'CREDIT' && creditOffered) || (m !== 'CREDIT' && allows.includes('CHEQUE_OR_TRANSFER'))
        : false;
  const skipsOpen = holdsKeys || allows.includes('LEAVE_CHARGE_OFF');

  // Whatever the munshi can't give the buyer, they can call a manager for (docs/28 O6): not what is already allowed.
  const askOptions: ManagerAskCode[] =
    holdsKeys || !preview
      ? []
      : !solo
        ? ['CALLED']
        : [
            ...(allows.includes('CHEQUE_OR_TRANSFER') ? [] : (['CHEQUE_OR_TRANSFER'] as const)),
            ...(creditOffered ? [] : (['CREDIT'] as const)),
            ...(preview.service_lines.length > 0 && !allows.includes('LEAVE_CHARGE_OFF') ? (['LEAVE_CHARGE_OFF'] as const) : []),
          ];
  const afterAsk = () => {
    queryClient.invalidateQueries({ queryKey: qk.outbound.lists }); // the desk shows the call
    onOpenChange(false);
  };

  const needsReference = mode === 'BANK_TRANSFER' || mode === 'MOBILE_WALLET';
  const pickedFrom = toPickedFrom(picks);
  const overPicked = !!preview && picksTotal(picks) > preview.quantity_withdrawn_bags;
  const blocked =
    !canFinish ||
    unweighed.length > 0 ||
    overPicked ||
    (!paidByAdvance &&
      (!modeOffered(mode) || (mode === 'CHEQUE' && !chequeDate) || (needsReference && reference.trim().length === 0)));

  async function submit() {
    if (!preview) return;
    // The dispatch note's tab opens here, on the click: Chrome blocks one opened after the checkout
    // answers (docs/28 D8). It goes to onDone on success and is closed on every other path.
    const tab = openPdfTab();
    setSubmitting(true);
    setError(null);
    setRefusedAsk(null);
    try {
      const result = await apiClient<CheckoutResult>(`/v1/outbound-events/${outboundId}/dispatch-and-collect`, {
        method: 'POST',
        body: {
          expected_total_pkr: total,
          ...(skipped.size > 0 ? { skip_service_charge_ids: [...skipped] } : {}),
          ...(pickedFrom.length > 0 ? { picked_from: pickedFrom } : {}),
          payment: paidByAdvance
            ? { mode: 'CASH', advance_pkr: fromAdvance } // nothing left for the mode to pay
            : {
                mode,
                ...(reference.trim() ? { reference_number: reference.trim() } : {}),
                ...(mode === 'CHEQUE' ? { cheque_date: chequeDate } : {}),
                ...(fromAdvance > 0 ? { advance_pkr: fromAdvance } : {}),
              },
        },
      });
      toast.success(
        paidByAdvance
          ? 'Dispatched — paid from their advance'
          : mode === 'CREDIT'
            ? 'Dispatched — bill on credit'
            : `Dispatched and collected ${formatMoney(due)}`,
      );
      // Lists only: refetching this sheet's own preview now would 409 (the truck is dispatched).
      queryClient.invalidateQueries({ queryKey: qk.outbound.lists });
      onOpenChange(false);
      onDone(result, tab);
    } catch (e) {
      tab?.close(); // before the awaited re-preview below
      if (e instanceof ApiError && (e.code === 'DISPATCH_TOTAL_CHANGED' || e.code === 'ADVANCE_CHANGED')) {
        // The bill or the advance moved under us: show the new one and make them review it again.
        await queryClient.invalidateQueries({ queryKey: qk.outbound.preview(outboundId) });
      }
      setRefusedAsk(askForRefusal(e));
      setError(e instanceof Error ? e.message : 'Dispatch failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent size="md">
        <SheetHeader>
          <SheetTitle>
            Dispatch &amp; Collect{preview?.dispatch_note_number ? ` — ${preview.dispatch_note_number}` : ''}
          </SheetTitle>
          <SheetDescription>
            {preview ? `${preview.lot_number} · ${preview.billing_party.name}` : 'Review the bill, then collect.'}
          </SheetDescription>
        </SheetHeader>

        <SheetBody className="space-y-4">
          {isLoading && <p className="text-sm text-muted-foreground">Pricing the bill…</p>}
          {loadError && (
            <p className="text-sm text-destructive">
              {loadError instanceof Error ? loadError.message : 'Could not price this withdrawal'}
            </p>
          )}
          {!holdsKeys && !isLoading && !solo && (
            <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Dispatching and billing this truck needs a manager
              {preview?.solo?.reason ? ` — ${preview.solo.reason}` : ''}.
            </p>
          )}
          {solo && (
            <p className="rounded-md border border-sky-300 bg-sky-50 px-3 py-2 text-sm text-sky-800">
              You can finish this truck yourself: cash in full
              {creditOffered && !allows.includes('CREDIT') ? ', or on this party’s approved credit' : ''}. Anything else needs a
              manager.
              {allows.length > 0 &&
                ` ${preview?.solo?.allowed_by_name ?? 'A manager'} allowed ${allows.map((a) => MANAGER_ALLOW_TEXT[a]).join(', ')} today.`}
            </p>
          )}
          <CallManager outboundIds={[outboundId]} options={askOptions} onAsked={afterAsk} />

          {preview && unweighed.length > 0 && (
            <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              Record the weight of {preview.dispatch_note_number ?? preview.lot_number} first, on its desk row or its page:{' '}
              {unweighed.map((l) => l.description).join(', ')} is charged per ton
              {holdsKeys ? '. Or leave the charge off this bill.' : '.'}
            </p>
          )}

          {preview && (
            <>
              <div className="rounded-md border">
                <div className="flex items-baseline justify-between gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="font-medium">{preview.storage_line.description}</span>
                    <span className="block text-xs text-muted-foreground">
                      {preview.period_start} → {preview.period_end}
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums">{formatMoney(preview.storage_line.amount_pkr)}</span>
                </div>
                {preview.service_lines.map((l) => {
                  const off = skipped.has(l.service_charge_id);
                  return (
                    <div key={l.service_charge_id} className="flex items-center gap-2 border-t px-3 py-2 text-sm">
                      <Checkbox
                        id={`svc-${l.service_charge_id}`}
                        checked={!off}
                        disabled={!skipsOpen}
                        onCheckedChange={(c) =>
                          setSkipped((prev) => {
                            const next = new Set(prev);
                            if (c) next.delete(l.service_charge_id);
                            else next.add(l.service_charge_id);
                            return next;
                          })
                        }
                      />
                      <Label
                        htmlFor={`svc-${l.service_charge_id}`}
                        className={off ? 'flex-1 text-muted-foreground line-through' : 'flex-1'}
                      >
                        {l.description}
                        <span className="ml-1 text-xs text-muted-foreground">
                          {l.quantity} × {l.unit_price_pkr}
                        </span>
                      </Label>
                      <span className="tabular-nums">{off ? '—' : formatMoney(l.amount_pkr)}</span>
                    </div>
                  );
                })}
                {preview.gst_rate > 0 && (
                  <div className="flex justify-between border-t px-3 py-2 text-sm text-muted-foreground">
                    <span>GST {preview.gst_rate}%</span>
                    <span className="tabular-nums">{formatMoney(gst)}</span>
                  </div>
                )}
                <div className="flex justify-between border-t bg-muted/40 px-3 py-2 font-semibold">
                  <span>Total</span>
                  <span className="tabular-nums">{formatMoney(total)}</span>
                </div>
              </div>

              {lotId && canFinish && (
                <RackPicks
                  lotId={lotId}
                  withdrawnBags={preview.quantity_withdrawn_bags}
                  value={picks}
                  onChange={setPicks}
                />
              )}

              {preview.khata && (
                <KhataLine
                  id="checkout-advance"
                  khata={preview.khata}
                  total={total}
                  use={useAdvance}
                  onUse={setUseAdvance}
                  canUse={holdsKeys && canCollect && (preview.book_type !== 'KATCHI' || hasMinRole(user?.role, 'OWNER'))}
                />
              )}

              {!paidByAdvance && (
                <div className="space-y-1.5">
                  <Label>Payment</Label>
                  <div className="flex flex-wrap gap-1.5">
                    {MODES.map((m) => (
                      <Button
                        key={m.value}
                        type="button"
                        size="sm"
                        variant={mode === m.value ? 'default' : 'outline'}
                        disabled={!modeOffered(m.value)}
                        onClick={() => setMode(m.value)}
                      >
                        {m.label}
                      </Button>
                    ))}
                  </div>
                  {holdsKeys && !canCollect && (
                    <p className="text-xs text-muted-foreground">
                      Taking money needs the payments permission; this one can go on credit.
                    </p>
                  )}
                  {solo && !creditOffered && (
                    <p className="text-xs text-muted-foreground">
                      On credit is not offered for this party (no approval, or this bill would pass its limit).
                    </p>
                  )}
                </div>
              )}

              {!paidByAdvance && (needsReference || mode === 'CHEQUE') && (
                <div className="space-y-1.5">
                  <Label htmlFor="checkout-ref">{mode === 'CHEQUE' ? 'Cheque number' : 'Transfer reference'}</Label>
                  <Input id="checkout-ref" value={reference} onChange={(e) => setReference(e.target.value)} />
                </div>
              )}
              {!paidByAdvance && mode === 'CHEQUE' && (
                <div className="space-y-1.5">
                  <Label htmlFor="checkout-cheque-date">Cheque date</Label>
                  <Input
                    id="checkout-cheque-date"
                    type="date"
                    value={chequeDate}
                    onChange={(e) => setChequeDate(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">A cheque counts as credit at the gate until it clears.</p>
                </div>
              )}
              {preview.book_type === 'KATCHI' && (
                <p className="text-xs text-amber-700">Informal (KATCHI) book: only the owner can take payment for it.</p>
              )}
            </>
          )}

          {error && (
            <div
              role="alert"
              className="space-y-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              <p>{error}</p>
              {refusedAsk && <CallManager outboundIds={[outboundId]} options={[refusedAsk]} onAsked={afterAsk} />}
            </div>
          )}
        </SheetBody>

        <SheetFooter className="gap-2 sm:space-x-0">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!preview || blocked || submitting}>
            {submitting
              ? 'Working…'
              : paidByAdvance
                ? 'Dispatch, paid from advance'
                : mode === 'CREDIT'
                  ? `Dispatch on credit ${formatMoney(due)}`
                  : `Dispatch & Collect ${formatMoney(due)}`}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
