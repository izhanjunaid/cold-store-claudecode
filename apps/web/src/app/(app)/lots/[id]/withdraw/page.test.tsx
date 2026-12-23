import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const LOT_ID = 'lot-1';
const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, back: vi.fn() }),
  useParams: () => ({ id: LOT_ID }),
  usePathname: () => `/lots/${LOT_ID}/withdraw`,
}));

const apiClient = vi.fn();
vi.mock('@/lib/api-client', () => ({
  apiClient: (...args: unknown[]) => apiClient(...args),
}));

let role = 'OWNER';
let permissions: string[] = [];
vi.mock('@/stores/auth.store', () => ({
  // Honour the selector so `useAuthStore((s) => s.user)` works.
  useAuthStore: (selector?: (s: unknown) => unknown) => {
    const state = { user: { role, permissions } };
    return selector ? selector(state) : state;
  },
}));

// "Today" is pinned per test where it matters, so the date checks don't depend on
// when (or in which time zone) the suite runs. null = the real localIsoDate().
let today: string | null = null;
vi.mock('@coldchain/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@coldchain/shared')>();
  return {
    ...actual,
    localIsoDate: (...args: Parameters<typeof actual.localIsoDate>) => today ?? actual.localIsoDate(...args),
  };
});

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import WithdrawPage from './page';
import { WithdrawForm } from '@/components/outbound/withdraw-form';

const OWNER_PARTY_ID = 'party-owner-1';
const BILLING_PARTY_ID = OWNER_PARTY_ID;
const LOT = {
  id: LOT_ID,
  lot_number: 'LOT-260101-0001',
  status: 'ACTIVE',
  owner_party_id: OWNER_PARTY_ID,
  owner_party_name: 'Farmer One',
  billing_party_id: BILLING_PARTY_ID,
  billing_party_name: 'Farmer One',
  commodity_name: 'POTATO',
  current_balance_bags: 40,
};
const OWNER_PARTY = { id: OWNER_PARTY_ID, name: 'Farmer One', party_type: 'FARMER', is_active: true };
const RECEIVING_PARTY = { id: 'party-2', name: 'Trader Two', party_type: 'TRADER', is_active: true };
const FACILITY = { id: 'fac-1', name: 'Test Facility', settings: { backdating_max_days: 3 } };
// Bags of the lot on withdrawals that have not left yet.
let booked = 0;
let billingParty = { id: BILLING_PARTY_ID, name: 'Farmer One', credit_limit_pkr: null as number | null, over_credit_limit: undefined as boolean | undefined };
// The gate's trucks inside (GET /v1/dispatch/trucks) and the owner's "Book only trucks inside the gate" switch.
let trucksInside: { vehicle_number: string }[] = [];
let bookOnlyInside = false;

function routeApiClient() {
  apiClient.mockImplementation((path: string, opts?: { method?: string; body?: unknown }) => {
    if (path === `/v1/lots/${LOT_ID}`) return Promise.resolve({ ...LOT, available_bags: LOT.current_balance_bags - booked });
    if (path === `/v1/parties/${BILLING_PARTY_ID}`) return Promise.resolve(billingParty);
    if (path.startsWith('/v1/parties?')) return Promise.resolve([OWNER_PARTY, RECEIVING_PARTY]);
    if (path === `/v1/lots/${LOT_ID}/placements`) return Promise.resolve(null);
    if (path === '/v1/dispatch/trucks') return Promise.resolve(trucksInside);
    if (path === '/v1/facilities/me') {
      return Promise.resolve({ ...FACILITY, settings: { ...FACILITY.settings, book_only_trucks_inside: bookOnlyInside } });
    }
    if (path === '/v1/outbound-events' && opts?.method === 'POST') {
      return Promise.resolve({ id: 'outbound-1' });
    }
    return Promise.resolve(null);
  });
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <WithdrawPage />
    </QueryClientProvider>,
  );
}

async function pickReceiver(name: RegExp) {
  fireEvent.click(await screen.findByTestId('combobox-receiving_party_id'));
  fireEvent.click(await screen.findByRole('option', { name }));
}

function fillVehicle(value = 'LHR-1234') {
  fireEvent.change(screen.getByLabelText(/^Vehicle number/), { target: { value } });
}

function fillQuantity(value = '40') {
  fireEvent.change(screen.getByLabelText(/^Quantity/), { target: { value } });
}

const posted = () =>
  apiClient.mock.calls.filter(([path, opts]) => path === '/v1/outbound-events' && opts?.method === 'POST');

beforeEach(() => {
  push.mockReset();
  apiClient.mockReset();
  role = 'OWNER';
  permissions = [];
  trucksInside = [];
  bookOnlyInside = false;
  booked = 0;
  today = null;
  billingParty = { id: BILLING_PARTY_ID, name: 'Farmer One', credit_limit_pkr: null, over_credit_limit: undefined };
  routeApiClient();
});

describe('WithdrawPage — searchable receiving party', () => {
  it('picks the receiving party via the searchable combobox and submits it', async () => {
    renderPage();
    await screen.findByText('LOT-260101-0001');

    await pickReceiver(/Farmer One/);
    fillQuantity();
    fillVehicle();

    fireEvent.click(screen.getByRole('button', { name: /create withdrawal/i }));

    await waitFor(() =>
      expect(apiClient).toHaveBeenCalledWith(
        '/v1/outbound-events',
        expect.objectContaining({
          method: 'POST',
          body: expect.objectContaining({ receiving_party_id: OWNER_PARTY_ID, vehicle_number: 'LHR-1234' }),
        }),
      ),
    );
    // The owner collecting their own goods is not a third-party release.
    expect(posted()[0]?.[1].body).not.toHaveProperty('third_party_release');
  }, 10_000);

  it('warns client-side when the outbound date exceeds the facility backdating window', async () => {
    renderPage();
    await screen.findByText('LOT-260101-0001');

    const dateInput = screen.getByLabelText(/^Outbound date/);
    fireEvent.change(dateInput, { target: { value: '2026-01-01' } });

    await waitFor(() => expect(screen.getByText(/backdated/i)).toBeInTheDocument());
    expect(screen.getByText(/manager approval/i)).toBeInTheDocument();
  });

  it('warns (non-blocking) when the billing party is over their credit limit', async () => {
    billingParty = { id: BILLING_PARTY_ID, name: 'Farmer One', credit_limit_pkr: 5000, over_credit_limit: true };
    renderPage();
    await screen.findByText('LOT-260101-0001');

    await waitFor(() => expect(screen.getByText(/over credit limit/i)).toBeInTheDocument());
    // Non-blocking: submit is still enabled.
    expect(screen.getByRole('button', { name: /create withdrawal/i })).not.toBeDisabled();
  });

  it('shows no credit warning when the billing party is within their limit', async () => {
    billingParty = { id: BILLING_PARTY_ID, name: 'Farmer One', credit_limit_pkr: 5000, over_credit_limit: false };
    renderPage();
    await screen.findByText('LOT-260101-0001');

    await waitFor(() => expect(apiClient).toHaveBeenCalledWith(`/v1/parties/${BILLING_PARTY_ID}`));
    expect(screen.queryByText(/over credit limit/i)).not.toBeInTheDocument();
  });
});

describe('WithdrawPage — how many', () => {
  const quantity = () => screen.getByLabelText(/^Quantity/);
  const book = () => fireEvent.submit(screen.getByRole('button', { name: /create withdrawal/i }).closest('form')!);

  it('starts empty, and a count below the balance is a part withdrawal', async () => {
    renderPage();
    await screen.findByText('LOT-260101-0001');
    expect(quantity()).toHaveValue(null);
    fillVehicle();

    book();
    expect(await screen.findByText('Enter the quantity to withdraw')).toBeInTheDocument();
    expect(posted()).toHaveLength(0);

    fillQuantity('15');
    book();
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]?.[1].body).toMatchObject({ withdrawal_type: 'PARTIAL', quantity_withdrawn_bags: 15 });
  });

  it('"All" takes everything left, which empties the lot', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /^All \(40/ }));
    expect(quantity()).toHaveValue(40);
    expect(screen.getByText(/the lot closes once it is dispatched/)).toBeInTheDocument();
    fillVehicle();
    book();
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]?.[1].body).toMatchObject({ withdrawal_type: 'FULL', quantity_withdrawn_bags: 40 });
  });

  it('bags on another withdrawal are not offered, and "All" is only what is free', async () => {
    booked = 10;
    renderPage();
    const all = await screen.findByRole('button', { name: /^All \(30/ });
    expect(screen.getByText(/10 bags already booked on other withdrawals/)).toBeInTheDocument();
    fillVehicle();

    fillQuantity('31');
    book();
    expect(await screen.findByText('Only 30 can be booked; 10 are on other withdrawals.')).toBeInTheDocument();
    expect(posted()).toHaveLength(0);

    // 30 of 40 leaves 10 on the lot, so it is a part withdrawal whatever the button is called.
    fireEvent.click(all);
    book();
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]?.[1].body).toMatchObject({ withdrawal_type: 'PARTIAL', quantity_withdrawn_bags: 30 });
  });
});

describe('WithdrawPage — outbound date', () => {
  it("defaults to the viewer's local today (localIsoDate), not the UTC date", async () => {
    today = '2026-03-15';
    renderPage();
    await screen.findByText('LOT-260101-0001');

    expect(screen.getByLabelText(/^Outbound date/)).toHaveValue('2026-03-15');
    expect(screen.queryByText(/future date/i)).not.toBeInTheDocument();
  });

  it('counts backdated days from calendar dates', async () => {
    today = '2026-03-15';
    renderPage();
    await screen.findByText('LOT-260101-0001');

    fireEvent.change(screen.getByLabelText(/^Outbound date/), { target: { value: '2026-03-10' } });
    expect(await screen.findByText(/Backdated 5 days/)).toBeInTheDocument();

    // Inside the 3-day window: no warning.
    fireEvent.change(screen.getByLabelText(/^Outbound date/), { target: { value: '2026-03-12' } });
    await waitFor(() => expect(screen.queryByText(/backdated/i)).not.toBeInTheDocument());
  });

  it('hints that a date after today needs a manager', async () => {
    today = '2026-03-15';
    renderPage();
    await screen.findByText('LOT-260101-0001');

    fireEvent.change(screen.getByLabelText(/^Outbound date/), { target: { value: '2026-03-16' } });
    expect(await screen.findByText('Future date — only a manager can save this.')).toBeInTheDocument();
    expect(screen.queryByText(/backdated/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^Outbound date/), { target: { value: '2026-03-15' } });
    await waitFor(() => expect(screen.queryByText(/future date/i)).not.toBeInTheDocument());
  });
});

describe('WithdrawPage — vehicle number', () => {
  it('is a required field and upper-cases the plate as typed', async () => {
    renderPage();
    await screen.findByText('LOT-260101-0001');

    const vehicle = screen.getByLabelText(/^Vehicle number/);
    expect(vehicle).toBeRequired();
    expect(vehicle).toHaveAttribute('name', 'vehicle_number');
    expect(vehicle).not.toHaveAttribute('placeholder', 'Optional');

    fireEvent.change(vehicle, { target: { value: 'lhr-1234' } });
    expect(vehicle).toHaveValue('LHR-1234');
    fillQuantity();

    fireEvent.click(screen.getByRole('button', { name: /create withdrawal/i }));
    await waitFor(() =>
      expect(apiClient).toHaveBeenCalledWith(
        '/v1/outbound-events',
        expect.objectContaining({ body: expect.objectContaining({ vehicle_number: 'LHR-1234' }) }),
      ),
    );
  });

  it('refuses to submit without a plate', async () => {
    renderPage();
    await screen.findByText('LOT-260101-0001');

    // Blank spaces get past the browser's `required` check; the form catches them.
    fillQuantity();
    fillVehicle('   ');
    fireEvent.click(screen.getByRole('button', { name: /create withdrawal/i }));

    expect(await screen.findByText("Enter the truck's number plate")).toBeInTheDocument();
    expect(posted()).toHaveLength(0);
  });
});

describe('WithdrawPage — third-party release', () => {
  it('offers the third-party box to a manager only when the receiver is not the owner, and sends it', async () => {
    role = 'MANAGER';
    renderPage();
    await screen.findByText('LOT-260101-0001');

    const box = () => screen.queryByRole('checkbox', { name: /third-party release/i });
    expect(box()).not.toBeInTheDocument();

    await pickReceiver(/Farmer One/);
    expect(box()).not.toBeInTheDocument();

    await pickReceiver(/Trader Two/);
    expect(box()).toBeInTheDocument();
    expect(screen.queryByText(/needs a manager/i)).not.toBeInTheDocument();
    fillQuantity();
    fillVehicle();

    // Unticked: blocked with a message.
    fireEvent.click(screen.getByRole('button', { name: /create withdrawal/i }));
    expect(await screen.findByText(/tick .*third-party release/i)).toBeInTheDocument();
    expect(posted()).toHaveLength(0);

    fireEvent.click(box()!);
    fireEvent.click(screen.getByRole('button', { name: /create withdrawal/i }));

    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]?.[1].body).toEqual(
      expect.objectContaining({ receiving_party_id: 'party-2', third_party_release: true }),
    );
  }, 10_000);

  it('tells a non-manager a manager is needed and does not submit', async () => {
    role = 'OPERATOR';
    renderPage();
    await screen.findByText('LOT-260101-0001');

    await pickReceiver(/Trader Two/);
    fillVehicle();

    expect(screen.getByText('Releasing to someone other than the owner needs a manager.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /third-party release/i })).not.toBeInTheDocument();

    const submit = screen.getByRole('button', { name: /create withdrawal/i });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    fireEvent.submit(submit.closest('form')!);
    await new Promise((r) => setTimeout(r, 50));
    expect(posted()).toHaveLength(0);
  }, 10_000);
});

describe('WithdrawForm opened from a truck (the dispatch desk’s "Add a lot")', () => {
  beforeEach(() => {
    apiClient.mockReset();
    routeApiClient();
  });

  it('books onto that truck: the plate is filled in and cannot be changed', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <WithdrawForm lotId={LOT_ID} variant="sheet" fixedPlate="LHR-2222" onCreated={vi.fn()} onCancel={vi.fn()} />
      </QueryClientProvider>,
    );
    const plate = await screen.findByLabelText(/Vehicle number/);
    expect(plate).toHaveValue('LHR-2222');
    expect(plate).toHaveAttribute('readonly');
  });
});

// C3 D2: the plate is checked against the trucks the gate has logged in. With the owner's "Book only
// trucks inside the gate" switch on, anyone below manager must pick one; with it off, a plate that matches
// none only draws a warning. The list is the dispatch desk's own (GET /v1/dispatch/trucks).
describe('WithdrawForm — the trucks inside the gate', () => {
  const INSIDE = [{ vehicle_number: 'LHR-1111' }, { vehicle_number: 'LHR-2222' }];
  const NOT_INSIDE_WARNING = 'No truck with this plate is inside. Check the plate.';
  const NOT_INSIDE_BLOCK = /Pick a truck that's inside, or ask a manager/;
  const submit = () => screen.getByRole('button', { name: /create withdrawal/i });
  const trucksFetched = () => apiClient.mock.calls.filter(([p]) => p === '/v1/dispatch/trucks');

  beforeEach(() => {
    apiClient.mockReset();
    role = 'OPERATOR'; // the munshi
    permissions = ['outbound.record'];
    trucksInside = INSIDE;
    routeApiClient();
  });

  it('lists the trucks inside, and tapping one fills the plate', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'LHR-2222' }));
    expect(screen.getByLabelText(/^Vehicle number/)).toHaveValue('LHR-2222');
    expect(screen.queryByText(NOT_INSIDE_WARNING)).not.toBeInTheDocument();
  });

  it('warns, without blocking, when no truck with the plate is inside', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'LHR-1111' });
    fillVehicle('LHR-9999');
    expect(await screen.findByText(NOT_INSIDE_WARNING)).toBeInTheDocument();
    expect(submit()).toBeEnabled();
  });

  it('matches a truck however the plate is typed', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'LHR-1111' });
    fillVehicle('lhr 1111');
    expect(screen.queryByText(NOT_INSIDE_WARNING)).not.toBeInTheDocument();
  });

  it('with the switch on, a munshi cannot book a plate that is not inside — until they pick a truck', async () => {
    bookOnlyInside = true;
    renderPage();
    await screen.findByRole('button', { name: 'LHR-1111' });
    fillVehicle('LHR-9999');
    expect(await screen.findByText(NOT_INSIDE_BLOCK)).toBeInTheDocument();
    expect(submit()).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'LHR-1111' }));
    await waitFor(() => expect(submit()).toBeEnabled());
    expect(screen.queryByText(NOT_INSIDE_BLOCK)).not.toBeInTheDocument();
  });

  it('with the switch on, a manager can still type any plate and book it', async () => {
    bookOnlyInside = true;
    role = 'MANAGER';
    renderPage();
    await screen.findByRole('button', { name: 'LHR-1111' });
    fillVehicle('LHR-9999');
    expect(await screen.findByText(NOT_INSIDE_WARNING)).toBeInTheDocument();
    expect(screen.queryByText(NOT_INSIDE_BLOCK)).not.toBeInTheDocument();
    expect(submit()).toBeEnabled();

    fillQuantity();
    fireEvent.click(submit());
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]?.[1].body).toMatchObject({ vehicle_number: 'LHR-9999' });
  });

  it('without the permission to see the trucks, there is no list, no warning, and nothing is asked', async () => {
    permissions = [];
    renderPage();
    await screen.findByText('LOT-260101-0001');
    fillVehicle('LHR-9999');
    expect(screen.queryByRole('button', { name: 'LHR-1111' })).not.toBeInTheDocument();
    expect(screen.queryByText(NOT_INSIDE_WARNING)).not.toBeInTheDocument();
    expect(trucksFetched()).toHaveLength(0);
  });

  it("the desk's own list is used as handed in: the form does not ask for the trucks again", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <WithdrawForm lotId={LOT_ID} variant="sheet" plateSuggestions={['LHR-3333']} onCreated={vi.fn()} onCancel={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('button', { name: 'LHR-3333' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'LHR-1111' })).not.toBeInTheDocument();
    expect(trucksFetched()).toHaveLength(0);
  });

  it('takes a plate of up to 30 characters', async () => {
    renderPage();
    await screen.findByText('LOT-260101-0001');
    const plate = 'LHR-1234567890-ABCDEFGHIJ-5678';
    fillVehicle(plate);
    expect(screen.getByLabelText(/^Vehicle number/)).toHaveValue(plate);
  });
});
