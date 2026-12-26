import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const OB = 'ob-1';

const apiClient = vi.fn();
vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>();
  return { ...actual, apiClient: (...args: unknown[]) => apiClient(...args) };
});
import { ApiError } from '@/lib/api-client';

let role = 'MANAGER';
let permissions: string[] = ['outbound.finalize', 'invoices.manage', 'payments.record'];
vi.mock('@/stores/auth.store', () => ({
  // Honour the selector so `useAuthStore((s) => s.user)` works.
  useAuthStore: (selector?: (s: unknown) => unknown) => {
    const state = { user: { role, permissions } };
    return selector ? selector(state) : state;
  },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
import { toast } from 'sonner';

import { CheckoutSheet } from './checkout-sheet';

const PREVIEW = {
  outbound_id: OB,
  dispatch_note_number: 'DN-260101-0001',
  lot_number: 'LOT-260101-0001',
  billing_party: { id: 'p1', name: 'Haji Sahib' },
  book_type: 'PACCI',
  quantity_withdrawn_bags: 100,
  outbound_weight_kg: 1950,
  period_start: '2026-04-10',
  period_end: '2026-09-01',
  storage_line: { description: 'Storage (Seasonal) — 100 bags × Rs.50', quantity: 100, unit_price_pkr: 50, amount_pkr: 5000, days: 144 },
  service_lines: [
    { service_charge_id: 'sc1', description: 'Loading', quantity: 100, unit_price_pkr: 2, amount_pkr: 200 },
  ],
  sub_total_pkr: 5200,
  gst_rate: 0,
  gst_amount_pkr: 0,
  total_pkr: 5200,
};

const RESULT = {
  outbound: { id: OB, dispatch_note_number: 'DN-260101-0001' },
  invoice: { id: 'inv-1', invoice_number: 'INV-202609-0001', total_pkr: 5200 },
  payment: { id: 'pay-1', receipt_number: 'RCP-202609-0001' },
};

function renderSheet(onDone = vi.fn(), onOpenChange = vi.fn(), lotId?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <CheckoutSheet open onOpenChange={onOpenChange} outboundId={OB} lotId={lotId} onDone={onDone} />
    </QueryClientProvider>,
  );
  return { onDone, onOpenChange };
}

let placements: { rack_id: string; rack_name: string; bags: number }[] = [];

const posts = () => apiClient.mock.calls.filter(([, opts]) => opts?.method === 'POST');

// The dispatch note's tab: opened on the click, before the checkout answers (docs/28 D8).
const tab = { location: { href: '' }, close: vi.fn() };
let openSpy: MockInstance<typeof window.open>;

beforeEach(() => {
  apiClient.mockReset();
  tab.close.mockReset();
  openSpy = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
  role = 'MANAGER';
  permissions = ['outbound.finalize', 'invoices.manage', 'payments.record'];
  placements = [];
  apiClient.mockImplementation((path: string, opts?: { method?: string }) => {
    if (opts?.method === 'POST') return Promise.resolve(RESULT);
    if (path.endsWith('/checkout-preview')) return Promise.resolve(PREVIEW);
    if (path.endsWith('/placements')) {
      return Promise.resolve({ lot_id: 'lot-1', chamber_id: 'c1', chamber_name: 'Room 1', current_balance_bags: 300, placements, unplaced_bags: 0 });
    }
    return Promise.resolve(null);
  });
});

afterEach(() => openSpy.mockRestore());

describe('CheckoutSheet — the client’s khata', () => {
  const withKhata = (khata: Record<string, number>) => {
    const impl = apiClient.getMockImplementation()!;
    apiClient.mockImplementation((path: string, opts?: { method?: string }) =>
      path.endsWith('/checkout-preview') ? Promise.resolve({ ...PREVIEW, khata }) : impl(path, opts),
    );
  };
  const tick = async () => fireEvent.click(await screen.findByRole('checkbox', { name: /Pay from their advance/ }));
  const sent = () => (posts()[0]![1] as { body: { payment: unknown } }).body.payment;

  it('shows the old balance, and collects only what the advance leaves', async () => {
    withKhata({ owed_pkr: 12_000, peshgi_pkr: 2_000, advance_pkr: 1_200 });
    renderSheet();
    expect(await screen.findByText('Already owed before today’s bill')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dispatch & Collect .*5,200/ })).toBeEnabled(); // not used unless ticked
    await tick();
    fireEvent.click(screen.getByRole('button', { name: /Dispatch & Collect .*4,000/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(sent()).toEqual({ mode: 'CASH', advance_pkr: 1_200 });
  });

  it('an advance that covers the bill asks for no payment, whatever mode was picked before', async () => {
    withKhata({ owed_pkr: 0, peshgi_pkr: 0, advance_pkr: 9_000 });
    renderSheet();
    fireEvent.click(await screen.findByRole('button', { name: 'Cheque' }));
    await tick();
    expect(screen.queryByRole('button', { name: 'Cheque' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dispatch, paid from advance' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(sent()).toEqual({ mode: 'CASH', advance_pkr: 5_200 });
  });

  it('shows no khata when the server sends none', async () => {
    renderSheet();
    await screen.findByText(/Storage \(Seasonal\)/);
    expect(screen.queryByText(/Already owed/)).not.toBeInTheDocument();
  });
});

describe('CheckoutSheet — the dispatch note tab (docs/28 D8)', () => {
  const base = () => apiClient.getMockImplementation()!;
  const finish = async () => {
    await screen.findByText(/Storage \(Seasonal\)/);
    fireEvent.click(screen.getByRole('button', { name: /Dispatch & Collect/ }));
  };

  it('opens the tab on the click, before the checkout answers, and hands it on with the result', async () => {
    const impl = base();
    let answer!: (r: unknown) => void;
    apiClient.mockImplementation((path: string, opts?: { method?: string }) =>
      opts?.method === 'POST' ? new Promise((r) => (answer = r)) : impl(path, opts),
    );
    const { onDone } = renderSheet();
    await finish();

    expect(openSpy).toHaveBeenCalledTimes(1); // the POST has not answered yet
    answer(RESULT);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(RESULT, tab));
    expect(tab.close).not.toHaveBeenCalled();
  });

  it.each([
    ['a refusal', new ApiError('A manager must finish this truck', { code: 'DISPATCH_NEEDS_MANAGER', status: 403 })],
    ['a bill that moved', new ApiError('The bill is now Rs 5,400.00', { code: 'DISPATCH_TOTAL_CHANGED', status: 409 })],
    ['a network failure', new Error('offline')],
  ])('closes the tab it opened after %s', async (_name, failure) => {
    const impl = base();
    apiClient.mockImplementation((path: string, opts?: { method?: string }) =>
      opts?.method === 'POST' ? Promise.reject(failure) : impl(path, opts),
    );
    const { onDone } = renderSheet();
    await finish();

    await screen.findByRole('alert');
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('CheckoutSheet', () => {
  it('shows the bill as priced and a button that names the amount', async () => {
    renderSheet();
    expect(await screen.findByText(/Storage \(Seasonal\)/)).toBeInTheDocument();
    expect(screen.getByText('Loading')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dispatch & Collect Rs\s?5,200/ })).toBeEnabled();
  });

  it('sends the total it showed, cash by default, and hands the result back', async () => {
    const { onDone, onOpenChange } = renderSheet();
    await screen.findByText(/Storage \(Seasonal\)/); // the bill has loaded, so the button is live
    fireEvent.click(screen.getByRole('button', { name: /Dispatch & Collect/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![0]).toBe(`/v1/outbound-events/${OB}/dispatch-and-collect`);
    expect(posts()[0]![1].body).toEqual({ expected_total_pkr: 5200, payment: { mode: 'CASH' } });
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(RESULT, tab));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  // Weight is optional (docs/27); a charge priced per ton is the one thing that needs a weight.
  it('a per-ton charge with no weight blocks the checkout until a manager leaves it off', async () => {
    const perTon = { service_charge_id: 'sc-ton', description: 'Weighbridge', quantity: 0, unit_price_pkr: 500, amount_pkr: 0, needs_weight: true };
    apiClient.mockImplementation((path: string, opts?: { method?: string }) => {
      if (opts?.method === 'POST') return Promise.resolve(RESULT);
      if (path.endsWith('/checkout-preview')) return Promise.resolve({ ...PREVIEW, service_lines: [...PREVIEW.service_lines, perTon] });
      return Promise.resolve(null);
    });
    renderSheet();
    const notice = await screen.findByText(/charged per ton/);
    expect(notice).toHaveTextContent('DN-260101-0001');
    expect(notice).toHaveTextContent('Weighbridge');
    expect(screen.getByRole('button', { name: /Dispatch & Collect/ })).toBeDisabled();

    fireEvent.click(screen.getByLabelText(/Weighbridge/));
    expect(screen.queryByText(/charged per ton/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Dispatch & Collect/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1].body).toEqual({ expected_total_pkr: 5200, skip_service_charge_ids: ['sc-ton'], payment: { mode: 'CASH' } });
  });

  it('does not price the bill again once the truck is dispatched (that read would be refused)', async () => {
    const { onDone } = renderSheet();
    await screen.findByText(/Storage \(Seasonal\)/);
    const priced = () => apiClient.mock.calls.filter(([p]) => String(p).endsWith('/checkout-preview')).length;
    expect(priced()).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: /Dispatch & Collect/ }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(priced()).toBe(1);
  });

  it('leaving a pre-added charge off changes the total it sends, and says which one was left off', async () => {
    renderSheet();
    fireEvent.click(await screen.findByLabelText(/Loading/));
    const button = await screen.findByRole('button', { name: /Dispatch & Collect Rs\s?5,000/ });
    fireEvent.click(button);
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1].body).toEqual({
      expected_total_pkr: 5000,
      skip_service_charge_ids: ['sc1'],
      payment: { mode: 'CASH' },
    });
  });

  it('on credit it collects nothing', async () => {
    renderSheet();
    fireEvent.click(await screen.findByRole('button', { name: 'On credit' }));
    fireEvent.click(screen.getByRole('button', { name: /Dispatch on credit/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1].body.payment).toEqual({ mode: 'CREDIT' });
  });

  it('a cheque needs its date, a transfer its reference, before the button works', async () => {
    renderSheet();
    fireEvent.click(await screen.findByRole('button', { name: 'Cheque' }));
    const go = screen.getByRole('button', { name: /Dispatch & Collect/ });
    expect(go).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Cheque date/), { target: { value: '2026-09-10' } });
    expect(go).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Bank transfer' }));
    expect(screen.getByRole('button', { name: /Dispatch & Collect/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Transfer reference/), { target: { value: 'HBL-1' } });
    fireEvent.click(screen.getByRole('button', { name: /Dispatch & Collect/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1].body.payment).toEqual({ mode: 'BANK_TRANSFER', reference_number: 'HBL-1' });
  });

  it('when the bill changed meanwhile, shows the refusal and prices the bill again', async () => {
    apiClient.mockImplementation((path: string, opts?: { method?: string }) => {
      if (opts?.method === 'POST') {
        return Promise.reject(new ApiError('The bill is now Rs 5,400.00, not the Rs 5,200.00 shown', { code: 'DISPATCH_TOTAL_CHANGED', status: 409 }));
      }
      return Promise.resolve(PREVIEW);
    });
    renderSheet();
    await screen.findByText(/Storage \(Seasonal\)/);
    fireEvent.click(screen.getByRole('button', { name: /Dispatch & Collect/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/The bill is now Rs 5,400/);
    const priced = () => apiClient.mock.calls.filter(([p]) => String(p).endsWith('/checkout-preview')).length;
    await waitFor(() => expect(priced()).toBeGreaterThanOrEqual(2));
  });

  describe('picked from which racks', () => {
    beforeEach(() => {
      placements = [
        { rack_id: 'r1', rack_name: 'Rack A', bags: 250 },
        { rack_id: 'r2', rack_name: 'Rack B', bags: 50 },
      ];
    });

    it('sends the racks the bags came off, and only those', async () => {
      renderSheet(vi.fn(), vi.fn(), 'lot-1');
      fireEvent.change(await screen.findByLabelText('Quantity picked from Rack A'), { target: { value: '60' } });
      fireEvent.change(screen.getByLabelText('Quantity picked from Rack B'), { target: { value: '40' } });
      fireEvent.click(screen.getByRole('button', { name: /Dispatch & Collect/ }));
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]![1].body.picked_from).toEqual([
        { rack_id: 'r1', bags: 60 },
        { rack_id: 'r2', bags: 40 },
      ]);
    });

    it('left blank, sends no picks at all (the server trims the fullest racks)', async () => {
      renderSheet(vi.fn(), vi.fn(), 'lot-1');
      await screen.findByLabelText('Quantity picked from Rack A');
      fireEvent.click(await screen.findByRole('button', { name: /Dispatch & Collect/ }));
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]![1].body).not.toHaveProperty('picked_from');
    });

    it('more bags picked than withdrawn is refused before anything is sent', async () => {
      renderSheet(vi.fn(), vi.fn(), 'lot-1');
      fireEvent.change(await screen.findByLabelText('Quantity picked from Rack A'), { target: { value: '101' } });
      expect(await screen.findByRole('alert')).toHaveTextContent(/exceed the withdrawn quantity \(100\)/);
      expect(screen.getByRole('button', { name: /Dispatch & Collect/ })).toBeDisabled();
    });

    it('a lot with no rack placements shows no rack section', async () => {
      placements = [];
      renderSheet(vi.fn(), vi.fn(), 'lot-1');
      await screen.findByText(/Storage \(Seasonal\)/);
      expect(screen.queryByText(/Picked from/)).not.toBeInTheDocument();
    });
  });

  it('without the manager keys it cannot dispatch, and says why', async () => {
    role = 'OPERATOR';
    permissions = ['outbound.record'];
    renderSheet();
    expect(await screen.findByText(/needs a manager/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Dispatch/ })).toBeDisabled();
  });

  describe('one-person dispatch (the owner’s solo switch)', () => {
    const soloPreview = (solo: unknown) => {
      apiClient.mockImplementation((path: string, opts?: { method?: string }) => {
        if (opts?.method === 'POST') return Promise.resolve(RESULT);
        if (path.endsWith('/checkout-preview')) return Promise.resolve({ ...PREVIEW, solo });
        return Promise.resolve(null);
      });
    };
    beforeEach(() => {
      role = 'OPERATOR';
      permissions = ['outbound.record'];
    });

    it('the munshi takes cash in full: only Cash is offered, charges are fixed, and the body says so', async () => {
      soloPreview({ allowed: true, credit_available: false });
      renderSheet();
      expect(await screen.findByText(/finish this truck yourself/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Cash' })).toBeEnabled();
      for (const name of ['Bank transfer', 'Cheque', 'Mobile wallet', 'On credit']) {
        expect(screen.getByRole('button', { name })).toBeDisabled();
      }
      expect(screen.getByLabelText(/Loading/)).toBeDisabled();
      expect(screen.getByText(/On credit is not offered/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Dispatch & Collect Rs\s?5,200/ }));
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]![1].body).toEqual({ expected_total_pkr: 5200, payment: { mode: 'CASH' } });
    });

    it('credit appears only when the party’s approval covers this bill', async () => {
      soloPreview({ allowed: true, credit_available: true });
      renderSheet();
      fireEvent.click(await screen.findByRole('button', { name: 'On credit' }));
      fireEvent.click(screen.getByRole('button', { name: /Dispatch on credit/ }));
      await waitFor(() => expect(posts()).toHaveLength(1));
      expect(posts()[0]![1].body.payment).toEqual({ mode: 'CREDIT' });
    });

    it('when the switch is off, or the bill is KATCHI, it says why a manager is needed and cannot dispatch', async () => {
      soloPreview({ allowed: false, reason: 'the owner has not switched on one-person dispatch', credit_available: false });
      renderSheet();
      expect(await screen.findByText(/needs a manager — the owner has not switched on one-person dispatch/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Dispatch/ })).toBeDisabled();
    });
  });

  it('without payments.record it can still go on credit, and cash is not offered', async () => {
    permissions = ['outbound.finalize', 'invoices.manage'];
    renderSheet();
    expect(await screen.findByRole('button', { name: 'Cash' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Dispatch on credit/ })).toBeEnabled();
  });
});

// The munshi calls a manager and says what the buyer wants (docs/28 O6): the withdrawal goes to the
// top of the managers' waiting list. A call opens no paper and dispatches nothing.
describe('CheckoutSheet — calling a manager (docs/28 O6)', () => {
  const ASK = '/v1/dispatch/ask-manager';
  const asks = () => apiClient.mock.calls.filter(([path]) => path === ASK);
  const withPreview = (solo: unknown, over: Record<string, unknown> = {}, onPost?: () => Promise<unknown>) =>
    apiClient.mockImplementation((path: string, opts?: { method?: string }) => {
      if (path === ASK) return Promise.resolve({ asked: 1, asked_at: '2026-11-08T09:05:00.000Z' });
      if (opts?.method === 'POST') return onPost ? onPost() : Promise.resolve(RESULT);
      if (path.endsWith('/checkout-preview')) return Promise.resolve({ ...PREVIEW, ...over, solo });
      return Promise.resolve(null);
    });
  beforeEach(() => {
    role = 'OPERATOR';
    permissions = ['outbound.record'];
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
  });

  it('a munshi on one-person dispatch can call a manager for a cheque buyer', async () => {
    withPreview({ allowed: true, credit_available: false });
    const { onOpenChange, onDone } = renderSheet();
    expect(await screen.findByRole('button', { name: 'Credit' })).toBeInTheDocument(); // credit isn't offered here
    expect(screen.getByRole('button', { name: 'Leave a charge off' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cheque or transfer' }));
    await waitFor(() => expect(asks()).toHaveLength(1));
    expect(asks()[0]![1]).toMatchObject({ method: 'POST', body: { outbound_ids: [OB], ask_code: 'CHEQUE_OR_TRANSFER' } });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Sent to the managers’ list'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onDone).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('Credit is offered as a call only when the sheet can’t give credit; no charge, no "leave a charge off"', async () => {
    withPreview({ allowed: true, credit_available: true }, { service_lines: [] });
    renderSheet();
    await screen.findByRole('button', { name: 'Cheque or transfer' });
    expect(screen.queryByRole('button', { name: 'Credit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Leave a charge off' })).toBeNull();
  });

  it('a blocked munshi gets one Call a manager button', async () => {
    withPreview({ allowed: false, reason: 'a KATCHI-book bill is a manager decision', reason_code: 'KATCHI', credit_available: false });
    renderSheet();
    fireEvent.click(await screen.findByRole('button', { name: 'Call a manager' }));
    await waitFor(() => expect(asks()).toHaveLength(1));
    expect(asks()[0]![1].body).toEqual({ outbound_ids: [OB], ask_code: 'CALLED' });
    expect(screen.queryByRole('button', { name: 'Cheque or transfer' })).toBeNull();
  });

  it('a manager sees no call buttons', async () => {
    role = 'MANAGER';
    permissions = ['outbound.finalize', 'invoices.manage', 'payments.record'];
    withPreview({ allowed: false, reason: 'the owner has not switched on one-person dispatch', reason_code: 'SOLO_OFF', credit_available: false });
    renderSheet();
    await screen.findByRole('button', { name: /Dispatch & Collect/ });
    expect(screen.queryByRole('button', { name: /Call a manager|Cheque or transfer/ })).toBeNull();
  });

  it('a refused checkout offers a call with the matching ask', async () => {
    // What apiFetch throws: `details` is the whole error body, the reason code inside it.
    const refusal = new ApiError('A manager must finish this truck: this bill would take the party past its approved credit', {
      code: 'DISPATCH_NEEDS_MANAGER',
      status: 403,
      details: { code: 'DISPATCH_NEEDS_MANAGER', message: 'A manager must finish this truck', details: { reason_code: 'OVER_CREDIT_CEILING' } },
    });
    withPreview({ allowed: true, credit_available: true }, {}, () => Promise.reject(refusal));
    renderSheet();
    fireEvent.click(await screen.findByRole('button', { name: 'On credit' }));
    fireEvent.click(screen.getByRole('button', { name: /Dispatch on credit/ }));
    const alert = await screen.findByRole('alert');
    fireEvent.click(within(alert).getByRole('button', { name: 'Credit' }));
    await waitFor(() => expect(asks()).toHaveLength(1));
    expect(asks()[0]![1].body).toEqual({ outbound_ids: [OB], ask_code: 'CREDIT' });
  });

  it('a failed call says why and keeps the sheet open', async () => {
    withPreview({ allowed: true, credit_available: false });
    apiClient.mockImplementation((path: string) => {
      if (path === ASK) return Promise.reject(new ApiError('Nothing here is waiting for a manager', { code: 'OUTBOUND_NOT_WAITING', status: 409 }));
      return Promise.resolve(path.endsWith('/checkout-preview') ? { ...PREVIEW, solo: { allowed: true, credit_available: false } } : null);
    });
    const { onOpenChange } = renderSheet();
    fireEvent.click(await screen.findByRole('button', { name: 'Cheque or transfer' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Nothing here is waiting for a manager'));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});

// A manager allows what the munshi asked for, for the day (docs/28 O8-O11): the sheet opens exactly that up.
describe('CheckoutSheet — what a manager allowed', () => {
  const withSolo = (solo: Record<string, unknown>) =>
    apiClient.mockImplementation((path: string, opts?: { method?: string }) => {
      if (opts?.method === 'POST') return Promise.resolve(RESULT);
      if (path.endsWith('/checkout-preview')) return Promise.resolve({ ...PREVIEW, solo: { credit_available: false, ...solo } });
      return Promise.resolve(null);
    });
  const allowed = (allows: string[], over: Record<string, unknown> = {}) => ({
    allowed: true,
    allows,
    allowed_by_name: 'Shahid Iqbal',
    allowed_at: new Date().toISOString(),
    ...over,
  });
  beforeEach(() => {
    role = 'OPERATOR';
    permissions = ['outbound.record'];
  });

  it('an allowed cheque: cheque, transfer and wallet are offered, the note says who allowed it, and the cheque goes in the body', async () => {
    withSolo(allowed(['CHEQUE_OR_TRANSFER']));
    renderSheet();
    expect(await screen.findByText(/Shahid Iqbal allowed cheque or transfer/)).toBeInTheDocument();
    for (const name of ['Cash', 'Bank transfer', 'Cheque', 'Mobile wallet']) expect(screen.getByRole('button', { name })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'On credit' })).toBeDisabled();
    // What is allowed is no longer a call.
    expect(screen.queryByRole('button', { name: 'Cheque or transfer' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cheque' }));
    fireEvent.change(screen.getByLabelText('Cheque number'), { target: { value: 'MCB-0042' } });
    fireEvent.change(screen.getByLabelText('Cheque date'), { target: { value: '2026-11-12' } });
    fireEvent.click(screen.getByRole('button', { name: /Dispatch & Collect Rs\s?5,200/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1].body).toEqual({
      expected_total_pkr: 5200,
      payment: { mode: 'CHEQUE', reference_number: 'MCB-0042', cheque_date: '2026-11-12' },
    });
  });

  it('an allowed credit: On credit is offered with no "not offered" note, and it is not a call any more', async () => {
    withSolo(allowed(['CREDIT'], { credit_available: true }));
    renderSheet();
    expect(await screen.findByText(/Shahid Iqbal allowed credit on this bill/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'On credit' })).toBeEnabled();
    expect(screen.queryByText(/On credit is not offered/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Credit' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'On credit' }));
    fireEvent.click(screen.getByRole('button', { name: /Dispatch on credit/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1].body.payment).toEqual({ mode: 'CREDIT' });
  });

  it('allowed leaving a charge off: the charge toggles open, the body names what was left off', async () => {
    withSolo(allowed(['LEAVE_CHARGE_OFF']));
    renderSheet();
    const loading = await screen.findByLabelText(/Loading/);
    expect(loading).toBeEnabled();
    fireEvent.click(loading);
    fireEvent.click(screen.getByRole('button', { name: /Dispatch & Collect Rs\s?5,000/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1].body).toEqual({ expected_total_pkr: 5000, skip_service_charge_ids: ['sc1'], payment: { mode: 'CASH' } });
    expect(screen.queryByRole('button', { name: 'Leave a charge off' })).not.toBeInTheDocument();
  });

  it('what is not allowed is still a call, and still locked', async () => {
    withSolo(allowed(['CHEQUE_OR_TRANSFER']));
    renderSheet();
    await screen.findByText(/Shahid Iqbal allowed cheque or transfer/);
    expect(screen.getByRole('button', { name: 'Credit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Leave a charge off' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Loading/)).toBeDisabled();
  });

  it('nothing allowed: the sheet is as it was (cash, calls for the rest)', async () => {
    withSolo({ allowed: true, allows: [], allowed_by_name: null, allowed_at: null });
    renderSheet();
    await screen.findByText(/finish this truck yourself/i);
    expect(screen.queryByText(/allowed/)).not.toBeInTheDocument();
    for (const name of ['Bank transfer', 'Cheque', 'Mobile wallet']) expect(screen.getByRole('button', { name })).toBeDisabled();
  });
});
