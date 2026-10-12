'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowDownToLine, ArrowUpFromLine, RefreshCw, Search } from 'lucide-react';
import { apiClient, ApiError } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import { hasMinRole } from '@/lib/rbac';
import { formatDateTime, formatMoney } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { EmptyState } from '@/components/empty-state';
import { PageHeader } from '@/components/layout/page-header';

/**
 * The guard's desk. The printed inward / outward document IS the gate pass: the guard
 * types the number off it (LOT-… inward, DN-… outward), sees what it authorises, checks
 * the truck against it, and lets the truck out. There is no separate gate log to keep.
 */

interface Payment {
  state: 'PAID' | 'UNPAID' | 'NO_INVOICE';
  balance_pkr: number | null;
}

interface Pass {
  kind: 'INWARD' | 'OUTWARD';
  id: string;
  pass_number: string | null;
  lot_number: string;
  party_name: string | null;
  commodity_name: string | null;
  marka: string | null;
  bags: number;
  vehicle_number: string | null;
  driver_name: string | null;
  driver_phone: string | null;
  bilty_number: string | null;
  // outward only
  payment?: Payment;
  credit_authorized?: boolean;
  exited_at?: string | null;
  gate_count?: number | null;
  mismatch?: boolean;
}

interface Recent {
  inward: Array<{
    id: string;
    pass_number: string;
    party_name: string | null;
    commodity_name: string | null;
    bags: number;
    vehicle_number: string | null;
    created_at: string;
  }>;
  outward: Pass[];
}

const GATE_ALLOWED_ROLES = ['OWNER', 'MANAGER', 'OPERATOR', 'SECURITY'];

function paymentLabel(p: Payment): { text: string; tone: 'success' | 'danger' | 'warning' } {
  if (p.state === 'PAID') return { text: 'PAID', tone: 'success' };
  // formatMoney already carries the "Rs" prefix.
  if (p.state === 'UNPAID') return { text: `UNPAID — ${formatMoney(p.balance_pkr)} due`, tone: 'danger' };
  return { text: 'NO INVOICE YET', tone: 'warning' };
}

export default function GateDeskPage() {
  const router = useRouter();
  const { user } = useAuthStore();
  const canManager = !!user && hasMinRole(user.role, 'MANAGER');
  const canSecurity = GATE_ALLOWED_ROLES.includes(user?.role ?? '');

  const [recent, setRecent] = useState<Recent | null>(null);
  const [number, setNumber] = useState('');
  const [pass, setPass] = useState<Pass | null>(null);
  const [lookupErr, setLookupErr] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);

  const [counted, setCounted] = useState('');
  const [creditAuth, setCreditAuth] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [exitErr, setExitErr] = useState<string | null>(null);

  const fetchRecent = useCallback(async () => {
    if (!canSecurity) return;
    try {
      setRecent(await apiClient<Recent>('/v1/gate/recent'));
    } catch {
      /* handled */
    }
  }, [canSecurity]);

  useEffect(() => {
    fetchRecent();
    const id = setInterval(fetchRecent, 15000);
    return () => clearInterval(id);
  }, [fetchRecent]);

  useEffect(() => {
    if (user && !canSecurity) router.replace('/dashboard');
  }, [user, canSecurity, router]);

  const openPass = useCallback(async (raw: string) => {
    const n = raw.trim();
    if (!n) return;
    setLooking(true);
    setLookupErr(null);
    setExitErr(null);
    try {
      const found = await apiClient<Pass>(`/v1/gate/lookup?number=${encodeURIComponent(n)}`);
      setPass(found);
      setNumber(found.pass_number ?? n);
      setCounted('');
      setCreditAuth(false);
    } catch (err) {
      setPass(null);
      setLookupErr(
        err instanceof ApiError && err.code === 'GATE_PASS_NOT_FOUND'
          ? `No gate pass with number ${n.toUpperCase()}. Do not let the truck through without a valid pass.`
          : err instanceof Error
            ? err.message
            : 'Lookup failed',
      );
    } finally {
      setLooking(false);
    }
  }, []);

  if (!canSecurity) {
    return (
      <div>
        <PageHeader title="Gate Desk" />
        <p className="text-muted-foreground">Gate Pass access required.</p>
      </div>
    );
  }

  async function letOut() {
    if (!pass) return;
    setExiting(true);
    setExitErr(null);
    try {
      const done = await apiClient<Pass>(`/v1/gate/outward/${pass.id}/exit`, {
        method: 'POST',
        body: {
          ...(counted !== '' ? { counted_bags: Number(counted) } : {}),
          ...(creditAuth ? { credit_authorization: true } : {}),
        },
      });
      setPass(done);
      toast.success(
        done.mismatch
          ? `${done.vehicle_number ?? 'Truck'} exited — COUNT MISMATCH recorded`
          : `${done.vehicle_number ?? 'Truck'} exited`,
      );
      fetchRecent();
    } catch (err) {
      setExitErr(err instanceof Error ? err.message : 'Could not record the exit');
    } finally {
      setExiting(false);
    }
  }

  const pay = pass?.payment ? paymentLabel(pass.payment) : null;
  const waiting = recent?.outward.filter((p) => !p.exited_at) ?? [];
  const exited = recent?.outward.filter((p) => p.exited_at) ?? [];

  return (
    <div>
      <PageHeader title="Gate Desk" description="Type the number printed on the gate pass, check the truck against it." />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Check a gate pass</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                openPass(number);
              }}
              className="flex gap-2"
            >
              <div className="flex-1 space-y-1.5">
                <Label htmlFor="pass-number">Pass number</Label>
                <Input
                  id="pass-number"
                  autoFocus
                  value={number}
                  onChange={(e) => setNumber(e.target.value.toUpperCase())}
                  placeholder="DN-261011-0001 or LOT-261011-0001"
                  className="h-12 font-mono text-lg"
                />
              </div>
              <Button type="submit" disabled={looking || !number.trim()} className="mt-[1.375rem] h-12">
                <Search className="h-4 w-4" aria-hidden />
                Look up
              </Button>
            </form>

            {lookupErr && (
              <div role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
                {lookupErr}
              </div>
            )}

            {pass && (
              <div className="space-y-3 rounded-lg border p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-base font-bold">{pass.pass_number}</span>
                  <StatusBadge
                    status={pass.kind === 'INWARD' ? 'INWARD' : 'OUTWARD'}
                    tone={pass.kind === 'INWARD' ? 'success' : 'warning'}
                  />
                </div>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                  <div><dt className="text-xs uppercase text-muted-foreground">Party</dt><dd className="font-medium">{pass.party_name ?? '—'}</dd></div>
                  <div><dt className="text-xs uppercase text-muted-foreground">Commodity</dt><dd className="font-medium">{pass.commodity_name ?? '—'}</dd></div>
                  <div><dt className="text-xs uppercase text-muted-foreground">Lot</dt><dd className="font-mono">{pass.lot_number}</dd></div>
                  <div><dt className="text-xs uppercase text-muted-foreground">Marka</dt><dd className="font-medium">{pass.marka ?? '—'}</dd></div>
                  <div><dt className="text-xs uppercase text-muted-foreground">Vehicle</dt><dd className="font-mono font-medium">{pass.vehicle_number ?? '—'}</dd></div>
                  <div>
                    <dt className="text-xs uppercase text-muted-foreground">Driver</dt>
                    <dd className="font-medium">{pass.driver_name ?? '—'}{pass.driver_phone ? ` · ${pass.driver_phone}` : ''}</dd>
                  </div>
                  {pass.bilty_number && (
                    <div><dt className="text-xs uppercase text-muted-foreground">Bilty No.</dt><dd className="font-medium">{pass.bilty_number}</dd></div>
                  )}
                </dl>
                <div className="rounded-md border-2 border-primary px-3 py-2 text-center text-xl font-bold">
                  {pass.bags.toLocaleString()} bags {pass.kind === 'OUTWARD' ? 'to go out' : 'received'}
                </div>

                {pass.kind === 'INWARD' && (
                  <p className="text-sm text-muted-foreground">
                    Inward pass — nothing to check at the gate. The office has already counted and receipted these bags.
                  </p>
                )}

                {pass.kind === 'OUTWARD' && pay && (
                  <>
                    <div
                      className={
                        pay.tone === 'success'
                          ? 'rounded-md bg-green-50 px-3 py-2 text-sm font-semibold text-green-800'
                          : pay.tone === 'danger'
                            ? 'rounded-md bg-destructive/10 px-3 py-2 text-sm font-semibold text-destructive'
                            : 'rounded-md bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800'
                      }
                    >
                      {pay.text}
                      {pass.credit_authorized && ' — credit authorised by a manager'}
                    </div>

                    {pass.exited_at ? (
                      <div className="rounded-md bg-muted px-3 py-2 text-sm">
                        Exited {formatDateTime(pass.exited_at)}
                        {pass.gate_count != null && ` · counted ${pass.gate_count}`}
                        {pass.mismatch && <span className="font-semibold text-destructive"> · COUNT MISMATCH</span>}
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div className="space-y-1.5">
                          <Label htmlFor="counted">Bags you counted on the truck</Label>
                          <Input
                            id="counted"
                            type="number"
                            min={0}
                            value={counted}
                            onChange={(e) => setCounted(e.target.value)}
                            className="h-11 w-40"
                          />
                          {counted !== '' && Number(counted) !== pass.bags && (
                            <p className="text-xs font-medium text-destructive">
                              Pass says {pass.bags} — this will be recorded as a mismatch.
                            </p>
                          )}
                        </div>
                        {canManager && pass.payment?.state !== 'PAID' && !pass.credit_authorized && (
                          <label htmlFor="credit-auth" className="flex items-center gap-2 text-sm">
                            <input
                              id="credit-auth"
                              type="checkbox"
                              checked={creditAuth}
                              onChange={(e) => setCreditAuth(e.target.checked)}
                              className="h-4 w-4 rounded border-input"
                            />
                            Authorise on credit (let the truck out unpaid)
                          </label>
                        )}
                        {exitErr && (
                          <div role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
                            {exitErr}
                          </div>
                        )}
                        <Button onClick={letOut} disabled={exiting} className="h-12 w-full text-base">
                          {exiting ? 'Recording…' : 'Let truck out'}
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="flex items-center gap-2 text-base">
                <ArrowUpFromLine className="h-4 w-4" aria-hidden /> Waiting to go out
              </CardTitle>
              <Button variant="ghost" size="sm" onClick={fetchRecent}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                Refresh
              </Button>
            </CardHeader>
            <CardContent>
              {!recent ? (
                <Skeleton className="h-16 w-full rounded-lg" />
              ) : waiting.length === 0 ? (
                <EmptyState icon={ArrowUpFromLine} title="Nothing waiting" hint="Outward passes appear here when the office makes a withdrawal." />
              ) : (
                <ul className="max-h-72 space-y-2 overflow-y-auto pr-1">
                  {waiting.map((p) => {
                    const l = p.payment ? paymentLabel(p.payment) : null;
                    return (
                      <li key={p.id}>
                        <button
                          type="button"
                          onClick={() => openPass(p.pass_number ?? '')}
                          className="flex w-full items-center gap-3 rounded-lg border p-3 text-left hover:bg-muted"
                        >
                          <div className="flex-1">
                            <div className="font-mono text-sm font-bold">{p.pass_number}</div>
                            <div className="text-xs text-muted-foreground">
                              {p.party_name} • {p.bags} bags • {p.vehicle_number ?? 'no vehicle'}
                            </div>
                          </div>
                          {l && <StatusBadge status={p.payment!.state} tone={l.tone} />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Exited (last 48 hours)</CardTitle>
            </CardHeader>
            <CardContent>
              {exited.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">No exits recorded yet.</p>
              ) : (
                <ul className="divide-y text-sm">
                  {exited.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                      <span className="font-mono font-bold">{p.pass_number}</span>
                      <span className="flex-1 truncate text-muted-foreground">
                        {p.party_name} • {p.vehicle_number ?? '—'}
                      </span>
                      {p.mismatch && <span className="text-xs font-semibold text-destructive">MISMATCH</span>}
                      <span className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(p.exited_at!)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <ArrowDownToLine className="h-4 w-4" aria-hidden /> Received (last 48 hours)
              </CardTitle>
            </CardHeader>
            <CardContent>
              {!recent || recent.inward.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">No inward passes yet.</p>
              ) : (
                <ul className="max-h-60 divide-y overflow-y-auto text-sm">
                  {recent.inward.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                      <button type="button" onClick={() => openPass(p.pass_number)} className="font-mono font-bold hover:underline">
                        {p.pass_number}
                      </button>
                      <span className="flex-1 truncate text-muted-foreground">
                        {p.party_name} • {p.bags} bags • {p.vehicle_number ?? '—'}
                      </span>
                      <span className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(p.created_at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
