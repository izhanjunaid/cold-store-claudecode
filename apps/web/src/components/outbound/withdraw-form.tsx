'use client';

import { useState, useEffect, useCallback } from 'react';
import { fromIsoDate, localIsoDate, normalizePlate } from '@coldchain/shared';
import { apiClient } from '@/lib/api-client';
import { hasMinRole } from '@/lib/rbac';
import { useAuthStore } from '@/stores/auth.store';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { PartyPicker } from '@/components/party/party-picker';
import { FormActions, EntrySheet, EntryGroup } from '@/components/form';
import { MASKS, MASK_PLACEHOLDER } from '@/components/form/masks';
import { useLotPlacements } from '@/components/lot-location';
import { useFacility } from '@/hooks/use-reference-data';
import { TrucksInsideChips, useTrucksInside } from '@/components/gate/trucks-inside-chips';
import { StatusBadge } from '@/components/ui/status-badge';
import { PageSkeleton } from '@/components/page-skeleton';
import { Units } from '@/lib/units';
import { T } from '@/lib/words';
import { useFieldRules } from '@/lib/field-rules';

interface Lot {
  id: string;
  lot_number: string;
  status: string;
  owner_party_id: string;
  owner_party_name: string | null;
  billing_party_id: string;
  billing_party_name: string | null;
  commodity_name: string | null;
  current_balance_bags: number;
  /** The balance less the bags on withdrawals that have not left: what can still be booked. */
  available_bags?: number | null;
  /** These goods secure an unpaid peshgi (docs/32 2.7). */
  secured_peshgi_unpaid?: boolean;
  peshgi_leave_rule?: 'ALLOW' | 'WARN' | 'MANAGER';
}
interface BillingPartyCredit {
  credit_limit_pkr: number | null;
  over_credit_limit?: boolean;
}

export interface WithdrawFormProps {
  lotId: string;
  /** `sheet`: the form owns the only scroll region so the submit row stays pinned (as PaymentForm does). */
  variant?: 'page' | 'sheet';
  onCreated: (outboundId: string) => void;
  onCancel: () => void;
  /**
   * Plates of trucks inside the store; one tap fills the vehicle field with a plate the gate will match exactly.
   * The desk hands in its own list; without one the form reads the trucks inside itself.
   */
  plateSuggestions?: string[];
  /** Booking onto a truck already chosen (the desk's "Add a lot"): its plate, filled in and fixed. */
  fixedPlate?: string;
}

/**
 * Book a withdrawal against one lot. One form, two homes: the full page at
 * `/lots/[id]/withdraw` (kept as the deep link) and the drawer opened from lot
 * rows (`WithdrawSheet`) — the same split as `/payments/new` and `PaymentForm`.
 */
export function WithdrawForm({ lotId, variant = 'page', onCreated, onCancel, plateSuggestions, fixedPlate }: WithdrawFormProps) {
  const user = useAuthStore((s) => s.user);
  // Fields this store hides or requires (docs/32 2.10).
  const rule = useFieldRules();

  const [lot, setLot] = useState<Lot | null>(null);
  const { data: location } = useLotPlacements(lotId);
  const { data: facility } = useFacility();
  const [billingCredit, setBillingCredit] = useState<BillingPartyCredit | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    quantity_withdrawn_bags: '',
    // The viewer's calendar day: the UTC date read as yesterday before 05:00 in Lahore.
    outbound_date: localIsoDate(),
    receiving_party_id: '',
    third_party_release: false,
    vehicle_number: fixedPlate ? MASKS.vehicle(fixedPlate) : '',
    notes: '',
    // Who takes the goods away (docs/31 W-1).
    collected_by_name: '',
    collected_by_cnic: '',
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const loadedLot = await apiClient<Lot>(`/v1/lots/${lotId}`);
      setLot(loadedLot);
      if (loadedLot.billing_party_id) {
        setBillingCredit(await apiClient<BillingPartyCredit>(`/v1/parties/${loadedLot.billing_party_id}`));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, [lotId]);

  useEffect(() => {
    load();
  }, [load]);

  // Server enforcement (outbound.service.ts) only rejects this on submit for
  // OPERATOR-level users; surface it here too so it isn't a surprise error.
  // Both sides are calendar dates (UTC midnights), so the difference is whole days.
  const backdatingMaxDays = facility?.settings?.backdating_max_days ?? null;
  const today = localIsoDate();
  const daysBack = form.outbound_date
    ? Math.round((fromIsoDate(today).getTime() - fromIsoDate(form.outbound_date).getTime()) / 86_400_000)
    : 0;
  const isBackdated = backdatingMaxDays !== null && daysBack > backdatingMaxDays;
  // The server refuses a future date below MANAGER (DATE_IN_FUTURE).
  const isFutureDated = !!form.outbound_date && form.outbound_date > today;

  // Goods going to anyone but the current owner is a third-party release: the
  // server wants it flagged, and only a manager may flag it (a fixed seniority
  // rule outside the permission matrix).
  const isManager = hasMinRole(user?.role, 'MANAGER');
  const isThirdParty = !!lot && !!form.receiving_party_id && form.receiving_party_id !== lot.owner_party_id;
  const blockedThirdParty = isThirdParty && !isManager;

  // The trucks the gate has logged in (docs/28 D2): the plate is checked against them. With the owner's
  // "Book only trucks inside the gate" switch on, anyone below manager must pick one (the server refuses
  // anything else); with it off, a plate that matches none only draws a warning. A truck already chosen
  // (`fixedPlate`) is inside by definition.
  const inside = useTrucksInside(plateSuggestions === undefined);
  const plates = plateSuggestions ?? inside.plates;
  const platesKnown = plateSuggestions !== undefined || inside.loaded;
  const typedPlate = normalizePlate(form.vehicle_number);
  const notInside = !fixedPlate && platesKnown && typedPlate.length >= 2 && !plates.some((p) => normalizePlate(p) === typedPlate);
  const strictPlate = facility?.settings?.book_only_trucks_inside === true && !isManager;

  // Bags already on withdrawals that have not left cannot be booked twice (the server refuses them).
  const balance = lot?.current_balance_bags ?? 0;
  const free = lot?.available_bags ?? balance;
  const booked = balance - free;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!lot) return;
    const qty = Number(form.quantity_withdrawn_bags);
    if (!Number.isInteger(qty) || qty <= 0) return setError('Enter the quantity to withdraw');
    if (qty > free)
      return setError(
        `Only ${free.toLocaleString()} can be booked${booked > 0 ? `; ${booked.toLocaleString()} are on other withdrawals` : ''}.`,
      );
    // The gate matches the outgoing truck by its plate, so it is not optional here.
    const plate = form.vehicle_number.trim();
    if (normalizePlate(plate).length < 2) return setError("Enter the truck's number plate");
    if (blockedThirdParty) return setError('Releasing to someone other than the owner needs a manager.');
    if (isThirdParty && !form.third_party_release)
      return setError('Tick “Third-party release” to confirm, or pick the owner as receiver.');
    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        lot_id: lotId,
        // FULL is the server's word for "this empties the lot".
        withdrawal_type: qty === balance ? 'FULL' : 'PARTIAL',
        quantity_withdrawn_bags: qty,
        outbound_date: form.outbound_date,
      };
      if (form.receiving_party_id) body['receiving_party_id'] = form.receiving_party_id;
      if (isThirdParty && form.third_party_release) body['third_party_release'] = true;
      body['vehicle_number'] = plate;
      if (form.notes) body['notes'] = form.notes;
      if (form.collected_by_name.trim()) body['collected_by_name'] = form.collected_by_name.trim();
      if (form.collected_by_cnic.trim()) body['collected_by_cnic'] = form.collected_by_cnic.trim();
      const res = await apiClient<{ id: string }>('/v1/outbound-events', { method: 'POST', body });
      onCreated(res.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Withdrawal failed');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <PageSkeleton />;
  if (!lot) return <p className="text-destructive">{error ?? 'Lot not found.'}</p>;
  if (lot.status !== 'ACTIVE')
    return (
      <div>
        <p className="mb-4 text-destructive">Lot is {lot.status}; withdrawals require ACTIVE status.</p>
        <Button variant="outline" onClick={onCancel}>
          {variant === 'sheet' ? 'Close' : 'Back to Lot'}
        </Button>
      </div>
    );

  const fields = (
    <>
      {billingCredit?.over_credit_limit && (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          {lot.billing_party_name ?? 'Billing party'} is over credit limit. This does not block withdrawal.
        </div>
      )}

      {lot.secured_peshgi_unpaid && (
        <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          These goods secure an unpaid peshgi (advance).{' '}
          {lot.peshgi_leave_rule === 'MANAGER'
            ? 'Only a manager can book them out.'
            : 'Check with the office before they leave.'}
        </div>
      )}

      <Card className="bg-muted/30">
        <CardContent className="grid grid-cols-2 gap-3 pt-6 text-sm md:grid-cols-4">
          <div>
            <div className="text-xs uppercase tracking-wide text-muted-foreground"><T>Lot</T></div>
            <div className="font-mono font-medium">{lot.lot_number}</div>
          </div>
          <div>
            <div className="text-xs uppercase tracking-wide text-muted-foreground"><T>Owner</T></div>
            <div className="font-medium">{lot.owner_party_name ?? '—'}</div>
          </div>
          <div>
            <div className="text-xs uppercase tracking-wide text-muted-foreground"><T>Commodity</T></div>
            <div>{lot.commodity_name ?? '—'}</div>
          </div>
          <div>
            <div className="text-xs uppercase tracking-wide text-muted-foreground"><T>Current Balance</T></div>
            <div className="font-medium text-primary-700">{lot.current_balance_bags.toLocaleString()} <Units of={lot.commodity_name} /></div>
          </div>
          {location && (
            <div className="col-span-full border-t pt-3">
              <div className="mb-1 text-xs uppercase tracking-wide text-muted-foreground"><T>Pick from</T></div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-medium">{location.chamber_name ?? 'Room'}</span>
                {location.placements.map((p) => (
                  <StatusBadge
                    key={p.rack_id}
                    status={`${p.rack_name} × ${p.bags.toLocaleString()}`}
                    tone="neutral"
                    raw
                    className="tabular-nums"
                  />
                ))}
                {location.unplaced_bags > 0 && (
                  <StatusBadge
                    status={`Unplaced × ${location.unplaced_bags.toLocaleString()}`}
                    tone="warning"
                    raw
                    className="tabular-nums"
                  />
                )}
                {location.placements.length === 0 && location.unplaced_bags === 0 && (
                  <span className="text-sm text-muted-foreground">No placement recorded.</span>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {error && (
        <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      )}

      <EntrySheet autoFocus={false}>
        <EntryGroup title="Withdrawal" columns={variant === 'sheet' ? 2 : 4}>
          <div className="col-span-full space-y-1.5">
            <Label htmlFor="quantity_withdrawn_bags">
              <T>Quantity</T> <span className="text-destructive">*</span>
            </Label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id="quantity_withdrawn_bags"
                type="number"
                min={1}
                max={free}
                autoFocus
                value={form.quantity_withdrawn_bags}
                onChange={(e) => setForm({ ...form, quantity_withdrawn_bags: e.target.value })}
                className="w-32 tabular-nums"
                required
              />
              <Button
                type="button"
                variant="outline"
                disabled={free === 0}
                onClick={() => setForm({ ...form, quantity_withdrawn_bags: String(free) })}
              >
                <T>All</T> ({free.toLocaleString()} <Units of={lot.commodity_name} />)
              </Button>
            </div>
            {booked > 0 && (
              <p className="text-xs text-amber-600">
                {booked.toLocaleString()} <Units of={lot.commodity_name} /> already booked on other withdrawals.
              </p>
            )}
            {balance > 0 && Number(form.quantity_withdrawn_bags) === balance && (
              <p className="text-xs text-muted-foreground">Everything left goes out; the lot closes once it is dispatched.</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="outbound_date"><T>Outbound date</T> <span className="text-destructive">*</span></Label>
            <Input
              id="outbound_date"
              type="date"
              value={form.outbound_date}
              onChange={(e) => setForm({ ...form, outbound_date: e.target.value })}
              className="tabular-nums"
              required
            />
            {isBackdated && (
              <p className="text-xs text-amber-600">
                Backdated {daysBack} days — manager approval required.
              </p>
            )}
            {isFutureDated && (
              <p className="text-xs text-amber-600">Future date — only a manager can save this.</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="vehicle_number">
              Vehicle number <span className="text-destructive">*</span>
            </Label>
            <Input
              id="vehicle_number"
              name="vehicle_number"
              type="text"
              required
              maxLength={30}
              autoComplete="off"
              value={form.vehicle_number}
              readOnly={!!fixedPlate}
              onChange={(e) => setForm({ ...form, vehicle_number: MASKS.vehicle(e.target.value) })}
              placeholder={MASK_PLACEHOLDER.vehicle}
            />
            {!fixedPlate && (
              <TrucksInsideChips
                plates={plates}
                value={form.vehicle_number}
                onPick={(plate) => setForm({ ...form, vehicle_number: MASKS.vehicle(plate) })}
              />
            )}
            {notInside && (
              <p role={strictPlate ? 'alert' : undefined} className={strictPlate ? 'text-xs text-destructive' : 'text-xs text-amber-600'}>
                {strictPlate
                  ? "No truck with this plate is inside the gate. Pick a truck that's inside, or ask a manager."
                  : 'No truck with this plate is inside. Check the plate.'}
              </p>
            )}
            <p className="text-xs text-muted-foreground">The gate checks the truck by this plate.</p>
          </div>
          {rule('withdrawal.receiving_party_id') !== 'HIDDEN' && (
            <div className="space-y-1.5">
              <Label>
                <T>Receiving party</T>
                {rule('withdrawal.receiving_party_id') === 'REQUIRED' && <span className="text-destructive"> *</span>}
              </Label>
              <PartyPicker
                clearable
                value={form.receiving_party_id}
                // A new receiver needs the third-party box ticked afresh.
                onChange={(v) => setForm({ ...form, receiving_party_id: v, third_party_release: false })}
                placeholder={rule('withdrawal.receiving_party_id') === 'REQUIRED' ? 'Select party' : '— Optional —'}
                testId="combobox-receiving_party_id"
              />
            </div>
          )}
          {rule('withdrawal.collected_by_name') !== 'HIDDEN' && (
            <div className="space-y-1.5">
              <Label htmlFor="collected_by_name">
                Collected by
                {rule('withdrawal.collected_by_name') === 'REQUIRED' && <span className="text-destructive"> *</span>}
              </Label>
              <Input
                id="collected_by_name"
                value={form.collected_by_name}
                maxLength={100}
                onChange={(e) => setForm({ ...form, collected_by_name: e.target.value })}
                placeholder={rule('withdrawal.collected_by_name') === 'REQUIRED' ? 'Name of the person taking the goods' : 'Optional: who takes the goods'}
              />
            </div>
          )}
          {rule('withdrawal.collected_by_cnic') !== 'HIDDEN' && (
            <div className="space-y-1.5">
              <Label htmlFor="collected_by_cnic">
                Collector CNIC
                {rule('withdrawal.collected_by_cnic') === 'REQUIRED' && <span className="text-destructive"> *</span>}
              </Label>
              <Input
                id="collected_by_cnic"
                value={form.collected_by_cnic}
                maxLength={15}
                inputMode="numeric"
                onChange={(e) => setForm({ ...form, collected_by_cnic: e.target.value })}
                placeholder="12345-1234567-1"
              />
            </div>
          )}
          {rule('withdrawal.notes') !== 'HIDDEN' && (
            <div className="space-y-1.5">
              <Label>
                <T>Notes</T>
                {rule('withdrawal.notes') === 'REQUIRED' && <span className="text-destructive"> *</span>}
              </Label>
              <Textarea
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                rows={1}
                placeholder={rule('withdrawal.notes') === 'REQUIRED' ? '' : 'Optional'}
              />
            </div>
          )}

          {isThirdParty && (
            <div className="col-span-full">
              {isManager ? (
                <label className="flex items-center gap-2.5 text-sm">
                  <Checkbox
                    checked={form.third_party_release}
                    onCheckedChange={(c) => setForm({ ...form, third_party_release: !!c })}
                  />
                  Third-party release — goods go to someone other than the owner
                </label>
              ) : (
                <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                  Releasing to someone other than the owner needs a manager.
                </div>
              )}
            </div>
          )}
        </EntryGroup>
      </EntrySheet>
    </>
  );

  const actions = (
    <FormActions>
      <Button type="submit" disabled={submitting || blockedThirdParty || (strictPlate && notInside)}>
        {submitting ? 'Creating…' : 'Create Withdrawal'}
      </Button>
      <Button type="button" variant="outline" onClick={onCancel}>
        Cancel
      </Button>
    </FormActions>
  );

  if (variant === 'sheet') {
    return (
      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col gap-4">
        <div className="-mx-4 min-h-0 flex-1 space-y-4 overflow-y-auto px-4">{fields}</div>
        <div className="shrink-0">{actions}</div>
      </form>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {fields}
      {actions}
    </form>
  );
}
