'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { PackageX } from 'lucide-react';
import { COUNT_CORRECTION_REASON_LABEL, localIsoDate, type CountCorrectionReasonType } from '@coldchain/shared';
import { apiClient } from '@/lib/api-client';
import { formatCount, formatDate } from '@/lib/format';
import { Units } from '@/lib/units';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export interface CountCorrection {
  id: string;
  correction_date: string;
  bags: number | null;
  reason: CountCorrectionReasonType;
  reason_label: string;
  borne_by: 'CLIENT' | 'STORE';
  note: string | null;
  rent_invoice_id: string | null;
  rent_invoice_number: string | null;
  rent_invoice_status: string | null;
  rent_waived_reason: string | null;
  created_by_name: string;
  undone_at: string | null;
  undo_reason: string | null;
}

const SELECT_CLASS = 'flex h-8 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-sm';

/**
 * Count corrections on a lot (docs/32 Stage 8): units found short, rotted, miscounted at
 * arrival, or left unclaimed. Correcting bills the rent the units owed up to the day (or
 * waives it with a reason); undoing is possible while that bill is still a draft.
 */
export function CountCorrections({
  lotId,
  commodityName,
  canCorrect,
  available,
  onChanged,
}: {
  lotId: string;
  commodityName: string | null;
  /** Holds lots.correct_count. A new correction also needs units on the lot; an undo does not. */
  canCorrect: boolean;
  /** Units on the lot. */
  available: number;
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<CountCorrection[] | null>(null);
  const [open, setOpen] = useState(false);
  const [undoing, setUndoing] = useState<CountCorrection | null>(null);

  const load = useCallback(() => {
    apiClient<CountCorrection[]>(`/v1/lots/${lotId}/count-corrections`)
      .then((r) => setRows(Array.isArray(r) ? r : []))
      .catch(() => setRows([]));
  }, [lotId]);
  useEffect(load, [load]);

  const changed = () => {
    load();
    onChanged();
  };

  return (
    <div className="space-y-3">
      {canCorrect && available > 0 && (
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          <PackageX className="h-4 w-4" aria-hidden />
          Correct the count
        </Button>
      )}
      {rows === null ? null : rows.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">No corrections. The count is as it arrived, less withdrawals.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead className="text-right">Quantity</TableHead>
              <TableHead>Why</TableHead>
              <TableHead>Loss borne by</TableHead>
              <TableHead>Rent on these units</TableHead>
              <TableHead>By</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} className={r.undone_at ? 'text-muted-foreground line-through' : undefined}>
                <TableCell>{formatDate(r.correction_date)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCount(r.bags)}</TableCell>
                <TableCell>
                  {r.reason_label}
                  {r.note && <span className="block text-xs text-muted-foreground">{r.note}</span>}
                </TableCell>
                <TableCell>{r.borne_by === 'STORE' ? 'The store' : 'The client'}</TableCell>
                <TableCell>
                  {r.rent_invoice_number || r.rent_invoice_id
                    ? `Bill ${r.rent_invoice_number ?? '(draft)'}${r.rent_invoice_status === 'VOID' ? ' — void' : ''}`
                    : r.rent_waived_reason
                      ? `Waived: ${r.rent_waived_reason}`
                      : 'Nothing owed'}
                </TableCell>
                <TableCell>{r.created_by_name}</TableCell>
                <TableCell>
                  {r.undone_at ? (
                    <span className="text-xs no-underline">Undone{r.undo_reason ? `: ${r.undo_reason}` : ''}</span>
                  ) : (
                    canCorrect &&
                    (r.rent_invoice_status == null || r.rent_invoice_status === 'DRAFT') && (
                      <Button variant="ghost" size="sm" onClick={() => setUndoing(r)}>
                        Undo
                      </Button>
                    )
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <CorrectDialog
        open={open}
        onOpenChange={setOpen}
        lotId={lotId}
        commodityName={commodityName}
        available={available}
        onDone={changed}
      />
      <UndoDialog lotId={lotId} correction={undoing} onClose={() => setUndoing(null)} onDone={changed} />
    </div>
  );
}

function CorrectDialog({
  open,
  onOpenChange,
  lotId,
  commodityName,
  available,
  onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  lotId: string;
  commodityName: string | null;
  available: number;
  onDone: () => void;
}) {
  const [bags, setBags] = useState('');
  const [reason, setReason] = useState<CountCorrectionReasonType>('SHORTAGE');
  const [borneBy, setBorneBy] = useState<'CLIENT' | 'STORE'>('CLIENT');
  const [date, setDate] = useState(localIsoDate());
  const [note, setNote] = useState('');
  const [waive, setWaive] = useState(false);
  const [waiveReason, setWaiveReason] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setBags('');
    setReason('SHORTAGE');
    setBorneBy('CLIENT');
    setDate(localIsoDate());
    setNote('');
    setWaive(false);
    setWaiveReason('');
  }, [open]);

  const units = Math.floor(Number(bags));
  const valid = units > 0 && units <= available && (!waive || waiveReason.trim().length >= 3);

  async function save() {
    setBusy(true);
    try {
      await apiClient(`/v1/lots/${lotId}/count-corrections`, {
        method: 'POST',
        body: {
          bags: units,
          reason,
          borne_by: borneBy,
          correction_date: date,
          ...(note.trim() ? { note: note.trim() } : {}),
          rent: waive ? 'WAIVE' : 'BILL',
          ...(waive ? { rent_waived_reason: waiveReason.trim() } : {}),
        },
      });
      toast.success(waive ? 'Count corrected.' : 'Count corrected. Any rent these units owed is a draft bill under Invoices.');
      onOpenChange(false);
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'The count could not be corrected');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Correct the count</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label htmlFor="cc-bags">
              <Units of={commodityName} title /> to take off
            </Label>
            <Input id="cc-bags" type="number" min={1} max={available} value={bags} onChange={(e) => setBags(e.target.value)} className="tabular-nums" />
            <p className="text-xs text-muted-foreground">
              {formatCount(available)} on the lot
              {reason === 'UNCLAIMED' && units !== available && (
                <Button type="button" variant="link" size="sm" className="h-auto p-0 pl-1 text-xs" onClick={() => setBags(String(available))}>
                  take all
                </Button>
              )}
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="cc-reason">Why</Label>
            <select id="cc-reason" value={reason} onChange={(e) => setReason(e.target.value as CountCorrectionReasonType)} className={SELECT_CLASS}>
              {(Object.keys(COUNT_CORRECTION_REASON_LABEL) as CountCorrectionReasonType[]).map((k) => (
                <option key={k} value={k}>
                  {COUNT_CORRECTION_REASON_LABEL[k]}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="cc-borne">Who bears the loss</Label>
            <select id="cc-borne" value={borneBy} onChange={(e) => setBorneBy(e.target.value as 'CLIENT' | 'STORE')} className={SELECT_CLASS}>
              <option value="CLIENT">The client</option>
              <option value="STORE">The store</option>
            </select>
            <p className="text-xs text-muted-foreground">Recorded only. No money is moved for it.</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="cc-date">Found on</Label>
            <Input id="cc-date" type="date" max={localIsoDate()} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="col-span-2 space-y-1">
            <Label htmlFor="cc-note">Note</Label>
            <Textarea id="cc-note" rows={1} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <label className="col-span-2 flex items-start gap-2.5 text-sm">
            <input type="checkbox" className="mt-1" checked={waive} onChange={(e) => setWaive(e.target.checked)} />
            <span>
              Do not bill the rent these units owed up to that day
              <span className="block text-xs text-muted-foreground">Left unticked, a draft bill is made for it, to be checked and finalised.</span>
            </span>
          </label>
          {waive && (
            <div className="col-span-2 space-y-1">
              <Label htmlFor="cc-waive">Why the rent is not billed</Label>
              <Input id="cc-waive" maxLength={500} value={waiveReason} onChange={(e) => setWaiveReason(e.target.value)} />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!valid || busy}>
            {busy ? 'Saving…' : 'Correct the count'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function UndoDialog({
  lotId,
  correction,
  onClose,
  onDone,
}: {
  lotId: string;
  correction: CountCorrection | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setReason(''), [correction]);

  async function undo() {
    if (!correction) return;
    setBusy(true);
    try {
      await apiClient(`/v1/lots/${lotId}/count-corrections/${correction.id}/undo`, { method: 'POST', body: { reason: reason.trim() } });
      toast.success('Correction undone. The units are back on the lot, not placed on a rack.');
      onClose();
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'The correction could not be undone');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={correction != null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Undo this correction</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          The units go back on the lot, not placed on a rack. Its draft rent bill, if any, is made void.
        </p>
        <div className="space-y-1">
          <Label htmlFor="cc-undo">Why</Label>
          <Input id="cc-undo" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={undo} disabled={reason.trim().length < 3 || busy}>
            {busy ? 'Undoing…' : 'Undo'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
