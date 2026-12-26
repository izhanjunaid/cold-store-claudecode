import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useParams: () => ({ partyId: 'party-1' }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/reports/party-statement/party-1',
}));

const LEDGER = {
  party_name: 'Farmer One',
  opening_balance_pkr: 0,
  total_debit_pkr: 0,
  total_credit_pkr: 0,
  closing_balance_pkr: 0,
  entries: [],
};
const apiClient = vi.fn();
vi.mock('@/lib/api-client', () => ({ apiClient: (...args: unknown[]) => apiClient(...args) }));

vi.mock('@/stores/auth.store', () => ({
  useAuthStore: (selector?: (s: unknown) => unknown) => {
    const state = { user: { role: 'ACCOUNTANT', permissions: ['reports.financial'] } };
    return selector ? selector(state) : state;
  },
}));

// The picker has its own queries and tests.
vi.mock('@/components/party/party-picker', () => ({ PartyPicker: () => null }));

const toastError = vi.fn();
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn() } }));

import PartyStatementDetailPage from './page';

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <PartyStatementDetailPage />
    </QueryClientProvider>,
  );
}

describe('Party statement — Download PDF', () => {
  const tab = { location: { href: '' }, close: vi.fn() };

  beforeEach(() => {
    apiClient.mockReset();
    apiClient.mockResolvedValue(LEDGER);
    toastError.mockReset();
    tab.location.href = '';
    tab.close.mockReset();
    localStorage.setItem('access_token', 'token');
    localStorage.setItem('facility_id', 'facility');
    URL.createObjectURL = vi.fn(() => 'blob:statement');
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.restoreAllMocks());

  async function clickDownload() {
    const button = await screen.findByRole('button', { name: 'Download PDF' });
    await waitFor(() => expect(button).toBeEnabled()); // enabled once the statement has loaded
    fireEvent.click(button);
  }

  it('opens its tab at once, and fills it with the statement', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    let arrive!: (r: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise<Response>((r) => (arrive = r)));
    renderPage();
    await clickDownload();

    expect(open).toHaveBeenCalledTimes(1); // before the PDF is back
    expect(String(fetchSpy.mock.calls[0]![0])).toMatch(/\/v1\/reports\/party-statement\/party-1\?.*format=pdf/);
    arrive({ ok: true, blob: async () => new Blob(['%PDF']) } as Response);
    await waitFor(() => expect(tab.location.href).toBe('blob:statement'));
  });

  it('a refused PDF shows an error and opens nothing: an error body is no statement', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: false, status: 500 } as Response);
    renderPage();
    await clickDownload();

    await waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/Could not open the party statement \(500\)/)));
    expect(tab.close).toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1); // the waiting tab only, never the error as a PDF
  });
});

describe('Party statement — hisab today', () => {
  beforeEach(() => apiClient.mockReset());

  it('shows the goods in store, their rent, the advance and what clears the client today', async () => {
    apiClient.mockResolvedValue({
      ...LEDGER,
      total_owed_pkr: 12000,
      hisab: {
        as_of: '2026-12-24',
        goods: [{
          lot_id: 'lot-1', lot_number: 'LOT-77', marka: 'HA', owner_party_name: 'Farmer One',
          commodity_name: 'POTATO', bags: 340, since: '2026-11-01', rent_pkr: 27200,
        }],
        later_dated_pkr: 0, unbilled_rent_pkr: 27200, draft_bills_pkr: 0, advance_held_pkr: 5000, settle_today_pkr: 34200,
      },
    });
    renderPage();
    const hisab = await screen.findByRole('region', { name: 'Hisab today' });
    expect(hisab).toHaveTextContent('LOT-77');
    expect(hisab).toHaveTextContent('340');
    expect(hisab).toHaveTextContent(/Rent to today, not billed yet\D*27,200/);
    expect(hisab).toHaveTextContent(/Less advance held\D*5,000/);
    expect(hisab).toHaveTextContent(/To settle today\D*34,200/);
    // Nothing waiting to be finalised, so no line for it.
    expect(hisab).not.toHaveTextContent('Bills not finalised');
    expect(hisab).not.toHaveTextContent('dated later');
  });

  it('says "In credit" when the store holds more than the client owes', async () => {
    apiClient.mockResolvedValue({
      ...LEDGER,
      hisab: { as_of: '2026-12-24', goods: [], later_dated_pkr: 12000, unbilled_rent_pkr: 0, draft_bills_pkr: 0, advance_held_pkr: 20000, settle_today_pkr: -8000 },
    });
    renderPage();
    const hisab = await screen.findByRole('region', { name: 'Hisab today' });
    expect(hisab).toHaveTextContent(/In credit todayRs\s?8,000/);
    expect(hisab).toHaveTextContent(/Bills and receipts dated later\D*12,000/);
    expect(hisab).not.toHaveTextContent('To settle today');
  });

  it('shows no hisab on a statement that ends before today', async () => {
    apiClient.mockResolvedValue({ ...LEDGER, hisab: null });
    renderPage();
    await screen.findByText(/Farmer One/, { selector: 'h1' });
    expect(screen.queryByRole('region', { name: 'Hisab today' })).toBeNull();
  });
});
