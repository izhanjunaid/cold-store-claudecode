import { localIsoDate } from '@coldchain/shared';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, back: vi.fn() }),
  usePathname: () => '/lots/new',
}));

const apiClient = vi.fn();
vi.mock('@/lib/api-client', () => ({
  apiClient: (...args: unknown[]) => apiClient(...args),
  ApiError: class ApiError extends Error {},
}));

let permissions: string[] = [];
vi.mock('@/stores/auth.store', () => ({
  // Honour the selector so `useAuthStore((s) => s.user)` works.
  useAuthStore: (selector?: (s: unknown) => unknown) => {
    const state = { user: { role: 'OPERATOR', permissions } };
    return selector ? selector(state) : state;
  },
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import LotCreatePage from './page';

const PARTY = { id: 'party-1', name: 'Farmer One', party_type: 'FARMER' };
const COMMODITY = { id: 'commodity-1', name: 'POTATO' };
const CHAMBER = {
  id: 'chamber-1',
  name: 'Room A',
  commodity_restriction_id: null,
  max_capacity_bags: 1000,
  current_occupancy_bags: 0,
  available_capacity_bags: 1000,
};
const ONION = { id: 'commodity-2', name: 'ONION' };
let chamber: Omit<typeof CHAMBER, 'commodity_restriction_id'> & { commodity_restriction_id: string | null } = CHAMBER;
const RATE_PLAN = { id: 'rate-1', name: 'Monthly', commodity_id: null, rate_type: 'MONTHLY_PER_BAG', rate_amount_pkr: 100 };
const FACILITY = {
  id: 'fac-1',
  name: 'Test Facility',
  settings: { weight_dispute_threshold_kg: 5, chamber_capacity_warning_pct: 90, backdating_max_days: 3 } as Record<string, unknown>,
};
let facility = FACILITY;
// The gate's trucks inside (GET /v1/dispatch/trucks), read only by users who hold `outbound.record`.
let trucksInside: { vehicle_number: string }[] = [];

function routeApiClient() {
  apiClient.mockImplementation((path: string, opts?: { method?: string; body?: unknown }) => {
    if (path === '/v1/dispatch/trucks') return Promise.resolve(trucksInside);
    if (path.startsWith('/v1/parties')) return Promise.resolve([PARTY]);
    if (path.startsWith('/v1/commodities')) return Promise.resolve([COMMODITY, ONION]);
    if (path.startsWith('/v1/varieties')) return Promise.resolve([]);
    if (path.startsWith('/v1/chambers') && !opts?.method) return Promise.resolve([chamber]);
    if (path.startsWith('/v1/rate-plans')) return Promise.resolve([RATE_PLAN]);
    if (path.startsWith('/v1/facilities/me')) return Promise.resolve(facility);
    if (path === '/v1/lots' && opts?.method === 'POST') {
      return Promise.resolve({ id: 'lot-1', lot_number: 'LOT-260101-0001' });
    }
    return Promise.resolve(null);
  });
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <LotCreatePage />
    </QueryClientProvider>,
  );
}

async function pickCombobox(testId: string, optionText: string) {
  fireEvent.click(await screen.findByTestId(testId));
  fireEvent.click(await screen.findByText(optionText));
}

async function fillRequiredFields({ weight = true }: { weight?: boolean } = {}) {
  await pickCombobox('combobox-owner_party_id', 'Farmer One');
  await pickCombobox('combobox-commodity_id', COMMODITY.name);
  await pickCombobox('combobox-chamber_id', CHAMBER.name);
  await pickCombobox('combobox-rate_plan_id', RATE_PLAN.name);
  fireEvent.change(screen.getByLabelText(/^Quantity/), { target: { value: '10' } });
  if (weight) fireEvent.change(screen.getByLabelText(/^Accepted weight/), { target: { value: '200' } });
  fireEvent.change(screen.getByLabelText(/^Inbound date/), { target: { value: '2026-01-15' } });
}

const postedLot = () =>
  (apiClient.mock.calls.find(([p, o]) => p === '/v1/lots' && (o as { method?: string })?.method === 'POST')![1] as { body: Record<string, unknown> })
    .body;

describe('LotCreatePage — Save & New', () => {
  beforeEach(() => {
    push.mockReset();
    apiClient.mockReset();
    facility = FACILITY;
    routeApiClient();
  });

  it('creates the lot, does not navigate, and resets the form keeping sticky fields', async () => {
    renderPage();
    await fillRequiredFields();

    fireEvent.click(screen.getByRole('button', { name: /save & new/i }));

    await waitFor(() =>
      expect(apiClient).toHaveBeenCalledWith(
        '/v1/lots',
        expect.objectContaining({
          method: 'POST',
          body: expect.objectContaining({
            owner_party_id: 'party-1',
            commodity_id: 'commodity-1',
            chamber_id: 'chamber-1',
            rate_plan_id: 'rate-1',
            quantity_bags: 10,
            accepted_weight_kg: 200,
            inbound_date: '2026-01-15',
          }),
        }),
      ),
    );

    // Doesn't navigate away like the default submit does.
    expect(push).not.toHaveBeenCalled();

    // Sticky fields (date, room, commodity, rate plan) survive the reset.
    await waitFor(() => expect(screen.getByTestId('combobox-commodity_id')).toHaveTextContent(COMMODITY.name));
    expect(screen.getByTestId('combobox-chamber_id')).toHaveTextContent(CHAMBER.name);
    expect(screen.getByTestId('combobox-rate_plan_id')).toHaveTextContent(RATE_PLAN.name);
    expect(screen.getByLabelText(/^Inbound date/)).toHaveValue('2026-01-15');

    // Everything else clears for the next truck.
    expect(screen.getByTestId('combobox-owner_party_id')).toHaveTextContent(/select party/i);
    expect(screen.getByLabelText(/^Quantity/)).toHaveValue(null);
    expect(screen.getByLabelText(/^Accepted weight/)).toHaveValue(null);
  }, 10_000); // Radix combobox popover + 6 reference-data fetches run past the 5s default in CI.

  it('"Next lot, same truck" keeps the truck, the day, the owner and the room, and clears the goods (docs/31 S-3)', async () => {
    renderPage();
    await fillRequiredFields();
    fireEvent.change(screen.getByLabelText(/^Vehicle number/), { target: { value: 'LEA-1234' } });

    fireEvent.click(screen.getByRole('button', { name: /next lot, same truck/i }));

    await waitFor(() =>
      expect(apiClient).toHaveBeenCalledWith('/v1/lots', expect.objectContaining({ method: 'POST' })),
    );
    expect(push).not.toHaveBeenCalled();

    await waitFor(() => expect(screen.getByTestId('combobox-owner_party_id')).not.toHaveTextContent(/select party/i));
    expect(screen.getByTestId('combobox-chamber_id')).toHaveTextContent(CHAMBER.name);
    expect(screen.getByLabelText(/^Inbound date/)).toHaveValue('2026-01-15');
    expect((screen.getByLabelText(/^Vehicle number/) as HTMLInputElement).value).toMatch(/LEA/);
    // The goods change from lot to lot on a mixed truck.
    expect(screen.getByTestId('combobox-commodity_id')).not.toHaveTextContent(COMMODITY.name);
    expect(screen.getByLabelText(/^Quantity/)).toHaveValue(null);
  }, 10_000);

  // The button keeps the room; choosing the next goods used to throw it away again.
  it.each([
    ['stays when it takes any goods', null, true],
    ['is cleared when it is kept for other goods', COMMODITY.id, false],
  ])('after "Next lot, same truck", choosing the goods: the room %s', async (_name, restriction, kept) => {
    chamber = { ...CHAMBER, commodity_restriction_id: restriction };
    try {
      renderPage();
      await fillRequiredFields();
      fireEvent.click(screen.getByRole('button', { name: /next lot, same truck/i }));
      await waitFor(() => expect(screen.getByTestId('combobox-commodity_id')).not.toHaveTextContent(COMMODITY.name));

      await pickCombobox('combobox-commodity_id', ONION.name);
      await waitFor(() => expect(screen.getByTestId('combobox-commodity_id')).toHaveTextContent(ONION.name));
      if (kept) expect(screen.getByTestId('combobox-chamber_id')).toHaveTextContent(CHAMBER.name);
      else expect(screen.getByTestId('combobox-chamber_id')).not.toHaveTextContent(CHAMBER.name);
    } finally {
      chamber = CHAMBER;
    }
  }, 10_000);

  it('defaults the inbound date to the viewer\'s local day (the server checks dates against Lahore\'s)', async () => {
    renderPage();
    expect(await screen.findByLabelText(/^Inbound date/)).toHaveValue(localIsoDate());
  });

  it(
    'default "Create Inbound Lot" submit still navigates to the lot detail page',
    async () => {
      renderPage();
      await fillRequiredFields();

      fireEvent.click(screen.getByRole('button', { name: /^create inbound lot$/i }));

      await waitFor(() => expect(apiClient).toHaveBeenCalledWith('/v1/lots', expect.objectContaining({ method: 'POST' })));
      await waitFor(() => expect(push).toHaveBeenCalledWith('/lots/lot-1'));
    },
    10_000,
  );

  it(
    'warns client-side when the inbound date exceeds the facility backdating window',
    async () => {
      renderPage();
      await fillRequiredFields(); // sets inbound_date to 2026-01-15, well past the 3-day window

      await waitFor(() => expect(screen.getByText(/backdated/i)).toBeInTheDocument());
      expect(screen.getByText(/manager approval/i)).toBeInTheDocument();
    },
    10_000,
  );
});

// Weight optional (docs/27): most clients don't weigh, and a facility may hide weights.
describe('LotCreatePage — weight optional', () => {
  beforeEach(() => {
    push.mockReset();
    apiClient.mockReset();
    facility = FACILITY;
    routeApiClient();
  });
  const create = async () => {
    fireEvent.click(screen.getByRole('button', { name: /^create inbound lot$/i }));
    await waitFor(() => expect(apiClient).toHaveBeenCalledWith('/v1/lots', expect.objectContaining({ method: 'POST' })));
  };

  it('with weights hidden the form has no weight boxes but keeps Quantity', async () => {
    facility = { ...FACILITY, settings: { ...FACILITY.settings, hide_weights: true } };
    renderPage();
    await waitFor(() => expect(screen.queryByLabelText(/^Accepted weight/)).not.toBeInTheDocument());
    expect(screen.queryByLabelText(/^Declared weight/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Quantity/)).toBeInTheDocument();

    await fillRequiredFields({ weight: false });
    await create();
    expect(postedLot()).not.toHaveProperty('accepted_weight_kg');
    expect(postedLot()).not.toHaveProperty('declared_weight_kg');
  }, 10_000);

  it('a lot saves without an accepted weight', async () => {
    renderPage();
    await fillRequiredFields({ weight: false });
    await create();
    expect(postedLot()).toMatchObject({ quantity_bags: 10 });
    expect(postedLot()).not.toHaveProperty('accepted_weight_kg');
  }, 10_000);

  it('a declared weight alone asks for no dispute note', async () => {
    renderPage();
    await fillRequiredFields({ weight: false });
    fireEvent.change(screen.getByLabelText(/^Declared weight/), { target: { value: '4120' } });
    expect(screen.queryByLabelText(/^Dispute note/)).not.toBeInTheDocument();
    await create();
    expect(postedLot()).toMatchObject({ declared_weight_kg: 4120 });
    expect(postedLot()).not.toHaveProperty('accepted_weight_kg');
  }, 10_000);
});

// C3 D5: the trucks the gate has logged in are one tap away, so the lot's plate is one the gate will match.
// The inbound form is never strict: a truck may be weighed before the gate logs it.
describe('LotCreatePage — trucks inside the gate', () => {
  beforeEach(() => {
    push.mockReset();
    apiClient.mockReset();
    facility = FACILITY;
    permissions = ['outbound.record'];
    trucksInside = [{ vehicle_number: 'LHR-5555' }, { vehicle_number: 'LHR-6666' }];
    routeApiClient();
  });

  const create = async () => {
    fireEvent.click(screen.getByRole('button', { name: /^create inbound lot$/i }));
    await waitFor(() => expect(apiClient).toHaveBeenCalledWith('/v1/lots', expect.objectContaining({ method: 'POST' })));
  };

  it('tapping a truck inside fills the plate, and the lot is saved with it', async () => {
    renderPage();
    await fillRequiredFields();
    fireEvent.click(await screen.findByRole('button', { name: 'LHR-6666' }));
    expect(screen.getByLabelText(/^Vehicle number/)).toHaveValue('LHR-6666');
    await create();
    expect(postedLot()).toMatchObject({ vehicle_number: 'LHR-6666' });
  }, 10_000);

  it('is never strict: a plate that is not inside is saved as typed, with no warning', async () => {
    renderPage();
    await fillRequiredFields();
    await screen.findByRole('button', { name: 'LHR-5555' });
    fireEvent.change(screen.getByLabelText(/^Vehicle number/), { target: { value: 'LHR-9999' } });
    expect(screen.queryByText(/No truck with this plate/)).not.toBeInTheDocument();
    await create();
    expect(postedLot()).toMatchObject({ vehicle_number: 'LHR-9999' });
  }, 10_000);

  it('takes a plate of up to 30 characters', async () => {
    renderPage();
    const plate = 'LHR-1234567890-ABCDEFGHIJ-5678';
    fireEvent.change(await screen.findByLabelText(/^Vehicle number/), { target: { value: plate } });
    expect(screen.getByLabelText(/^Vehicle number/)).toHaveValue(plate);
  });

  it('without the permission to see the trucks there are no chips, and nothing is asked', async () => {
    permissions = [];
    renderPage();
    await screen.findByLabelText(/^Vehicle number/);
    expect(screen.queryByRole('button', { name: 'LHR-5555' })).not.toBeInTheDocument();
    expect(apiClient.mock.calls.filter(([p]) => p === '/v1/dispatch/trucks')).toHaveLength(0);
  });
});
