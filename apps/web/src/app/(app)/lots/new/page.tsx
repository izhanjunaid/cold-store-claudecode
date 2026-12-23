'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { localIsoDate } from '@coldchain/shared';
import { useRouter } from 'next/navigation';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Form, FormActions, EntrySheet, EntryGroup, EntryChip } from '@/components/form';
import { ComboboxField } from '@/components/form/combobox-field';
import { PartyField } from '@/components/party/party-picker';
import { SelectField } from '@/components/form/select-field';
import { NumberField } from '@/components/form/number-field';
import { TextField } from '@/components/form/text-field';
import { MaskedField } from '@/components/form/masked-field';
import { MASKS } from '@/components/form/masks';
import { TrucksInsideChips, useTrucksInside } from '@/components/gate/trucks-inside-chips';
import { DateField } from '@/components/form/date-field';
import { CheckboxField } from '@/components/form/checkbox-field';
import { TextareaField } from '@/components/form/textarea-field';
import { PageHeader } from '@/components/layout/page-header';
import { apiClient } from '@/lib/api-client';
import { useApiMutation } from '@/hooks/use-api-mutation';
import { applyApiErrorToForm } from '@/lib/form-errors';
import { formatMoney } from '@/lib/format';
import { qk } from '@/lib/query-keys';
import {
  useCommodities,
  useVarieties,
  useChambers,
  useRacks,
  useRatePlans,
  useFacility,
  useWeightsShown,
} from '@/hooks/use-reference-data';
import { useAuthStore } from '@/stores/auth.store';
import {
  RackAllocationEditor,
  allocationTotal,
  toPlacementsPayload,
  type AllocationRow,
} from '@/components/rack-allocation-editor';
import { useUnits } from '@/lib/units';
import { useWords } from '@/lib/words';
import { useFieldRules } from '@/lib/field-rules';

const lotSchema = z
  .object({
    owner_party_id: z.string().min(1, 'Select an owner'),
    billing_override: z.boolean(),
    billing_party_id: z.string(),
    commodity_id: z.string().min(1, 'Select a commodity'),
    variety_id: z.string(),
    chamber_id: z.string().min(1, 'Select a room'),
    rate_plan_id: z.string().min(1, 'Select a rate plan'),
    quantity_bags: z.string().min(1, 'Required'),
    declared_weight_kg: z.string(),
    // Optional (docs/27): most clients don't weigh.
    accepted_weight_kg: z.string(),
    weight_dispute_note: z.string(),
    vehicle_number: z.string(),
    marka: z.string(),
    quality_grade_inbound: z.string(),
    inbound_date: z.string(),
    book_type: z.string(),
    notes: z.string(),
  })
  .refine((v) => !v.billing_override || v.billing_party_id.length > 0, {
    message: 'Select a billing party',
    path: ['billing_party_id'],
  });

type LotFormValues = z.infer<typeof lotSchema>;

const DEFAULTS: LotFormValues = {
  owner_party_id: '',
  billing_override: false,
  billing_party_id: '',
  commodity_id: '',
  variety_id: '',
  chamber_id: '',
  rate_plan_id: '',
  quantity_bags: '',
  declared_weight_kg: '',
  accepted_weight_kg: '',
  weight_dispute_note: '',
  vehicle_number: '',
  marka: '',
  quality_grade_inbound: '',
  // Filled in when the form opens (localIsoDate): a module-level date would be the
  // UTC date — yesterday before 05:00 in Lahore — and stale in a tab left open.
  inbound_date: '',
  book_type: 'PACCI',
  notes: '',
};

interface CreatedLot {
  id: string;
  lot_number: string;
  warnings?: string[];
}

export default function LotCreatePage() {
  const router = useRouter();
  const isOwner = useAuthStore((s) => s.user?.role === 'OWNER');
  const { data: commodities = [] } = useCommodities();
  const { data: varieties = [] } = useVarieties();
  const { data: chambers = [] } = useChambers();
  const { data: ratePlans = [] } = useRatePlans();
  const { data: facility } = useFacility();
  const weightsShown = useWeightsShown();
  // The trucks the gate has logged in, one tap from the plate field (docs/28 D5).
  const trucksInside = useTrucksInside();

  const form = useForm<LotFormValues>({
    resolver: zodResolver(lotSchema),
    defaultValues: { ...DEFAULTS, inbound_date: localIsoDate() },
    mode: 'onBlur',
  });
  const { control, handleSubmit, setValue, setError } = form;
  const vehicleNumber = useWatch({ control, name: 'vehicle_number' });

  // Optional rack placement — assign now or later from the lot page.
  const [allocationRows, setAllocationRows] = useState<AllocationRow[]>([]);

  // Watch the fields that drive the live summary + conditional sections.
  const [commodityId, declaredStr, acceptedStr, qtyStr, chamberId, billingOverride, inboundDateStr] = useWatch({
    control,
    name: [
      'commodity_id',
      'declared_weight_kg',
      'accepted_weight_kg',
      'quantity_bags',
      'chamber_id',
      'billing_override',
      'inbound_date',
    ],
  });

  // Dispute threshold is an absolute kg variance, matching the server
  // (lot.service.ts) exactly — a percent-based check was deliberately
  // removed there in Phase 12.1 because it false-flagged small lots (a
  // couple of kg of moisture loss on a 2-bag lot reads as a large percent
  // but isn't a real dispute). variancePct is still shown for context below,
  // it just doesn't gate the note requirement.
  const kgThreshold = facility?.settings?.weight_dispute_threshold_kg ?? 5;
  const capacityWarnPct = facility?.settings?.chamber_capacity_warning_pct ?? 90;

  // Server enforcement (lot.service.ts) only rejects this on submit for
  // OPERATOR-level users; surface it here too so it isn't a surprise error.
  const backdatingMaxDays = facility?.settings?.backdating_max_days ?? null;
  const daysBack = inboundDateStr
    ? Math.floor((Date.now() - new Date(inboundDateStr).getTime()) / 86_400_000)
    : 0;
  const isBackdated = backdatingMaxDays !== null && daysBack > backdatingMaxDays;

  // Weights are optional and may be hidden (docs/27): a variance exists only when both were typed.
  const declared = weightsShown ? parseFloat(declaredStr) || 0 : 0;
  const accepted = weightsShown ? parseFloat(acceptedStr) || 0 : 0;
  const qty = parseInt(qtyStr) || 0;
  // The unit of the goods chosen: bags for potatoes, crates for apples.
  const unit = useUnits().of(commodityId);
  const { t } = useWords();
  // Fields this store hides or requires (docs/32 2.10).
  const rule = useFieldRules();
  const bothWeights = declared > 0 && accepted > 0;
  const variancePct = bothWeights ? (Math.abs(accepted - declared) / declared) * 100 : 0;
  const varianceKg = bothWeights ? Math.abs(accepted - declared) : 0;
  const hasDispute = bothWeights && varianceKg > kgThreshold;

  const filteredVarieties = useMemo(
    () => (commodityId ? varieties.filter((v) => v.commodity_id === commodityId) : varieties),
    [varieties, commodityId],
  );
  const filteredChambers = useMemo(
    () =>
      commodityId
        ? chambers.filter(
            (c) => !c.commodity_restriction_id || c.commodity_restriction_id === commodityId,
          )
        : chambers,
    [chambers, commodityId],
  );
  const ownerPartyId = useWatch({ control, name: 'owner_party_id' });
  // The store's ordinary rates, and this client's own rate if one was agreed. Never another client's.
  const filteredPlans = useMemo(
    () =>
      ratePlans.filter(
        (p) => (!commodityId || !p.commodity_id || p.commodity_id === commodityId) && (!p.party_id || p.party_id === ownerPartyId),
      ),
    [ratePlans, commodityId, ownerPartyId],
  );
  // A rate agreed with this client is picked for the munshi (docs/32 2.5); he can still change it.
  useEffect(() => {
    if (!ownerPartyId || !commodityId) return;
    const own = filteredPlans.find((p) => p.party_id === ownerPartyId && p.commodity_id === commodityId)
      ?? filteredPlans.find((p) => p.party_id === ownerPartyId);
    if (own) setValue('rate_plan_id', own.id);
  }, [ownerPartyId, commodityId, filteredPlans, setValue]);

  const selectedChamber = chambers.find((c) => c.id === chamberId);
  const capacityPct = selectedChamber
    ? ((selectedChamber.current_occupancy_bags + qty) / selectedChamber.max_capacity_bags) * 100
    : 0;

  const { data: racks = [] } = useRacks(chamberId || undefined);
  const placedBags = allocationTotal(allocationRows);
  const unplacedBags = Math.max(0, qty - placedBags);

  // Save & New keeps the munshi on this screen for the next truck instead of
  // navigating to the lot detail page. A ref (not state) because the button's
  // onClick and the form's onSubmit fire in the same synchronous event —
  // state set in onClick wouldn't be visible yet when onSubmit reads it.
  // 'new': the next truck. 'truck': the next lot from the same truck (docs/31 S-3).
  const saveAndNewRef = useRef<false | 'new' | 'truck'>(false);
  // Bumped on each Save & New so <EntrySheet key={...}> remounts and its
  // auto-focus-on-mount effect re-fires, landing the munshi back on the
  // first field ready to type the next lot.
  const [formGeneration, setFormGeneration] = useState(0);

  const createLot = useApiMutation<CreatedLot, Record<string, unknown>>({
    mutationFn: (payload) => apiClient<CreatedLot>('/v1/lots', { method: 'POST', body: payload }),
    invalidates: [qk.lots.all],
    successMessage: (lot) => `Lot ${lot.lot_number} created`,
    silentError: true,
    onSuccess: (lot) => {
      if (saveAndNewRef.current) {
        // Save & New: what repeats truck after truck. Next lot, same truck: the truck, its day,
        // its owner and the room, so a mixed truck is entered lot after lot without retyping.
        const sticky =
          saveAndNewRef.current === 'truck'
            ? {
                inbound_date: form.getValues('inbound_date'),
                vehicle_number: form.getValues('vehicle_number'),
                owner_party_id: form.getValues('owner_party_id'),
                billing_override: form.getValues('billing_override'),
                billing_party_id: form.getValues('billing_party_id'),
                chamber_id: form.getValues('chamber_id'),
              }
            : {
                inbound_date: form.getValues('inbound_date'),
                chamber_id: form.getValues('chamber_id'),
                commodity_id: form.getValues('commodity_id'),
                rate_plan_id: form.getValues('rate_plan_id'),
              };
        form.reset({ ...DEFAULTS, ...sticky });
        setAllocationRows([]);
        setFormGeneration((g) => g + 1);
      } else {
        router.push(`/lots/${lot.id}`);
      }
    },
    onError: (err) => {
      const applied = applyApiErrorToForm(err, setError);
      if (!applied) {
        setError('root', {
          message: err instanceof Error ? err.message : 'Failed to create lot',
        });
      }
    },
  });

  const onSubmit = (values: LotFormValues) => {
    const payload: Record<string, unknown> = {
      owner_party_id: values.owner_party_id,
      commodity_id: values.commodity_id,
      chamber_id: values.chamber_id,
      rate_plan_id: values.rate_plan_id,
      quantity_bags: parseInt(values.quantity_bags),
    };
    if (values.billing_override && values.billing_party_id)
      payload['billing_party_id'] = values.billing_party_id;
    if (values.variety_id) payload['variety_id'] = values.variety_id;
    // A blank weight is left out, never sent as null; hidden weights send none (docs/27).
    if (weightsShown && values.accepted_weight_kg) payload['accepted_weight_kg'] = parseFloat(values.accepted_weight_kg);
    if (weightsShown && values.declared_weight_kg) payload['declared_weight_kg'] = parseFloat(values.declared_weight_kg);
    if (hasDispute && values.weight_dispute_note) payload['weight_dispute_note'] = values.weight_dispute_note;
    if (values.vehicle_number) payload['vehicle_number'] = values.vehicle_number;
    if (values.marka) payload['marka'] = values.marka;
    if (values.quality_grade_inbound) payload['quality_grade_inbound'] = values.quality_grade_inbound;
    if (values.inbound_date) payload['inbound_date'] = values.inbound_date;
    if (values.book_type) payload['book_type'] = values.book_type;
    if (values.notes) payload['notes'] = values.notes;
    const placements = toPlacementsPayload(allocationRows);
    if (placements.length > 0) payload['placements'] = placements;
    createLot.mutate(payload);
  };

  const rootError = form.formState.errors.root?.message;

  return (
    <div>
      <PageHeader title={t('New Inbound Lot')} description="Record produce intake and create a storage lot" />

      <Form {...form}>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          {rootError && (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {rootError}
            </div>
          )}

          <EntrySheet key={formGeneration}>
            <EntryGroup title={t('Consignment')} columns={6}>
              {/* A lot is stored for, and billed to, customers; the API refuses a supplier. */}
              <PartyField
                control={control}
                name="owner_party_id"
                label={t('Owner party')}
                required
                kind="customer"
                placeholder="Select party…"
                className="xl:col-span-2"
              />
              <CheckboxField
                control={control}
                name="billing_override"
                label={t('Bill a different party')}
                description="By default the owner is billed"
                className="xl:col-span-2"
              />
              {billingOverride && (
                <PartyField
                  control={control}
                  name="billing_party_id"
                  label={t('Billing party')}
                  required
                  kind="customer"
                  placeholder="Select billing party…"
                  className="xl:col-span-2"
                />
              )}
            </EntryGroup>

            <EntryGroup title={t('Goods')} columns={4}>
              <ComboboxField
                control={control}
                name="commodity_id"
                label={t('Commodity')}
                required
                placeholder="Select commodity…"
                searchPlaceholder="Search commodities…"
                options={commodities.map((c) => ({ value: c.id, label: c.name }))}
                onValueChange={(commodity) => {
                  setValue('variety_id', '');
                  setValue('rate_plan_id', '');
                  // The room stays if it may hold these goods: "Next lot, same truck" keeps it on purpose.
                  const only = selectedChamber?.commodity_restriction_id;
                  if (only && only !== commodity) {
                    setValue('chamber_id', '');
                    setAllocationRows([]);
                  }
                }}
              />
              {rule('arrival.variety_id') !== 'HIDDEN' && (
                <SelectField
                  control={control}
                  name="variety_id"
                  required={rule('arrival.variety_id') === 'REQUIRED'}
                  label={t('Variety')}
                  placeholder="None"
                  options={filteredVarieties.map((v) => ({ value: v.id, label: v.name }))}
                />
              )}
              {rule('arrival.quality_grade_inbound') !== 'HIDDEN' && (
                <SelectField
                  control={control}
                  name="quality_grade_inbound"
                  required={rule('arrival.quality_grade_inbound') === 'REQUIRED'}
                  label={t('Quality grade')}
                  placeholder="Not graded"
                  options={[
                    { value: 'A', label: 'Grade A' },
                    { value: 'B', label: 'Grade B' },
                    { value: 'C', label: 'Grade C' },
                  ]}
                />
              )}
              {rule('arrival.marka') !== 'HIDDEN' && (
                <TextField
                  control={control}
                  name="marka"
                  required={rule('arrival.marka') === 'REQUIRED'}
                  label={t('Marka / brand mark')}
                  placeholder="e.g. ABC Farms"
                  maxLength={100}
                />
              )}
            </EntryGroup>

            <EntryGroup title={weightsShown ? 'Weights' : 'Quantity'} columns={6}>
              <NumberField
                control={control}
                name="quantity_bags"
                label={t('Quantity')}
                required
                min={1}
                suffix={unit.many}
                className="xl:col-span-2"
              />
              {weightsShown && (
                <>
                  <NumberField
                    control={control}
                    name="declared_weight_kg"
                    label={t('Declared weight')}
                    min={0}
                    step="0.01"
                    suffix="kg"
                    className="xl:col-span-2"
                  />
                  <NumberField
                    control={control}
                    name="accepted_weight_kg"
                    required={rule('arrival.accepted_weight_kg') === 'REQUIRED'}
                    label={t('Accepted weight')}
                    min={0.01}
                    step="0.01"
                    suffix="kg"
                    className="xl:col-span-2"
                  />
                </>
              )}
              {hasDispute && (
                <TextareaField
                  control={control}
                  name="weight_dispute_note"
                  label={t('Dispute note')}
                  required
                  rows={2}
                  placeholder="Explain the weight variance…"
                  description={`Variance exceeds the facility threshold (${kgThreshold} kg) — a note is required.`}
                  className="col-span-full"
                />
              )}
            </EntryGroup>

            <EntryGroup title={t('Storage & Logistics')} columns={6}>
              <ComboboxField
                control={control}
                name="chamber_id"
                label={t('Room')}
                required
                placeholder="Select room…"
                searchPlaceholder="Search rooms…"
                options={filteredChambers.map((c) => ({
                  value: c.id,
                  label: c.name,
                  hint: `${c.available_capacity_bags.toLocaleString()} avail / ${c.max_capacity_bags.toLocaleString()}`,
                }))}
                onValueChange={() => setAllocationRows([])}
                className="xl:col-span-2"
              />
              <ComboboxField
                control={control}
                name="rate_plan_id"
                label={t('Rate plan')}
                required
                placeholder="Select rate plan…"
                searchPlaceholder="Search rate plans…"
                options={filteredPlans.map((p) => ({
                  value: p.id,
                  label: p.name,
                  hint: formatMoney(p.rate_amount_pkr),
                }))}
                className="xl:col-span-2"
              />
              <SelectField
                control={control}
                name="book_type"
                label={t('Book type')}
                options={[
                  { value: 'PACCI', label: 'Pacci (Official)' },
                  // Putting a lot on the informal book is the owner's call
                  // (its invoice and ledger postings inherit the book).
                  ...(isOwner ? [{ value: 'KATCHI', label: 'Katchi (Informal)' }] : []),
                ]}
                className="xl:col-span-2"
              />
              {rule('arrival.vehicle_number') !== 'HIDDEN' && (
                <MaskedField
                  control={control}
                  name="vehicle_number"
                  required={rule('arrival.vehicle_number') === 'REQUIRED'}
                  label={t('Vehicle number')}
                  mask="vehicle"
                  className="xl:col-span-2"
                >
                  {/* The trucks the gate has logged in: one tap gives a plate the gate will match. Never strict here. */}
                  <TrucksInsideChips
                    plates={trucksInside.plates}
                    value={vehicleNumber ?? ''}
                    onPick={(plate) => setValue('vehicle_number', MASKS.vehicle(plate), { shouldDirty: true })}
                  />
                </MaskedField>
              )}
              <DateField control={control} name="inbound_date" label={t('Inbound date')} className="xl:col-span-2" />
              {rule('arrival.notes') !== 'HIDDEN' && (
                <TextareaField control={control} name="notes"
                  required={rule('arrival.notes') === 'REQUIRED'} label={t('Notes')} rows={1} className="xl:col-span-2" />
              )}
            </EntryGroup>

            {chamberId && racks.length > 0 && (
              <EntryGroup title={t('Rack Placement (optional)')} columns={2}>
                <div className="col-span-full space-y-2">
                  <p className="text-xs text-muted-foreground">
                    Record which racks the bags are stacked on — or leave it and assign later from the lot page.
                  </p>
                  <RackAllocationEditor
                    racks={racks}
                    rows={allocationRows}
                    onChange={setAllocationRows}
                    totalBags={qty}
                  />
                </div>
              </EntryGroup>
            )}
          </EntrySheet>

          <FormActions
            meta={
              <>
                {qty > 0 && <EntryChip label={unit.many.charAt(0).toUpperCase() + unit.many.slice(1)} value={qty.toLocaleString()} />}
                {accepted > 0 && <EntryChip label="Accepted" value={`${accepted.toLocaleString()} kg`} />}
                {bothWeights && (
                  <EntryChip
                    label={hasDispute ? 'Variance — note required' : 'Variance'}
                    value={`${variancePct.toFixed(1)}% · ${varianceKg.toLocaleString()} kg`}
                    tone={hasDispute ? 'destructive' : 'default'}
                  />
                )}
                {selectedChamber && (
                  <EntryChip
                    label={capacityPct > 100 ? 'Room fill — over capacity' : 'Room fill'}
                    value={`${capacityPct.toFixed(0)}%`}
                    tone={capacityPct > capacityWarnPct ? 'warning' : 'default'}
                  />
                )}
                {placedBags > 0 && (
                  <EntryChip
                    label={placedBags > qty ? 'Placed — over quantity' : 'Placed on racks'}
                    value={`${placedBags.toLocaleString()} ${unit.many}${unplacedBags > 0 ? ` · ${unplacedBags.toLocaleString()} unplaced` : ''}`}
                    tone={placedBags > qty ? 'destructive' : 'default'}
                  />
                )}
                {isBackdated && (
                  <EntryChip
                    label="Backdated"
                    value={`${daysBack} days — manager approval required`}
                    tone="warning"
                  />
                )}
              </>
            }
          >
            <Button
              type="submit"
              disabled={createLot.isPending}
              onClick={() => {
                saveAndNewRef.current = false;
              }}
            >
              {createLot.isPending ? 'Creating…' : 'Create Inbound Lot'}
            </Button>
            <Button
              type="submit"
              variant="secondary"
              disabled={createLot.isPending}
              onClick={() => {
                saveAndNewRef.current = 'new';
              }}
            >
              Save & New
            </Button>
            <Button
              type="submit"
              variant="secondary"
              disabled={createLot.isPending}
              onClick={() => {
                saveAndNewRef.current = 'truck';
              }}
              title="Save this lot and start the next one from the same truck: the truck, date, owner and room stay"
            >
              Next lot, same truck
            </Button>
            <Button type="button" variant="outline" onClick={() => router.back()}>
              Cancel
            </Button>
          </FormActions>
        </form>
      </Form>
    </div>
  );
}
