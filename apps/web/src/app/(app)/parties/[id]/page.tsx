'use client';

import { useEffect, useState, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Pencil, Plus, UserX } from 'lucide-react';
import { apiClient, apiClientList } from '@/lib/api-client';
import { useAuthStore } from '@/stores/auth.store';
import { can } from '@/lib/permissions';
import { hasMinRole } from '@/lib/rbac';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { StatusBadge } from '@/components/ui/status-badge';
import { UrduText } from '@/components/ui/urdu-text';
import { PageHeader } from '@/components/layout/page-header';
import { StatTile } from '@/components/stat-tile';
import { useConfirm } from '@/components/form';
import { useApiMutation } from '@/hooks/use-api-mutation';
import { qk } from '@/lib/query-keys';
import { RecordPaymentSheet } from '@/components/billing/record-payment-sheet';
import { IssueLoanDialog } from '@/components/party/issue-loan-dialog';
import { StandingCreditCard } from '@/components/party/standing-credit-card';
import type { CreditApproval } from '@/components/party/credit-approval-dialogs';

import { formatDate, formatMoney, formatCount } from '@/lib/format';
import { LotWithdrawAction } from '@/components/outbound/lot-withdraw-action';
import { PageSkeleton } from '@/components/page-skeleton';
import { BillRentButton } from '@/components/billing/bill-rent-button';
interface Party {
  id: string;
  name: string;
  name_urdu: string | null;
  party_type: string;
  phone_primary: string;
  phone_secondary: string | null;
  address: string | null;
  cnic: string | null;
  parent_arhti_id: string | null;
  parent_arhti_name: string | null;
  credit_limit_pkr: number | null;
  credit_terms_days: number;
  is_active: boolean;
  notes: string | null;
  created_at: string;
  /** Present only when credit_limit_pkr is set; the raw AR figure stays behind billing.view (see ledger). */
  over_credit_limit?: boolean;
}

interface LotSummary {
  id: string;
  lot_number: string;
  commodity_name: string | null;
  current_balance_bags: number;
  status: string;
  inbound_date: string;
}
interface InvoiceSummary {
  id: string;
  invoice_number: string | null;
  lot_number: string;
  invoice_date: string;
  total_pkr: number;
  balance_due_pkr: number;
  status: string;
}
interface PaymentSummary {
  id: string;
  payment_date: string;
  amount_pkr: number;
  payment_method: string;
  receipt_number: string | null;
  reference_number: string | null;
  status: string;
}
/** One journal entry's effect on the party's receivable — the statement is the ledger (docs/25 R-11). */
interface LedgerEntry {
  id: string;
  date: string;
  type: string;
  reference: string | null;
  description: string;
  debit_pkr: number;
  credit_pkr: number;
  balance_pkr: number;
}
interface LedgerData {
  entries: LedgerEntry[];
  total_debit_pkr: number;
  total_credit_pkr: number;
  closing_balance_pkr: number;
}
interface LoanSummary {
  id: string;
  loan_number: string;
  issue_date: string;
  principal_pkr: number;
  balance_outstanding_pkr: number;
  status: string;
}

const TABS = ['Active Lots', 'Invoices', 'Payments', 'Ledger', 'Peshgi'] as const;

/** Rows a tab loads; the API's page cap. Past it, the tab links to the full list. */
const TAB_ROWS = 100;

/** A tab shows the first rows only — say so, and link to the full, filtered list. */
function MoreRows({ shown, total, href }: { shown: number; total: number; href: string }) {
  if (total <= shown) return null;
  return (
    <p className="mt-2 text-xs text-muted-foreground">
      Showing {shown} of {total}.{' '}
      <Link className="underline" href={href}>
        View all
      </Link>
    </p>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-1">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-right text-sm font-medium text-foreground">{value}</dd>
    </div>
  );
}

export default function PartyDetailPage() {
  const params = useParams();
  const router = useRouter();
  const confirm = useConfirm();
  const { user } = useAuthStore();
  const partyId = params['id'] as string;
  // Issuing peshgi now opens a dialog on this page instead of navigating to
  // /loans/issue, so this page must carry the same gate that page's own
  // `isOwner` check used to provide — otherwise the button shows to anyone
  // and only the API's 403 stops them.
  const canIssueLoan = can(user, 'loans.issue');
  // The invoice/payment/ledger reads sit behind billing.view and loans behind loans.view while this
  // page is open to any login: tabs and requests follow the keys, so nothing 403s into an empty list.
  const canBilling = can(user, 'billing.view');
  const canLoans = can(user, 'loans.view');
  const visibleTabs = TABS.filter((tab) =>
    tab === 'Invoices' || tab === 'Payments' || tab === 'Ledger' ? canBilling : tab === 'Peshgi' ? canLoans : true,
  );
  // The same query the Standing credit card reads (one request): the credit tile names the gate
  // pre-approval too, so "No limit" never stands alone while a truck may leave on credit.
  const { data: creditApproval } = useQuery({
    queryKey: qk.parties.creditApproval(partyId),
    queryFn: () => apiClient<CreditApproval>(`/v1/parties/${partyId}/credit-approval`),
  });

  const [party, setParty] = useState<Party | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<string>('Active Lots');
  const [lots, setLots] = useState<LotSummary[]>([]);
  const [invoices, setInvoices] = useState<InvoiceSummary[]>([]);
  const [payments, setPayments] = useState<PaymentSummary[]>([]);
  const [ledger, setLedger] = useState<LedgerData | null>(null);
  const [ledgerError, setLedgerError] = useState(false);
  // The credit limit covers what the party owes on both books; only KATCHI readers see that half.
  const [katchiOutstanding, setKatchiOutstanding] = useState(0);
  const [loans, setLoans] = useState<LoanSummary[]>([]);
  const [loansError, setLoansError] = useState(false);
  const [tabLoaded, setTabLoaded] = useState<Record<string, boolean>>({});
  const [totals, setTotals] = useState({ lots: 0, invoices: 0, payments: 0 });

  const [showPay, setShowPay] = useState(false);
  const [showIssueLoan, setShowIssueLoan] = useState(false);

  useEffect(() => {
    apiClient<Party>(`/v1/parties/${partyId}`)
      .then(setParty)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [partyId]);

  // Outstanding, limit-used and active-peshgi answer "what does this party
  // owe me" on arrival, so both fetch eagerly rather than waiting on a tab
  // click — for a viewer who holds the key. Without it the request is not
  // sent at all (it would only be refused) and the header shows a dash.
  const refreshHeaderStats = useCallback(() => {
    if (canBilling) {
      apiClient<LedgerData>(`/v1/parties/${partyId}/ledger`)
        .then((d) => {
          setLedger(d);
          setLedgerError(false);
        })
        .catch(() => setLedgerError(true));
      if (hasMinRole(user?.role, 'MANAGER')) {
        apiClient<LedgerData>(`/v1/parties/${partyId}/ledger?book_type=KATCHI`)
          .then((d) => setKatchiOutstanding(d.closing_balance_pkr))
          .catch(() => setKatchiOutstanding(0));
      }
    }
    if (canLoans) {
      apiClientList<LoanSummary>(`/v1/loans?party_id=${partyId}&page_size=100`)
        .then((res) => {
          setLoans(res.data);
          setLoansError(false);
        })
        .catch(() => setLoansError(true));
    }
  }, [partyId, user?.role, canBilling, canLoans]);

  useEffect(() => {
    refreshHeaderStats();
  }, [refreshHeaderStats]);

  // The lot list filters its owner as party_id and pages with per_page; invoices and
  // payments page with page_size. A name the endpoint does not know is dropped, not
  // refused — owner_party_id once listed every party's lots here.
  const lotsUrl = `/v1/lots?party_id=${partyId}&status=ACTIVE&per_page=${TAB_ROWS}`;
  const invoicesUrl = `/v1/invoices?party_id=${partyId}&page_size=${TAB_ROWS}`;
  const paymentsUrl = `/v1/payments?party_id=${partyId}&page_size=${TAB_ROWS}`;
  const loadInvoices = useCallback(async () => {
    const res = await apiClientList<InvoiceSummary>(invoicesUrl);
    setInvoices(res.data);
    setTotals((t) => ({ ...t, invoices: res.meta?.total ?? res.data.length }));
  }, [invoicesUrl]);
  const loadPayments = useCallback(async () => {
    const res = await apiClientList<PaymentSummary>(paymentsUrl);
    setPayments(res.data);
    setTotals((t) => ({ ...t, payments: res.meta?.total ?? res.data.length }));
  }, [paymentsUrl]);

  const loadTab = useCallback(
    async (tab: string) => {
      if (tabLoaded[tab]) return;
      setTabLoaded((prev) => ({ ...prev, [tab]: true }));
      try {
        if (tab === 'Active Lots') {
          const res = await apiClientList<LotSummary>(lotsUrl);
          setLots(res.data);
          setTotals((t) => ({ ...t, lots: res.meta?.total ?? res.data.length }));
        } else if (tab === 'Invoices') {
          await loadInvoices();
        } else if (tab === 'Payments') {
          await loadPayments();
        }
      } catch {
        /* handled */
      }
    },
    [tabLoaded, lotsUrl, loadInvoices, loadPayments],
  );

  useEffect(() => {
    loadTab('Active Lots');
  }, [partyId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Direct re-fetch (not routed through loadTab's tabLoaded gate, which
  // would no-op here: setTabLoaded is async, so a loadTab call in the same
  // tick would still read the pre-update, already-loaded flag).
  const refreshTransactionTabs = useCallback(async () => {
    try {
      await loadInvoices();
    } catch {
      /* handled */
    }
    try {
      await loadPayments();
    } catch {
      /* handled */
    }
    setTabLoaded((prev) => ({ ...prev, Invoices: true, Payments: true }));
  }, [loadInvoices, loadPayments]);

  const deactivate = useApiMutation<unknown, void>({
    mutationFn: () => apiClient(`/v1/parties/${partyId}`, { method: 'DELETE' }),
    invalidates: [qk.parties.all, qk.parties.detail(partyId)],
    successMessage: 'Party deactivated',
    onSuccess: () => setParty((prev) => (prev ? { ...prev, is_active: false } : null)),
  });

  const handleDeactivate = async () => {
    const ok = await confirm({
      title: 'Deactivate party?',
      description: `${party?.name} will be blocked from new transactions. This can be reversed by an admin.`,
      confirmText: 'Deactivate',
      destructive: true,
    });
    if (ok) deactivate.mutate();
  };

  if (loading) return <PageSkeleton />;
  if (!party) return <p className="p-2 text-destructive">Party not found</p>;

  const activeLoans = loans.filter((l) => l.status === 'ACTIVE');
  const activeLoanBalance = activeLoans.reduce((s, l) => s + Number(l.balance_outstanding_pkr), 0);
  // The same exposure the server checks the limit against: both books.
  const exposure = ledger ? ledger.closing_balance_pkr + katchiOutstanding + activeLoanBalance : null;
  const limitUsedPct =
    party.credit_limit_pkr && exposure != null ? Math.round((exposure / party.credit_limit_pkr) * 100) : null;
  // The ceiling reaches only holders of parties.credit_terms; everyone else gets the fact alone.
  const gateCaption = creditApproval?.approved
    ? creditApproval.max_outstanding_pkr != null
      ? `Gate pre-approval: up to ${formatMoney(creditApproval.max_outstanding_pkr)}`
      : 'Pre-approved at the gate'
    : null;
  const limitCaption =
    [limitUsedPct != null ? `${limitUsedPct}% used` : null, gateCaption].filter(Boolean).join(' · ') || undefined;

  return (
    <div>
      <PageHeader
        title={party.name}
        crumb={party.name}
        description={party.name_urdu ?? undefined}
        actions={
          <>
            {can(user, 'reports.financial') && (
              <Button asChild variant="outline">
                <Link href={`/reports/party-statement/${party.id}`}>Hisab</Link>
              </Button>
            )}
            {can(user, 'invoices.manage') && (
              <BillRentButton
                partyId={party.id}
                onBilled={() => {
                  refreshHeaderStats();
                  loadInvoices().catch(() => {});
                }}
              />
            )}
            <Button asChild variant="outline">
              <Link href={`/parties/${party.id}/edit`}>
                <Pencil className="h-4 w-4" aria-hidden />
                Edit
              </Link>
            </Button>
            {party.is_active && (
              <Button variant="outline" onClick={handleDeactivate} disabled={deactivate.isPending}>
                <UserX className="h-4 w-4" aria-hidden />
                Deactivate
              </Button>
            )}
          </>
        }
      />

      <div className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile
          size="compact"
          label="Outstanding"
          value={!canBilling || ledgerError ? '—' : exposure != null ? formatMoney(exposure) : '…'}
          tone={exposure != null && exposure > 0 && party.over_credit_limit ? 'negative' : 'default'}
        />
        <StatTile
          size="compact"
          label="Credit Limit"
          value={party.credit_limit_pkr ? formatMoney(party.credit_limit_pkr) : 'No limit'}
          caption={limitCaption}
          tone={party.over_credit_limit ? 'negative' : 'default'}
        />
        <StatTile
          size="compact"
          label="Active Peshgi"
          value={!canLoans || loansError ? '—' : formatMoney(activeLoanBalance)}
          caption={!canLoans || loansError ? undefined : `${activeLoans.length} active`}
        />
        <StatTile size="compact" label="Credit Terms" value={`${party.credit_terms_days} days`} />
      </div>

      {party.over_credit_limit && (
        <div className="mb-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
          Over credit limit — outstanding exceeds the {formatMoney(party.credit_limit_pkr)} limit set for this party.
        </div>
      )}

      <StandingCreditCard partyId={party.id} partyName={party.name} creditLimitPkr={party.credit_limit_pkr} />

      <Card className="mb-4">
        <CardHeader>
          <CardTitle className="text-sm">Party Information</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="divide-y">
            <Row label="Type" value={<StatusBadge status={party.party_type} />} />
            <Row label="Status" value={<StatusBadge status={party.is_active ? 'ACTIVE' : 'INACTIVE'} />} />
            <Row label="Phone" value={party.phone_primary} />
            {party.phone_secondary && <Row label="Phone (Alt)" value={party.phone_secondary} />}
            {party.cnic && <Row label="CNIC" value={party.cnic} />}
            {party.address && <Row label="Address" value={party.address} />}
            {party.parent_arhti_name && <Row label="Linked Arhti" value={party.parent_arhti_name} />}
            <Row label="Created" value={formatDate(party.created_at)} />
          </dl>
          {party.notes && (
            <div className="mt-3 border-t pt-3">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">Notes</p>
              <p className="mt-1 text-sm text-foreground">{party.notes}</p>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <Tabs value={activeTab} onValueChange={(t) => { setActiveTab(t); loadTab(t); }}>
          <div className="border-b px-2">
            <TabsList className="h-auto bg-transparent p-0">
              {visibleTabs.map((tab) => (
                <TabsTrigger
                  key={tab}
                  value={tab}
                  className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none"
                >
                  {tab}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          <div className="p-4">
            <TabsContent value="Active Lots" className="mt-0">
              {lots.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">No active lots for this party.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="h-8">
                      <TableHead>Lot #</TableHead>
                      <TableHead>Commodity</TableHead>
                      <TableHead className="text-right">Balance</TableHead>
                      <TableHead>Inbound</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {lots.map((lot) => (
                      <TableRow key={lot.id} className="h-7 cursor-pointer" onClick={() => router.push(`/lots/${lot.id}`)}>
                        <TableCell className="py-1 font-mono text-primary-700">{lot.lot_number}</TableCell>
                        <TableCell className="py-1">{lot.commodity_name ?? '—'}</TableCell>
                        <TableCell className="py-1 text-right tabular-nums">{formatCount(lot.current_balance_bags)}</TableCell>
                        <TableCell className="py-1">{formatDate(lot.inbound_date)}</TableCell>
                        <TableCell className="py-1">
                          <LotWithdrawAction lot={lot} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              <MoreRows shown={lots.length} total={totals.lots} href={`/lots?status=ACTIVE&party_id=${partyId}`} />
            </TabsContent>

            <TabsContent value="Invoices" className="mt-0">
              {invoices.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">No invoices for this party.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="h-8">
                      <TableHead>Invoice #</TableHead>
                      <TableHead>Lot</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead className="text-right">Balance</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {invoices.map((inv) => (
                      <TableRow key={inv.id} className="h-7 cursor-pointer" onClick={() => router.push(`/invoices/${inv.id}`)}>
                        <TableCell className="py-1 font-mono text-primary-700">{inv.invoice_number ?? 'Draft'}</TableCell>
                        <TableCell className="py-1 font-mono text-muted-foreground">{inv.lot_number}</TableCell>
                        <TableCell className="py-1">{formatDate(inv.invoice_date)}</TableCell>
                        <TableCell className="py-1 text-right tabular-nums">{inv.total_pkr.toLocaleString()}</TableCell>
                        <TableCell className="py-1 text-right tabular-nums font-medium">{inv.balance_due_pkr.toLocaleString()}</TableCell>
                        <TableCell className="py-1"><StatusBadge status={inv.status} /></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              <MoreRows shown={invoices.length} total={totals.invoices} href={`/invoices?party_id=${partyId}`} />
            </TabsContent>

            <TabsContent value="Payments" className="mt-0">
              <div className="mb-3 flex justify-end">
                <Button size="sm" onClick={() => setShowPay(true)}>
                  <Plus className="h-4 w-4" aria-hidden />
                  Record Payment
                </Button>
              </div>
              {payments.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">No payments recorded for this party.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow className="h-8">
                      <TableHead>Date</TableHead>
                      <TableHead>Method</TableHead>
                      <TableHead>Reference</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {payments.map((pay) => (
                      <TableRow key={pay.id} className="h-7 cursor-pointer" onClick={() => router.push(`/payments/${pay.id}`)}>
                        <TableCell className="py-1">{formatDate(pay.payment_date)}</TableCell>
                        <TableCell className="py-1">{pay.payment_method}</TableCell>
                        <TableCell className="py-1 font-mono text-muted-foreground">{pay.reference_number ?? '—'}</TableCell>
                        <TableCell className="py-1 text-right tabular-nums font-medium">{pay.amount_pkr.toLocaleString()}</TableCell>
                        <TableCell className="py-1"><StatusBadge status={pay.status} /></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              <MoreRows shown={payments.length} total={totals.payments} href={`/payments?party_id=${partyId}`} />
            </TabsContent>

            <TabsContent value="Ledger" className="mt-0">
              {ledgerError ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  You don&apos;t have permission to view this party&apos;s ledger.
                </p>
              ) : !ledger ? (
                <p className="py-6 text-center text-sm text-muted-foreground">Loading ledger…</p>
              ) : ledger.entries.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">No ledger entries for this party.</p>
              ) : (
                <>
                  <Table>
                    <TableHeader>
                      <TableRow className="h-8">
                        <TableHead>Date</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Description</TableHead>
                        <TableHead className="text-right">Debit</TableHead>
                        <TableHead className="text-right">Credit</TableHead>
                        <TableHead className="text-right">Balance</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {ledger.entries.map((e) => (
                        <TableRow key={e.id} className="h-7">
                          <TableCell className="py-1">{e.date}</TableCell>
                          <TableCell className="py-1"><StatusBadge status={e.type} tone={e.debit_pkr > 0 ? 'warning' : 'success'} /></TableCell>
                          <TableCell className="py-1">
                            {e.reference && <span className="mr-2 font-mono text-xs text-muted-foreground">{e.reference}</span>}
                            {e.description}
                          </TableCell>
                          <TableCell className="py-1 text-right tabular-nums">{e.debit_pkr > 0 ? e.debit_pkr.toLocaleString() : '—'}</TableCell>
                          <TableCell className="py-1 text-right tabular-nums">{e.credit_pkr > 0 ? e.credit_pkr.toLocaleString() : '—'}</TableCell>
                          <TableCell className="py-1 text-right tabular-nums font-medium">{e.balance_pkr.toLocaleString()}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  <div className="mt-3 flex flex-wrap justify-between gap-3 border-t pt-3 text-sm">
                    <span className="text-muted-foreground">Debits: <strong className="text-foreground">{formatMoney(ledger.total_debit_pkr)}</strong></span>
                    <span className="text-muted-foreground">Credits: <strong className="text-foreground">{formatMoney(ledger.total_credit_pkr)}</strong></span>
                    <span className={ledger.closing_balance_pkr > 0 ? 'font-semibold text-destructive' : 'font-semibold text-green-600'}>
                      Outstanding: {formatMoney(ledger.closing_balance_pkr)}
                    </span>
                    {activeLoanBalance > 0 && (
                      <span className="font-semibold text-destructive">
                        With peshgi: {formatMoney(ledger.closing_balance_pkr + activeLoanBalance)}
                      </span>
                    )}
                  </div>
                </>
              )}
            </TabsContent>

            <TabsContent value="Peshgi" className="mt-0">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  {loansError
                    ? "You don't have permission to view this party's peshgi loans."
                    : loans.length === 0
                      ? 'No peshgi loans yet.'
                      : `${activeLoans.length} active · ${loans.length} total`}
                </p>
                {canIssueLoan && (
                  <Button size="sm" onClick={() => setShowIssueLoan(true)}>
                    <Plus className="h-4 w-4" aria-hidden />
                    Issue Peshgi
                  </Button>
                )}
              </div>
              {loans.length > 0 && (
                <Table>
                  <TableHeader>
                    <TableRow className="h-8">
                      <TableHead>Loan No.</TableHead>
                      <TableHead>Issued</TableHead>
                      <TableHead className="text-right">Principal</TableHead>
                      <TableHead className="text-right">Balance</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {loans.map((l) => (
                      <TableRow key={l.id} className="h-7 cursor-pointer" onClick={() => router.push(`/loans/${l.id}`)}>
                        <TableCell className="py-1 font-mono">{l.loan_number}</TableCell>
                        <TableCell className="py-1">{formatDate(l.issue_date)}</TableCell>
                        <TableCell className="py-1 text-right tabular-nums">{Number(l.principal_pkr).toLocaleString()}</TableCell>
                        <TableCell className="py-1 text-right tabular-nums font-medium">{Number(l.balance_outstanding_pkr).toLocaleString()}</TableCell>
                        <TableCell className="py-1"><StatusBadge status={l.status} /></TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </TabsContent>
          </div>
        </Tabs>
      </Card>

      <RecordPaymentSheet
        open={showPay}
        onOpenChange={setShowPay}
        partyId={partyId}
        partyName={party.name}
        onSuccess={() => {
          setShowPay(false);
          refreshHeaderStats();
          refreshTransactionTabs();
        }}
      />
      <IssueLoanDialog
        open={showIssueLoan}
        onOpenChange={setShowIssueLoan}
        partyId={partyId}
        partyName={party.name}
        onSuccess={() => {
          setShowIssueLoan(false);
          refreshHeaderStats();
        }}
      />
    </div>
  );
}
