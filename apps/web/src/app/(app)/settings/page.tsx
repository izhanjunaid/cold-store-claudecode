'use client';

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiClient } from '@/lib/api-client';
import { qk } from '@/lib/query-keys';
import { localIsoDate, taxRulesOf, type FacilityResponseType, type FieldRule, type TaxRule } from '@coldchain/shared';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { PageHeader } from '@/components/layout/page-header';
import { SoftwareVersion } from '@/components/settings/software-version';
import { SettingChanges } from '@/components/settings/setting-changes';
import { TaxRulesEditor } from '@/components/settings/tax-rules-editor';
import { NumberingEditor, type Numbering } from '@/components/settings/numbering-editor';
import { FieldRulesEditor } from '@/components/settings/field-rules-editor';
import { StoreTemplates } from '@/components/settings/store-templates';

import { PageSkeleton } from '@/components/page-skeleton';
interface Commodity {
  id: string;
  name: string;
}

function Field({ label, hint, children, className }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <Label className="mb-1.5 block">{label}</Label>
      {children}
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export default function SettingsPage() {
  const [facility, setFacility] = useState<FacilityResponseType | null>(null);
  const [commodities, setCommodities] = useState<Commodity[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [phone, setPhone] = useState('');
  const [gstNumber, setGstNumber] = useState('');
  const [weightThreshold, setWeightThreshold] = useState('5');
  // Tax on bills as named rules (docs/32 2.8). None = no tax.
  const [taxRules, setTaxRules] = useState<TaxRule[]>([]);
  // The store's own document numbers (docs/32 2.9). Empty = the built-in numbering.
  const [numbering, setNumbering] = useState<Numbering>({});
  // Words on screen (docs/32 2.9): the store's default language and its own word for "Room".
  const [fieldRules, setFieldRules] = useState<Record<string, FieldRule>>({});
  const [language, setLanguageDefault] = useState<'en' | 'ur'>('en');
  const [roomWord, setRoomWord] = useState('');
  const [numberFormat, setNumberFormat] = useState<'en-PK' | 'en-IN'>('en-PK');
  const [alertThresholds, setAlertThresholds] = useState<Record<string, number>>({});
  const [chamberWarningPct, setChamberWarningPct] = useState('90');
  const [backdatingMaxDays, setBackdatingMaxDays] = useState('');
  const [surchargeEnabled, setSurchargeEnabled] = useState(false);
  const [surchargePctPerMonth, setSurchargePctPerMonth] = useState('2');
  const [surchargeGraceDays, setSurchargeGraceDays] = useState('30');
  // The business day from which the cash the dispatch desk takes is tracked and handed over; null = not tracked.
  const [cashTrackingFrom, setCashTrackingFrom] = useState<string | null>(null);
  const [dispatchSoloMode, setDispatchSoloMode] = useState(false);
  // Rent when goods change owner inside the store (docs/32 2.6).
  const [transferRentRule, setTransferRentRule] = useState<'SELLER_BILLED' | 'BUYER_TAKES_OVER'>('SELLER_BILLED');
  // Peshgi against stock, and arhti billing (docs/32 2.7).
  const [peshgiLeaveRule, setPeshgiLeaveRule] = useState<'ALLOW' | 'WARN' | 'MANAGER'>('WARN');
  const [peshgiLimit, setPeshgiLimit] = useState('');
  const [arhtiPays, setArhtiPays] = useState(false);
  // "We weigh produce": stored inverted, as hide_weights (docs/27).
  const [weighsProduce, setWeighsProduce] = useState(true);
  // "Book only trucks inside the gate" (docs/28 D2).
  const [bookOnlyTrucksInside, setBookOnlyTrucksInside] = useState(false);
  // The day the changed rules start: empty = today.
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [changeNote, setChangeNote] = useState('');
  const queryClient = useQueryClient();
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    Promise.all([
      apiClient<FacilityResponseType>('/v1/facilities/me'),
      apiClient<Commodity[]>('/v1/commodities'),
    ])
      .then(([f, c]) => {
        setFacility(f);
        setCommodities(c);
        setName(f.name);
        setAddress(f.address ?? '');
        setCity(f.city);
        setPhone(f.phone ?? '');
        setGstNumber(f.gst_number ?? '');
        setWeightThreshold(String(f.settings.weight_dispute_threshold_kg));
        // A store still on the old single rate shows it as its one rule.
        setTaxRules(taxRulesOf(f.settings));
        setNumbering(f.settings.numbering ?? {});
        setFieldRules(f.settings.field_rules ?? {});
        setLanguageDefault(f.settings.language ?? 'en');
        setRoomWord(f.settings.words?.['Room'] ?? '');
        setNumberFormat(f.settings.number_format);
        setAlertThresholds(f.settings.storage_alert_thresholds ?? {});
        setChamberWarningPct(String(f.settings.chamber_capacity_warning_pct ?? 90));
        setBackdatingMaxDays(f.settings.backdating_max_days == null ? '' : String(f.settings.backdating_max_days));
        setSurchargeEnabled(f.settings.late_payment_surcharge?.enabled ?? false);
        setSurchargePctPerMonth(String(f.settings.late_payment_surcharge?.pct_per_month ?? 2));
        setSurchargeGraceDays(String(f.settings.late_payment_surcharge?.grace_days ?? 30));
        setCashTrackingFrom(f.settings.cash_tracking_from ?? null);
        setDispatchSoloMode(f.settings.dispatch_solo_mode ?? false);
        setTransferRentRule(f.settings.transfer_rent_rule ?? 'SELLER_BILLED');
        setPeshgiLeaveRule(f.settings.peshgi_leave_rule ?? 'WARN');
        setPeshgiLimit(f.settings.peshgi_limit_per_unit_pkr == null ? '' : String(f.settings.peshgi_limit_per_unit_pkr));
        setArhtiPays(f.settings.bill_farmer_lots_to_arhti ?? false);
        setWeighsProduce(f.settings.hide_weights !== true);
        setBookOnlyTrucksInside(f.settings.book_only_trucks_inside ?? false);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Load failed'))
      .finally(() => setLoading(false));
    // Reloaded after a template is applied, so Save cannot write the old values back over it.
  }, [reloadKey]);

  async function save() {
    setSaving(true);
    try {
      const cleanedThresholds: Record<string, number> = {};
      for (const [k, v] of Object.entries(alertThresholds)) {
        if (typeof v === 'number' && v > 0) cleanedThresholds[k] = Math.floor(v);
      }
      const updated = await apiClient<FacilityResponseType>('/v1/facilities/me', {
        method: 'PATCH',
        body: {
          name,
          address: address.trim() || null,
          city,
          phone: phone.trim() || null,
          gst_number: gstNumber.trim() || null,
          ...(effectiveFrom && effectiveFrom > localIsoDate() ? { effective_from: effectiveFrom } : {}),
          ...(changeNote.trim() ? { note: changeNote.trim() } : {}),
          settings: {
            weight_dispute_threshold_kg: Number(weightThreshold) || 0,
            storage_alert_thresholds: cleanedThresholds,
            tax_rules: taxRules.filter((r) => r.name.trim() !== ''),
            field_rules: fieldRules,
            language,
            words: { ...(facility?.settings.words ?? {}), Room: roomWord.trim() },
            // A paper with no code yet is left on the built-in numbering.
            numbering: Object.fromEntries(Object.entries(numbering).filter(([, r]) => r && r.code)),
            // Kept in step for the previous version of the app, which reads only these two.
            gst_registered: taxRules.length > 0,
            number_format: numberFormat,
            chamber_capacity_warning_pct: Math.min(100, Math.max(1, Math.floor(Number(chamberWarningPct) || 90))),
            backdating_max_days: backdatingMaxDays.trim() === '' ? null : Math.max(0, Math.floor(Number(backdatingMaxDays) || 0)),
            gst_default_rate: Math.min(100, Math.max(0, taxRules[0]?.rate_pct ?? 0)),
            late_payment_surcharge: {
              enabled: surchargeEnabled,
              pct_per_month: Math.min(100, Math.max(0, Number(surchargePctPerMonth) || 0)),
              grace_days: Math.max(0, Math.floor(Number(surchargeGraceDays) || 0)),
            },
            cash_tracking_from: cashTrackingFrom,
            dispatch_solo_mode: dispatchSoloMode,
            transfer_rent_rule: transferRentRule,
            peshgi_leave_rule: peshgiLeaveRule,
            peshgi_limit_per_unit_pkr: Number(peshgiLimit) > 0 ? Number(peshgiLimit) : null,
            bill_farmer_lots_to_arhti: arhtiPays,
            hide_weights: !weighsProduce,
            book_only_trucks_inside: bookOnlyTrucksInside,
          },
        },
      });
      setFacility(updated);
      // The desk reads the switch from this cache (five minutes of staleness otherwise).
      queryClient.invalidateQueries({ queryKey: qk.facility.me });
      toast.success(
        effectiveFrom && effectiveFrom > localIsoDate() ? `Saved. Changed rules start on ${effectiveFrom}` : 'Settings saved',
      );
      setEffectiveFrom('');
      setChangeNote('');
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <PageSkeleton />;
  if (!facility) return <p className="text-destructive">{error ?? 'Failed to load facility'}</p>;

  return (
    <div className="max-w-3xl">
      <PageHeader
        title="System Settings"
        description="Facility profile and operational policy"
        actions={<Button onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save Settings'}</Button>}
      />

      <div className="space-y-5">
        <StoreTemplates onApplied={() => setReloadKey((k) => k + 1)} />

        <Card>
          <CardHeader><CardTitle className="text-sm">Facility Information</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="City"><Input value={city} onChange={(e) => setCity(e.target.value)} /></Field>
            <Field label="Address" className="md:col-span-2"><Input value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
            <Field label="Phone"><Input value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
            <Field label="GST Number"><Input value={gstNumber} onChange={(e) => setGstNumber(e.target.value)} className="font-mono" /></Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Operational Settings</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <label className="flex items-start gap-2.5 text-sm">
              <Checkbox checked={weighsProduce} onCheckedChange={(c) => setWeighsProduce(!!c)} className="mt-0.5" />
              <span>
                We weigh produce
                <span className="block text-xs text-muted-foreground">
                  Off: no weight boxes on the forms, the Dispatch Desk or the papers. On: they show, and stay optional.
                </span>
              </span>
            </label>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {weighsProduce && (
                <Field label="Weight Dispute Threshold (kg)" hint="Flag lots whose accepted vs declared weight differs by ≥ this many kg.">
                  <Input type="number" min={0} value={weightThreshold} onChange={(e) => setWeightThreshold(e.target.value)} className="tabular-nums" />
                </Field>
              )}
              <Field label="Room Capacity Warning (%)" hint="Warn when a room would exceed this occupancy after a new lot.">
                <Input type="number" min={1} max={100} value={chamberWarningPct} onChange={(e) => setChamberWarningPct(e.target.value)} className="tabular-nums" />
              </Field>
              <Field label="Max Backdating (days)" hint="How far back operators may date entries. Empty = unlimited; managers+ exempt.">
                <Input type="number" min={0} value={backdatingMaxDays} placeholder="Unlimited" onChange={(e) => setBackdatingMaxDays(e.target.value)} className="tabular-nums" />
              </Field>
            </div>

            <div>
              <Label className="mb-2 block">Tax on bills</Label>
              <TaxRulesEditor rules={taxRules} onChange={setTaxRules} goods={commodities} />
            </div>

            <div>
              <Label className="mb-2 block">Number Format</Label>
              <div className="flex gap-4 text-sm">
                <label className="flex items-center gap-2"><input type="radio" name="numberFormat" checked={numberFormat === 'en-PK'} onChange={() => setNumberFormat('en-PK')} /> International <span className="tabular-nums text-muted-foreground">1,234,567</span></label>
                <label className="flex items-center gap-2"><input type="radio" name="numberFormat" checked={numberFormat === 'en-IN'} onChange={() => setNumberFormat('en-IN')} /> Lakh / crore <span className="tabular-nums text-muted-foreground">12,34,567</span></label>
              </div>
            </div>

            <div>
              <Label className="mb-1 block">Storage Alert Thresholds (days)</Label>
              <p className="mb-2 text-xs text-muted-foreground">Per-commodity day count; Lot Aging flags lots older than this.</p>
              <div className="max-h-80 overflow-y-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Commodity</TableHead>
                    <TableHead className="text-right">Threshold (days)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {commodities.length === 0 ? (
                    <TableRow><TableCell colSpan={2} className="text-center text-muted-foreground">No commodities configured.</TableCell></TableRow>
                  ) : (
                    commodities.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell>{c.name}</TableCell>
                        <TableCell className="text-right">
                          <Input
                            type="number"
                            min={1}
                            value={alertThresholds[c.id] ?? ''}
                            placeholder="—"
                            onChange={(e) => {
                              const raw = e.target.value;
                              setAlertThresholds((prev) => {
                                const next = { ...prev };
                                if (raw === '') delete next[c.id];
                                else next[c.id] = Number(raw);
                                return next;
                              });
                            }}
                            className="ml-auto h-8 w-24 text-right tabular-nums"
                          />
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Late Payment Surcharge</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <p className="text-xs text-muted-foreground">
              When enabled, overdue invoices appear on the surcharge suggestions screen for one-click
              application. Nothing is charged automatically.
            </p>
            <label className="flex items-center gap-2.5 text-sm">
              <Checkbox checked={surchargeEnabled} onCheckedChange={(c) => setSurchargeEnabled(!!c)} />
              Enable surcharge suggestions
            </label>
            {surchargeEnabled && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label="Rate (% per month)">
                  <Input type="number" min={0} max={100} step={0.25} value={surchargePctPerMonth} onChange={(e) => setSurchargePctPerMonth(e.target.value)} className="tabular-nums" />
                </Field>
                <Field label="Grace Period (days)" hint="Days after invoice date before surcharge months count.">
                  <Input type="number" min={0} value={surchargeGraceDays} onChange={(e) => setSurchargeGraceDays(e.target.value)} className="tabular-nums" />
                </Field>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Dispatch Desk Cash</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Every cash receipt the desk records belongs to whoever took it. With tracking on, a manager counts
              that cash on the Dispatch Desk and records the handover; a difference is booked to Cash Short &amp; Over.
              The owner&apos;s own cash is not tracked.
            </p>
            <label className="flex items-center gap-2.5 text-sm">
              <Checkbox
                checked={cashTrackingFrom != null}
                onCheckedChange={(c) => setCashTrackingFrom(c ? (cashTrackingFrom ?? localIsoDate()) : null)}
              />
              Track the cash the desk takes and count it at handover
            </label>
            {cashTrackingFrom && (
              <p className="text-xs text-muted-foreground">
                Tracked from {cashTrackingFrom}. Earlier receipts are not part of any handover.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">How this store dispatches</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Normally a manager finishes every truck: dispatch, bill and take the money. With one-person dispatch
              on, the munshi can finish a clean truck alone — cash in full, or credit for a party a manager has
              already approved under its limit. Discounts, cheques, transfers, informal (KATCHI) bills and anything
              over a party&apos;s limit still go to a manager, and the munshi still cannot release their own truck at the gate.
            </p>
            <label className="flex items-center gap-2.5 text-sm">
              <Checkbox checked={dispatchSoloMode} onCheckedChange={(c) => setDispatchSoloMode(c === true)} />
              Let the munshi finish clean trucks without a manager
            </label>
            {dispatchSoloMode && cashTrackingFrom == null && (
              <p className="text-xs text-amber-700">
                Turn on cash tracking above as well: without it nobody counts the cash the munshi takes.
              </p>
            )}
            <p className="pt-2 text-xs text-muted-foreground">
              The gate checks a truck leaving against what is booked on its plate, so a mistyped plate at the desk can
              hide a load from the gate. Turn this on once your gate logs every truck when it arrives: the desk then
              books only trucks that are inside, picked from a list. A manager can still type a plate to book ahead.
            </p>
            <label className="flex items-center gap-2.5 text-sm">
              <Checkbox checked={bookOnlyTrucksInside} onCheckedChange={(c) => setBookOnlyTrucksInside(c === true)} />
              Book only trucks inside the gate
            </label>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Rent when goods change owner inside the store</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <label className="flex items-start gap-2.5">
              <input type="radio" name="transfer_rent_rule" className="mt-1" checked={transferRentRule === 'SELLER_BILLED'} onChange={() => setTransferRentRule('SELLER_BILLED')} />
              <span>
                <span className="font-medium">The seller is billed up to that day</span>
                <span className="block text-xs text-muted-foreground">A bill is made to the seller for the rent so far. The buyer&apos;s rent starts that day.</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5">
              <input type="radio" name="transfer_rent_rule" className="mt-1" checked={transferRentRule === 'BUYER_TAKES_OVER'} onChange={() => setTransferRentRule('BUYER_TAKES_OVER')} />
              <span>
                <span className="font-medium">The buyer takes over the rent</span>
                <span className="block text-xs text-muted-foreground">No bill at the sale. The buyer pays all the rent not yet billed when the goods leave.</span>
              </span>
            </label>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Form fields</CardTitle></CardHeader>
          <CardContent>
            <FieldRulesEditor value={fieldRules} onChange={setFieldRules} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Words on screen</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field label="Language of the munshi's screens" hint="Arrival and withdrawal forms. Each person can also switch it for himself from the menu under his name.">
              <select
                value={language}
                onChange={(e) => setLanguageDefault(e.target.value as 'en' | 'ur')}
                className="flex h-8 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-sm"
                aria-label="Language of the munshi's screens"
              >
                <option value="en">English</option>
                <option value="ur">اردو (Urdu)</option>
              </select>
            </Field>
            <Field label="Your word for a room" hint="Leave empty to keep “Room”. For example: Chamber, Hall.">
              <Input value={roomWord} maxLength={60} onChange={(e) => setRoomWord(e.target.value)} placeholder="Room" />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Document numbers</CardTitle></CardHeader>
          <CardContent>
            <NumberingEditor value={numbering} onChange={setNumbering} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Peshgi (advance) and arhtis</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field label="When goods that secure an unpaid peshgi are booked to leave" hint="The desk sees a warning on the lot. With “a manager must book it”, the munshi is refused.">
              <select
                value={peshgiLeaveRule}
                onChange={(e) => setPeshgiLeaveRule(e.target.value as 'ALLOW' | 'WARN' | 'MANAGER')}
                className="flex h-8 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-sm"
                aria-label="When goods that secure an unpaid peshgi are booked to leave"
              >
                <option value="ALLOW">Let them leave, say nothing</option>
                <option value="WARN">Warn the desk</option>
                <option value="MANAGER">A manager must book it</option>
              </select>
            </Field>
            <Field label="Most peshgi per unit of goods (PKR)" hint="Leave empty for no limit. Applies when a peshgi names the lots it is given against.">
              <Input type="number" min={0} value={peshgiLimit} onChange={(e) => setPeshgiLimit(e.target.value)} className="tabular-nums" />
            </Field>
            <label className="flex items-start gap-2.5 text-sm md:col-span-2">
              <Checkbox className="mt-0.5" checked={arhtiPays} onCheckedChange={(c) => setArhtiPays(c === true)} />
              <span>
                Arhtis pay for their farmers
                <span className="block text-xs text-muted-foreground">
                  A lot of a farmer who has an arhti is billed to that arhti, unless the arrival form names someone else.
                  The arhti&apos;s statement then shows the bills of all his farmers.
                </span>
              </span>
            </label>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">When do the changes start?</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field label="Takes effect from" hint="Leave empty to start today. Bills and papers dated before this day are not changed.">
              <Input type="date" min={localIsoDate()} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
            </Field>
            <Field label="Note (optional)" hint="Why the change was made. Kept in the history.">
              <Input value={changeNote} maxLength={500} onChange={(e) => setChangeNote(e.target.value)} />
            </Field>
          </CardContent>
        </Card>

        <Button onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save Settings'}</Button>

        <SettingChanges pending={facility.pending_settings ?? []} />

        <SoftwareVersion />
      </div>
    </div>
  );
}
