import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiClient = vi.fn();
vi.mock('@/lib/api-client', () => ({
  apiClient: (...args: unknown[]) => apiClient(...args),
}));

vi.mock('@/components/settings/software-version', () => ({ SoftwareVersion: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import SettingsPage from './page';

const SETTINGS = {
  weight_dispute_threshold_kg: 5,
  storage_alert_thresholds: {},
  gst_registered: false,
  number_format: 'en-PK',
  chamber_capacity_warning_pct: 90,
  backdating_max_days: 7,
  gst_default_rate: 18,
  late_payment_surcharge: { enabled: false, pct_per_month: 2, grace_days: 30 },
  cash_tracking_from: null,
  dispatch_solo_mode: false,
  hide_weights: false,
  book_only_trucks_inside: false,
};
let settings: Record<string, unknown> = SETTINGS;
const facility = () => ({ id: 'fac-1', name: 'Cold Store', address: null, city: 'Lahore', phone: null, gst_number: null, settings });

beforeEach(() => {
  apiClient.mockReset();
  settings = SETTINGS;
  apiClient.mockImplementation((path: string, opts?: { method?: string; body?: { settings?: Record<string, unknown> } }) => {
    if (path === '/v1/facilities/me' && opts?.method === 'PATCH') {
      return Promise.resolve({ ...facility(), settings: { ...settings, ...(opts.body?.settings ?? {}) } });
    }
    if (path === '/v1/facilities/me') return Promise.resolve(facility());
    if (path === '/v1/commodities') return Promise.resolve([]);
    return Promise.resolve(null);
  });
});

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SettingsPage />
    </QueryClientProvider>,
  );
}

const switchBox = () => screen.findByRole('checkbox', { name: /book only trucks inside the gate/i });
const patchedSettings = () => {
  const call = apiClient.mock.calls.find(([p, o]) => p === '/v1/facilities/me' && (o as { method?: string })?.method === 'PATCH');
  return (call?.[1] as { body: { settings: Record<string, unknown> } } | undefined)?.body.settings;
};

describe('Settings — Book only trucks inside the gate (docs/28 D2)', () => {
  it('is off for a facility that never saved it, and explains who it binds', async () => {
    renderPage();
    expect(await switchBox()).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText(/A manager can still type a plate to book ahead/i)).toBeInTheDocument();
  });

  it('shows the saved value', async () => {
    settings = { ...SETTINGS, book_only_trucks_inside: true };
    renderPage();
    expect(await switchBox()).toHaveAttribute('aria-checked', 'true');
  });

  it('is saved with the rest of the settings', async () => {
    renderPage();
    fireEvent.click(await switchBox());
    // The page offers Save twice (header and foot): either sends everything.
    fireEvent.click(screen.getAllByRole('button', { name: /save settings/i })[0]!);
    await waitFor(() => expect(patchedSettings()).toBeDefined());
    expect(patchedSettings()).toMatchObject({ book_only_trucks_inside: true });
  });
});

describe('Settings — dated changes (docs/32 section 2.2)', () => {
  const patchBody = () => {
    const call = apiClient.mock.calls.find(([p, o]) => p === '/v1/facilities/me' && (o as { method?: string })?.method === 'PATCH');
    return (call?.[1] as { body: Record<string, unknown> } | undefined)?.body;
  };

  it('sends no date when "Takes effect from" is left empty (the change starts today)', async () => {
    renderPage();
    await switchBox();
    fireEvent.click(screen.getAllByRole('button', { name: /save settings/i })[0]!);
    await waitFor(() => expect(patchBody()).toBeDefined());
    expect(patchBody()).not.toHaveProperty('effective_from');
  });

  it('sends the chosen day and the note', async () => {
    const { container } = renderPage();
    await switchBox();
    fireEvent.change(container.querySelector('input[type="date"][min]')!, { target: { value: '2099-07-01' } });
    fireEvent.change(screen.getByText(/Note \(optional\)/i).parentElement!.querySelector('input')!, { target: { value: 'new tax year' } });
    fireEvent.click(screen.getAllByRole('button', { name: /save settings/i })[0]!);
    await waitFor(() => expect(patchBody()).toBeDefined());
    expect(patchBody()).toMatchObject({ effective_from: '2099-07-01', note: 'new tax year' });
  });

  it('lists a change that has not started yet', async () => {
    apiClient.mockImplementation((path: string) => {
      if (path === '/v1/facilities/me') {
        return Promise.resolve({
          ...facility(),
          pending_settings: [
            { id: 'v1', key: 'gst_default_rate', value: 8, effective_from: '2099-07-01', note: null, saved_at: '', saved_by_name: 'Owner', in_force: false },
          ],
        });
      }
      return Promise.resolve([]);
    });
    renderPage();
    expect(await screen.findByText(/Changes that have not started yet/i)).toBeInTheDocument();
    expect(screen.getByText('Sales tax rate (%)')).toBeInTheDocument();
    expect(screen.getByText('2099-07-01')).toBeInTheDocument();
  });
});

describe('Settings — tax rules (docs/32 section 2.8)', () => {
  const patchBody = () => {
    const call = apiClient.mock.calls.find(([p, o]) => p === '/v1/facilities/me' && (o as { method?: string })?.method === 'PATCH');
    return (call?.[1] as { body: { settings: Record<string, unknown> } } | undefined)?.body.settings;
  };
  const save = async () => {
    fireEvent.click(screen.getAllByRole('button', { name: /save settings/i })[0]!);
    await waitFor(() => expect(patchBody()).toBeDefined());
    return patchBody()!;
  };

  it('a store with no tax says so and saves no rule', async () => {
    renderPage();
    expect(await screen.findByText('No tax is charged on bills.')).toBeInTheDocument();
    expect(await save()).toMatchObject({ tax_rules: [], gst_registered: false, gst_default_rate: 0 });
  });

  it('a store on the old single rate sees it as its one rule', async () => {
    settings = { ...SETTINGS, gst_registered: true, gst_default_rate: 5 };
    renderPage();
    expect(await screen.findByDisplayValue('GST')).toBeInTheDocument();
    expect(screen.getByLabelText('Rate (%)')).toHaveValue(5);
    expect(await save()).toMatchObject({ tax_rules: [{ name: 'GST', rate_pct: 5, goods: 'ALL' }], gst_registered: true, gst_default_rate: 5 });
  });

  it('adding a tax sends its name, authority and rate', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /add a tax/i }));
    fireEvent.change(screen.getByPlaceholderText(/PRA, SRB/), { target: { value: 'PRA' } });
    fireEvent.change(screen.getByLabelText('Rate (%)'), { target: { value: '8' } });
    expect(await save()).toMatchObject({
      tax_rules: [{ name: 'Sales tax on services', authority: 'PRA', rate_pct: 8, goods: 'ALL' }],
      gst_registered: true,
      gst_default_rate: 8,
    });
  });
});

describe('Settings — document numbers (docs/32 section 2.9)', () => {
  const patchBody = () => {
    const call = apiClient.mock.calls.find(([p, o]) => p === '/v1/facilities/me' && (o as { method?: string })?.method === 'PATCH');
    return (call?.[1] as { body: { settings: Record<string, unknown> } } | undefined)?.body.settings;
  };
  const save = async () => {
    fireEvent.click(screen.getAllByRole('button', { name: /save settings/i })[0]!);
    await waitFor(() => expect(patchBody()).toBeDefined());
    return patchBody()!;
  };

  it('shows how each paper is numbered now and saves no rule when none is ticked', async () => {
    renderPage();
    expect(await screen.findByText('LOT-YYMMDD-0001')).toBeInTheDocument();
    expect(screen.getByText('RCP-YYYYMM-0001')).toBeInTheDocument();
    expect(await save()).toMatchObject({ numbering: {} });
  });

  it('a ticked paper takes the store’s code, one series, and its next number', async () => {
    renderPage();
    const row = await screen.findByTestId('numbering-receipt');
    fireEvent.click(row.querySelector('[role="checkbox"]')!);
    fireEvent.change(screen.getByLabelText('Payment receipt code'), { target: { value: 'rb-1' } });
    fireEvent.change(screen.getByLabelText('Payment receipt count starts again'), { target: { value: 'none' } });
    fireEvent.change(screen.getByLabelText('Payment receipt first number'), { target: { value: '4501' } });
    // The code keeps only capital letters and digits, and the preview shows the first number.
    expect(screen.getByText('RB1-4501')).toBeInTheDocument();
    expect(await save()).toMatchObject({ numbering: { receipt: { code: 'RB1', period: 'none', start: 4501, width: 4 } } });
  });
});

describe('Settings — form fields (docs/32 section 2.10)', () => {
  it('a field set to "Must be filled" or "Hidden" is saved; optional fields are not listed', async () => {
    renderPage();
    fireEvent.change(await screen.findByLabelText('Arrival form: Marka / brand mark'), { target: { value: 'REQUIRED' } });
    fireEvent.change(screen.getByLabelText('Withdrawal form: Notes'), { target: { value: 'HIDDEN' } });
    // Weight and the plate at withdrawal can be required but not hidden.
    expect(screen.getByLabelText('Arrival form: Accepted weight').querySelectorAll('option')).toHaveLength(2);
    expect(screen.getByLabelText('Withdrawal form: Vehicle number').querySelectorAll('option')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: /save settings/i })[0]!);
    await waitFor(() => expect(apiClient.mock.calls.some(([, o]) => (o as { method?: string })?.method === 'PATCH')).toBe(true));
    const body = apiClient.mock.calls.find(([, o]) => (o as { method?: string })?.method === 'PATCH')![1].body.settings;
    expect(body.field_rules).toEqual({ 'arrival.marka': 'REQUIRED', 'withdrawal.notes': 'HIDDEN' });
  });
});
