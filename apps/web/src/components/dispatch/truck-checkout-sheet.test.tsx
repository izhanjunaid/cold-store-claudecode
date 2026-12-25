import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { localIsoDate } from '@coldchain/shared';

const apiClient = vi.fn();
vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>();
  return { ...actual, apiClient: (...a: unknown[]) => apiClient(...a) };
});
import { ApiError } from '@/lib/api-client';

let permissions: string[] = ['outbound.record', 'outbound.finalize', 'invoices.manage', 'payments.record'];
vi.mock('@/stores/auth.store', () => ({
  useAuthStore: (selector?: (s: unknown) => unknown) => {
    const state = { user: { role: 'MANAGER', permissions } };
    return selector ? selector(state) : state;
  },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));

import { TruckCheckoutSheet } from './truck-checkout-sheet';

// The first test also pays for the sheet's module warm-up: 4.2 s of the default 5 s on a loaded box.
vi.setConfig({ testTimeout: 15_000 });

const bill = (id: string, party: { id: string; name: string }, storage: number, service = 0) => ({
  outbound_id: id,
  dispatch_note_number: `DN-${id}`,
  lot_number: `LOT-${id}`,
  billing_party: party,
  book_type: 'PACCI',
  quantity_withdrawn_bags: 10,
  outbound_weight_kg: 195,
  period_start: '2026-04-10',
  period_end: '2026-10-27',
  storage_line: { description: 'Seasonal storage', quantity: 10, unit_price_pkr: storage / 10, amount_pkr: storage, days: 200 },
  service_lines: service ? [{ service_charge_id: `svc-${id}`, description: 'Loading', quantity: 10, unit_price_pkr: service / 10, amount_pkr: service }] : [],
  sub_total_pkr: storage + service,
  gst_rate: 0,
  gst_amount_pkr: 0,
  total_pkr: storage + service,
});
const A = { id: 'pa', name: 'Haji Sahib' };
const B = { id: 'pb', name: 'Bashir' };

let preview: any;

// The load slip's tab: opened on the click, before the checkout answers (docs/28 D8).
const tab = { location: { href: '' }, close: vi.fn() };
let openSpy: MockInstance<typeof window.open>;
const posts = () => apiClient.mock.calls.filter(([, o]) => o?.method === 'POST');

function renderSheet(onDone = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TruckCheckoutSheet open onOpenChange={vi.fn()} passId="pass-1" onDone={onDone} />
    </QueryClientProvider>,
  );
  return onDone;
}

beforeEach(() => {
  apiClient.mockReset();
  tab.close.mockReset();
  openSpy = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
  permissions = ['outbound.record', 'outbound.finalize', 'invoices.manage', 'payments.record'];
  preview = {
    gate_pass_id: 'pass-1',
    pass_number: 'GP-1',
    vehicle_number: 'LHR-2222',
    lines: [bill('1', A, 1000, 60), bill('2', A, 500), bill('3', B, 300)],
    not_ready: [],
    groups: [
      { billing_party: A, book_type: 'PACCI', outbound_ids: ['1', '2'], total_pkr: 1560, credit_available: false },
      { billing_party: B, book_type: 'PACCI', outbound_ids: ['3'], total_pkr: 300, credit_available: true },
    ],
    total_pkr: 1860,
    solo: { allowed: true },
  };
  apiClient.mockImplementation((path: string, opts?: { method?: string }) =>
    Promise.resolve(
      opts?.method === 'POST'
        ? { gate_pass_id: 'pass-1', lines: [], payments: [{ id: 'r1', receipt_number: 'RCP-1', billing_party_id: 'pa', book_type: 'PACCI', amount_pkr: 1560 }] }
        : preview,
    ),
  );
});

afterEach(() => openSpy.mockRestore());

describe('TruckCheckoutSheet — a party’s advance', () => {
  it('pays that party’s bills only; the other party pays as before', async () => {
    preview.groups[0].khata = { owed_pkr: 0, peshgi_pkr: 0, advance_pkr: 5_000 };
    preview.groups[1].khata = { owed_pkr: 700, peshgi_pkr: 0, advance_pkr: 100 };
    renderSheet();
    const [first, second] = await screen.findAllByRole('checkbox', { name: /Pay from their advance/ });
    fireEvent.click(first!);
    fireEvent.click(second!);
    // The button names what is left to collect: 300 less the advance of 100.
    expect(screen.getByRole('button', { name: /Check out truck .*200/ })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /Check out truck/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect((posts()[0]![1] as { body: { payments: unknown[] } }).body.payments).toEqual([
      { billing_party_id: 'pa', book_type: 'PACCI', mode: 'CASH', advance_pkr: 1_560 },
      { billing_party_id: 'pb', book_type: 'PACCI', mode: 'CASH', advance_pkr: 100 },
    ]);
  });

  it('says so on the button when advances cover the whole truck', async () => {
    preview.groups[0].khata = { owed_pkr: 0, peshgi_pkr: 0, advance_pkr: 5_000 };
    preview.groups[1].khata = { owed_pkr: 0, peshgi_pkr: 0, advance_pkr: 5_000 };
    renderSheet();
    for (const box of await screen.findAllByRole('checkbox', { name: /Pay from their advance/ })) fireEvent.click(box);
    expect(screen.getByRole('button', { name: 'Check out truck, paid from advance' })).toBeEnabled();
  });
});

describe('TruckCheckoutSheet — the load slip tab (docs/28 D8)', () => {
  const base = () => apiClient.getMockImplementation()!;
  const checkOut = async () => {
    await screen.findByText('Bashir', { selector: '[data-group-party]' }); // priced: the button is live
    fireEvent.click(screen.getByRole('button', { name: /Check out truck/ }));
  };

  it('opens the tab on the click, before the checkout answers, and hands it on with the result', async () => {
    const impl = base();
    const RESULT = { gate_pass_id: 'pass-1', lines: [], payments: [] };
    let answer!: (r: unknown) => void;
    apiClient.mockImplementation((path: string, opts?: { method?: string }) =>
      opts?.method === 'POST' ? new Promise((r) => (answer = r)) : impl(path, opts),
    );
    const onDone = renderSheet();
    await checkOut();

    expect(openSpy).toHaveBeenCalledTimes(1); // the POST has not answered yet
    answer(RESULT);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(RESULT, tab));
    expect(tab.close).not.toHaveBeenCalled();
  });

  it.each([
    ['a refusal', new ApiError('A manager must finish this truck', { code: 'DISPATCH_NEEDS_MANAGER', status: 403 })],
    ['a changed load', new ApiError('The truck\'s load changed', { code: 'TRUCK_LOAD_CHANGED', status: 409 })],
    ['a bill that moved', new ApiError('The bill moved', { code: 'DISPATCH_TOTAL_CHANGED', status: 409 })],
    ['a network failure', new Error('offline')],
  ])('closes the tab it opened after %s', async (_name, failure) => {
    const impl = base();
    apiClient.mockImplementation((path: string, opts?: { method?: string }) =>
      opts?.method === 'POST' ? Promise.reject(failure) : impl(path, opts),
    );
    const onDone = renderSheet();
    await checkOut();

    await screen.findByRole('alert');
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });

  // The truck was checked out already (a retry, or someone else): the sheet only points to the truck
  // card's Load slip. Filling the tab would print a second slip, so the tab is closed.
  it('a truck already checked out closes the tab and prints nothing', async () => {
    const impl = base();
    apiClient.mockImplementation((path: string, opts?: { method?: string }) =>
      opts?.method === 'POST'
        ? Promise.reject(new ApiError('Already checked out', { code: 'OUTBOUND_ALREADY_FINALIZED', status: 409 }))
        : impl(path, opts),
    );
    const onDone = renderSheet();
    await checkOut();

    await waitFor(() => expect(tab.close).toHaveBeenCalledTimes(1));
    expect(onDone).not.toHaveBeenCalled();
  });
});

describe('TruckCheckoutSheet', () => {
  it('one payment row per paying party, and the request carries every line at its reviewed total', async () => {
    const onDone = renderSheet();
    const groupB = (await screen.findByText('Bashir', { selector: '[data-group-party]' })).closest('[data-group]') as HTMLElement;
    fireEvent.click(within(groupB).getByRole('button', { name: 'On credit' }));
    fireEvent.click(screen.getByRole('button', { name: /Check out truck/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![0]).toBe('/v1/dispatch/trucks/pass-1/dispatch-and-collect');
    expect(posts()[0]![1].body).toEqual({
      lines: [
        { outbound_id: '1', expected_total_pkr: 1060 },
        { outbound_id: '2', expected_total_pkr: 500 },
        { outbound_id: '3', expected_total_pkr: 300 },
      ],
      payments: [
        { billing_party_id: 'pa', book_type: 'PACCI', mode: 'CASH' },
        { billing_party_id: 'pb', book_type: 'PACCI', mode: 'CREDIT' },
      ],
    });
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it('a manager may leave a charge off one bill: that line is sent without it, at its new total', async () => {
    renderSheet();
    fireEvent.click(await screen.findByLabelText(/Loading/));
    expect(screen.getByRole('button', { name: /Check out truck/ })).toHaveTextContent('1,800');
    fireEvent.click(screen.getByRole('button', { name: /Check out truck/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1].body.lines[0]).toEqual({ outbound_id: '1', expected_total_pkr: 1000, skip_service_charge_ids: ['svc-1'] });
  });

  it('the munshi alone: no charge can be left off, and credit only where the party\'s approval covers it', async () => {
    permissions = ['outbound.record'];
    renderSheet();
    expect(await screen.findByLabelText(/Loading/)).toBeDisabled();
    const groupA = screen.getByText('Haji Sahib', { selector: '[data-group-party]' }).closest('[data-group]') as HTMLElement;
    const groupB = screen.getByText('Bashir', { selector: '[data-group-party]' }).closest('[data-group]') as HTMLElement;
    expect(within(groupA).getByRole('button', { name: 'On credit' })).toBeDisabled();
    expect(within(groupA).getByRole('button', { name: 'Cheque' })).toBeDisabled();
    expect(within(groupB).getByRole('button', { name: 'On credit' })).toBeEnabled();
  });

  it('a truck held by a lot marked disputed cannot be checked out, and says which (never "weigh")', async () => {
    preview = { ...preview, not_ready: ['DN-9'] };
    renderSheet();
    const held = await screen.findByText(/DN-9/);
    expect(held.textContent).not.toMatch(/weigh/i);
    expect(screen.getByRole('button', { name: /Check out truck/ })).toBeDisabled();
  });

  // Weight is optional (docs/27); a charge priced per ton is the one thing that needs a weight.
  it('a per-ton charge with no weight blocks the truck until a manager leaves it off', async () => {
    const perTon = { service_charge_id: 'svc-ton', description: 'Weighbridge', quantity: 0, unit_price_pkr: 500, amount_pkr: 0, needs_weight: true };
    preview = { ...preview, lines: [{ ...bill('1', A, 1000, 60), service_lines: [perTon] }, bill('2', A, 500), bill('3', B, 300)] };
    renderSheet();
    const notice = await screen.findByText(/charged per ton/);
    expect(notice).toHaveTextContent('DN-1');
    expect(notice).toHaveTextContent('Weighbridge');
    expect(screen.getByRole('button', { name: /Check out truck/ })).toBeDisabled();

    fireEvent.click(screen.getByLabelText(/Weighbridge/));
    expect(screen.queryByText(/charged per ton/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Check out truck/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1].body.lines[0]).toEqual({ outbound_id: '1', expected_total_pkr: 1000, skip_service_charge_ids: ['svc-ton'] });
  });

  it("a line dated before today is marked: it may be an earlier visit's booking", async () => {
    const today = localIsoDate();
    preview = {
      ...preview,
      lines: [
        { ...bill('1', A, 1000, 60), period_end: today },
        { ...bill('2', A, 500), period_end: '2026-01-05' },
        { ...bill('3', B, 300), period_end: today },
      ],
    };
    renderSheet();
    await screen.findByText('Bashir', { selector: '[data-group-party]' });
    const marked = screen.getAllByText(/dated/i);
    expect(marked).toHaveLength(1);
    expect(marked[0]!.closest('[data-line]')).toHaveTextContent('DN-2');
  });

  it('when the truck changed meanwhile it shows why and prices it again', async () => {
    apiClient.mockImplementation((path: string, opts?: { method?: string }) =>
      opts?.method === 'POST'
        ? Promise.reject(new ApiError('The truck\'s load changed since it was reviewed — review it again', { code: 'TRUCK_LOAD_CHANGED', status: 409 }))
        : Promise.resolve(preview),
    );
    renderSheet();
    await screen.findByText('Bashir', { selector: '[data-group-party]' }); // priced: the button is live
    fireEvent.click(screen.getByRole('button', { name: /Check out truck/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/load changed/);
    await waitFor(() => expect(apiClient.mock.calls.filter(([p, o]) => String(p).endsWith('/checkout-preview') && !o).length).toBeGreaterThan(1));
  });
});

describe('TruckCheckoutSheet — calling a manager (docs/28 O6)', () => {
  const asks = () => apiClient.mock.calls.filter(([path]) => path === '/v1/dispatch/ask-manager');
  beforeEach(() => {
    permissions = ['outbound.record'];
  });

  it('the call sends every line of the truck', async () => {
    renderSheet();
    await screen.findByText('Bashir', { selector: '[data-group-party]' });
    // Party A's approval doesn't cover its bills: credit is a call. A loading charge could be left off.
    expect(screen.getByRole('button', { name: 'Credit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Leave a charge off' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cheque or transfer' }));
    await waitFor(() => expect(asks()).toHaveLength(1));
    expect(asks()[0]![1]).toMatchObject({ method: 'POST', body: { outbound_ids: ['1', '2', '3'], ask_code: 'CHEQUE_OR_TRANSFER' } });
  });

  it('a truck the munshi may not finish gets one Call a manager button', async () => {
    preview = { ...preview, solo: { allowed: false, reason: 'DN-2: a withdrawal not dated today is a manager decision', reason_code: 'NOT_TODAY' } };
    renderSheet();
    fireEvent.click(await screen.findByRole('button', { name: 'Call a manager' }));
    await waitFor(() => expect(asks()).toHaveLength(1));
    expect(asks()[0]![1].body).toEqual({ outbound_ids: ['1', '2', '3'], ask_code: 'CALLED' });
  });
});

// A manager allows what the munshi asked for, for the day (docs/28 O8-O11): a payment mode or credit is a
// (party, book) group's, leaving a charge off is a line's.
describe('TruckCheckoutSheet — what a manager allowed', () => {
  const groupOf = (name: string) => screen.getByText(name, { selector: '[data-group-party]' }).closest('[data-group]') as HTMLElement;
  const allowedGroup = (over: Record<string, unknown>) => ({
    ...preview.groups[0],
    ...over,
  });
  beforeEach(() => {
    permissions = ['outbound.record'];
  });

  it('an allowed cheque opens Cheque, Bank transfer and Mobile wallet for that party only, with the note saying who allowed it', async () => {
    preview = {
      ...preview,
      groups: [allowedGroup({ allows: ['CHEQUE_OR_TRANSFER'], allowed_by_name: 'Shahid Iqbal' }), preview.groups[1]],
    };
    renderSheet();
    await screen.findByText('Haji Sahib', { selector: '[data-group-party]' });
    for (const name of ['Cash', 'Bank transfer', 'Cheque', 'Mobile wallet']) expect(within(groupOf('Haji Sahib')).getByRole('button', { name })).toBeEnabled();
    expect(within(groupOf('Bashir')).getByRole('button', { name: 'Cheque' })).toBeDisabled();
    expect(screen.getByText(/Shahid Iqbal allowed/)).toBeInTheDocument();
    // Not a call any more for what is allowed everywhere it is needed... Bashir's group still lacks it:
    expect(screen.getByRole('button', { name: 'Cheque or transfer' })).toBeInTheDocument();
  });

  it('with every group allowed a cheque, the call for it goes away, and the cheque is sent', async () => {
    preview = {
      ...preview,
      groups: preview.groups.map((g: Record<string, unknown>) => ({ ...g, allows: ['CHEQUE_OR_TRANSFER'], allowed_by_name: 'Shahid Iqbal' })),
    };
    renderSheet();
    await screen.findByText('Haji Sahib', { selector: '[data-group-party]' });
    expect(screen.queryByRole('button', { name: 'Cheque or transfer' })).not.toBeInTheDocument();
    fireEvent.click(within(groupOf('Haji Sahib')).getByRole('button', { name: 'Cheque' }));
    fireEvent.change(screen.getByLabelText('Cheque number — Haji Sahib'), { target: { value: 'MCB-77' } });
    fireEvent.change(screen.getByLabelText('Cheque date — Haji Sahib'), { target: { value: '2026-11-12' } });
    fireEvent.click(screen.getByRole('button', { name: /Check out truck/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1].body.payments[0]).toEqual({
      billing_party_id: 'pa',
      book_type: 'PACCI',
      mode: 'CHEQUE',
      reference_number: 'MCB-77',
      cheque_date: '2026-11-12',
    });
  });

  it("an allowed charge is a line's: its toggle opens, the other line's stays shut", async () => {
    preview = {
      ...preview,
      lines: [
        { ...preview.lines[0], allows: ['LEAVE_CHARGE_OFF'], allowed_by_name: 'Shahid Iqbal' },
        bill('4', A, 800, 40),
        preview.lines[1],
        preview.lines[2],
      ],
      groups: [{ ...preview.groups[0], outbound_ids: ['1', '2', '4'] }, preview.groups[1]],
    };
    renderSheet();
    const toggles = await screen.findAllByLabelText(/Loading/);
    expect(toggles).toHaveLength(2);
    expect(toggles[0]).toBeEnabled();
    expect(toggles[1]).toBeDisabled();
    fireEvent.click(toggles[0]!);
    fireEvent.click(screen.getByRole('button', { name: /Check out truck/ }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]![1].body.lines[0]).toEqual({ outbound_id: '1', expected_total_pkr: 1000, skip_service_charge_ids: ['svc-1'] });
  });

  it('allowed credit shows as available for that party, with no Credit call needed', async () => {
    preview = {
      ...preview,
      groups: [allowedGroup({ credit_available: true, allows: ['CREDIT'], allowed_by_name: 'Shahid Iqbal' }), preview.groups[1]],
    };
    renderSheet();
    await screen.findByText('Haji Sahib', { selector: '[data-group-party]' });
    expect(within(groupOf('Haji Sahib')).getByRole('button', { name: 'On credit' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Credit' })).not.toBeInTheDocument();
  });
});
