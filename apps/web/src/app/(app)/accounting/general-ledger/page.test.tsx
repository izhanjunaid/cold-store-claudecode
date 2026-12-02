import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiClient = vi.fn();
vi.mock('@/lib/api-client', () => ({
  apiClient: (...args: unknown[]) => apiClient(...args),
}));
vi.mock('@/stores/auth.store', () => ({
  useAuthStore: (selector?: (s: unknown) => unknown) => {
    const state = { user: { role: 'OWNER', permissions: [] } };
    return selector ? selector(state) : state;
  },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const downloadCsv = vi.fn();
vi.mock('@/components/data-table/export-csv', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/data-table/export-csv')>()),
  downloadCsv: (...args: unknown[]) => downloadCsv(...args),
}));

import GeneralLedgerPage from './page';

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <GeneralLedgerPage />
    </QueryClientProvider>,
  );
}

const line = (n: number) => ({
  date: '2026-06-01',
  entry_number: `JE-${n}`,
  entry_id: `e-${n}`,
  description: `Bill ${n}`,
  party_name: 'Akbar',
  lot_number: null,
  debit_pkr: 100,
  credit_pkr: 0,
  balance_pkr: 100 * n,
});
const ledger = (entries: ReturnType<typeof line>[], total: number) => ({
  account_code: '1110',
  account_name: 'Farmers receivable',
  opening_balance_pkr: 0,
  total_debit_pkr: 100 * total,
  total_credit_pkr: 0,
  closing_balance_pkr: 100 * total,
  total_lines: total,
  entries,
});

describe('General ledger screen (docs/32 Stage 10)', () => {
  beforeEach(() => {
    apiClient.mockReset();
    downloadCsv.mockReset();
    apiClient.mockImplementation(async (url: string) => {
      if (url.startsWith('/v1/facilities')) return { name: 'Test Store', settings: {} };
      if (url.startsWith('/v1/accounting/accounts')) return [{ account_code: '1110', account_name: 'Farmers receivable', account_type: 'DETAIL' }];
      // A paged request gets one page of a 1,200-line month; the export gets every line.
      if (url.includes('per_page=')) return ledger([line(1)], 1200);
      return ledger([line(1), line(2), line(3)], 3);
    });
  });
  const ledgerCalls = () => apiClient.mock.calls.map((c) => c[0] as string).filter((u) => u.includes('general-ledger'));

  it('asks for one page of lines and pages on', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText(/Showing 1–500 of 1,200/)).toBeTruthy());
    expect(ledgerCalls()[0]).toContain('page=1');
    expect(ledgerCalls()[0]).toContain('per_page=500');

    fireEvent.click(screen.getByLabelText('Next page'));
    await waitFor(() => expect(ledgerCalls().some((u) => u.includes('page=2&per_page=500'))).toBe(true));
  });

  it('exports every line in the range, not only the page on screen', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText(/Showing 1–500 of 1,200/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(downloadCsv).toHaveBeenCalledTimes(1));

    const exportCall = ledgerCalls().at(-1)!;
    expect(exportCall).not.toContain('per_page');
    const csv = downloadCsv.mock.calls[0]![1] as string;
    expect(csv).toContain('JE-1');
    expect(csv).toContain('JE-3');
  });
});
