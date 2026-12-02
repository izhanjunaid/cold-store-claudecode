'use client';

import { useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { apiClient } from '@/lib/api-client';
import { parseCsv } from '@/lib/csv';
import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

type Kind = 'parties' | 'stock' | 'peshgi';
interface RowResult {
  row: number;
  status: 'created' | 'would create' | 'kept' | 'error';
  message?: string;
}
interface ImportResult {
  dry_run: boolean;
  counts: { created: number; would_create: number; kept: number; errors: number };
  rows: RowResult[];
}

const KINDS: { kind: Kind; title: string; intro: string; columns: string }[] = [
  {
    kind: 'parties',
    title: 'Clients',
    intro:
      'One row per client. Type is farmer, trader, arhti, buyer or other. A farmer can name his arhti by name or phone; arhtis are taken first. A client whose phone is already in the store is left as he is.',
    columns: 'name,type,phone,name_urdu,arhti,credit_limit_pkr,cnic',
  },
  {
    kind: 'stock',
    title: 'Stock already in the rooms',
    intro:
      'One row per lot, from your own receipts. Owner is the client’s phone, or his name if no one else has it. Goods, room and rent plan must already be set up. Rent already paid per unit for the stay is not billed again. A receipt number already imported is left as it is.',
    columns: 'receipt_no,owner,goods,quantity,arrival_date,room,rate_plan,marka,rent_paid_per_unit',
  },
  {
    kind: 'peshgi',
    title: 'Peshgi still owed',
    intro:
      'One row per peshgi (advance) not yet repaid: what is still owed, not what was first lent. Lots are the old receipt numbers of imported stock it was lent against, separated by ";". Each becomes a peshgi that can be repaid or written off; it is not taken from today’s cash.',
    columns: 'reference,client,amount_pkr,issue_date,lots,note',
  },
];

const STATUS_WORD: Record<RowResult['status'], string> = {
  created: 'Added',
  'would create': 'Will be added',
  kept: 'Already there',
  error: 'Problem',
};

function ImportCard({ kind, title, intro, columns }: (typeof KINDS)[number]) {
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function read(file: File | undefined) {
    setResult(null);
    if (!file) return;
    setFileName(file.name);
    setRows(parseCsv(await file.text()));
  }

  async function send(dryRun: boolean) {
    setBusy(true);
    try {
      const r = await apiClient<ImportResult>(`/v1/setup/import/${kind}`, { method: 'POST', body: { dry_run: dryRun, rows } });
      setResult(r);
      if (!dryRun) toast.success(`${title}: ${r.counts.created} added, ${r.counts.kept} already there, ${r.counts.errors} with a problem`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'The file could not be imported');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">{intro}</p>
        <p className="text-xs">
          Columns, in the first line of the file: <code className="rounded bg-muted px-1">{columns}</code>
        </p>
        <input
          type="file"
          accept=".csv,text/csv"
          aria-label={`${title} file`}
          onChange={(e) => read(e.target.files?.[0])}
          className="block text-sm"
        />
        {fileName && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground">
              {fileName}: {rows.length} rows
            </span>
            <Button size="sm" variant="outline" disabled={busy || rows.length === 0} onClick={() => send(true)}>
              Check the file
            </Button>
            <Button size="sm" disabled={busy || rows.length === 0 || !result?.dry_run} onClick={() => send(false)}>
              Import
            </Button>
          </div>
        )}
        {result && (
          <div className="space-y-2" data-testid={`import-result-${kind}`}>
            <p className="font-medium">
              {result.dry_run
                ? `Checked: ${result.counts.would_create} will be added, ${result.counts.kept} already there, ${result.counts.errors} with a problem. Nothing was written.`
                : `Imported: ${result.counts.created} added, ${result.counts.kept} already there, ${result.counts.errors} with a problem.`}
            </p>
            {result.rows.some((r) => r.status === 'error') && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Row</TableHead>
                    <TableHead>Result</TableHead>
                    <TableHead>Why</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {result.rows
                    .filter((r) => r.status === 'error')
                    .map((r) => (
                      <TableRow key={r.row}>
                        <TableCell className="tabular-nums">{r.row}</TableCell>
                        <TableCell>{STATUS_WORD[r.status]}</TableCell>
                        <TableCell>{r.message}</TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function ImportPage() {
  return (
    <div className="max-w-3xl space-y-5">
      <PageHeader
        title="Bring in your old records"
        description="Clients first, then the stock in your rooms, then peshgi still owed. Check each file before importing it; the same file imported twice adds nothing."
      />
      {KINDS.map((k) => (
        <ImportCard key={k.kind} {...k} />
      ))}
      <p className="text-xs text-muted-foreground">
        What clients owe you from before, and your cash and bank balances, go in once under{' '}
        <Link href="/accounting/opening-balances" className="underline">
          Accounting → Opening balances
        </Link>
        .
      </p>
    </div>
  );
}
