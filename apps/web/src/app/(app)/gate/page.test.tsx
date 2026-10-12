import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/gate',
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

let role = 'SECURITY';
vi.mock('@/stores/auth.store', () => ({
  useAuthStore: () => ({ user: { role } }),
}));

const apiClient = vi.fn();
vi.mock('@/lib/api-client', () => {
  class ApiError extends Error {
    code: string | null;
    status: number;
    constructor(message: string, opts: { code?: string | null; status: number }) {
      super(message);
      this.code = opts.code ?? null;
      this.status = opts.status;
    }
  }
  return { apiClient: (...a: unknown[]) => apiClient(...a), ApiError };
});

import GateDeskPage from './page';
import { ApiError } from '@/lib/api-client';

const OUTWARD = {
  kind: 'OUTWARD',
  id: 'ob-1',
  pass_number: 'DN-261011-0001',
  lot_number: 'LOT-261011-0001',
  party_name: 'Ghulam Hussain',
  commodity_name: 'POTATO',
  marka: 'ABC',
  bags: 100,
  vehicle_number: 'LHR-7001',
  driver_name: 'Aslam',
  driver_phone: null,
  bilty_number: null,
  payment: { state: 'UNPAID', balance_pkr: 5000 },
  credit_authorized: false,
  exited_at: null,
  gate_count: null,
  mismatch: false,
};

function route(overrides: Record<string, (opts?: { body?: unknown }) => unknown> = {}) {
  apiClient.mockImplementation((path: string, opts?: { method?: string; body?: unknown }) => {
    for (const [prefix, fn] of Object.entries(overrides)) {
      if (path.startsWith(prefix)) return Promise.resolve().then(() => fn(opts));
    }
    if (path === '/v1/gate/recent') return Promise.resolve({ inward: [], outward: [] });
    return Promise.resolve(null);
  });
}

async function lookup(number: string) {
  fireEvent.change(screen.getByLabelText(/pass number/i), { target: { value: number } });
  fireEvent.click(screen.getByRole('button', { name: /look up/i }));
}

describe('Gate desk — the printed pass is the gate pass', () => {
  beforeEach(() => {
    apiClient.mockReset();
    role = 'SECURITY';
  });

  it('shows what the pass authorises and that it is unpaid', async () => {
    route({ '/v1/gate/lookup': () => OUTWARD });
    render(<GateDeskPage />);
    await lookup('dn-261011-0001');

    expect(await screen.findByText(/100 bags to go out/i)).toBeTruthy();
    const banner = screen.getByText(/UNPAID/);
    expect(banner.textContent).toMatch(/^UNPAID — Rs\s?5,000(\.00)? due$/);
    expect(banner.textContent).not.toMatch(/Rs\s*Rs/);
    expect(apiClient).toHaveBeenCalledWith('/v1/gate/lookup?number=DN-261011-0001');
  });

  it('an unknown number tells the guard not to let the truck through', async () => {
    route({
      '/v1/gate/lookup': () => {
        throw new ApiError('nope', { code: 'GATE_PASS_NOT_FOUND', status: 404 });
      },
    });
    render(<GateDeskPage />);
    await lookup('DN-000000-0000');

    expect((await screen.findByRole('alert')).textContent).toMatch(/do not let the truck through/i);
  });

  it('SECURITY cannot see the credit override, and the API refusal is shown', async () => {
    route({
      '/v1/gate/lookup': () => OUTWARD,
      '/v1/gate/outward/ob-1/exit': () => {
        throw new ApiError('Payment Pending — invoice balance 5000.00 PKR', { code: 'GATE_OUTWARD_BLOCKED', status: 422 });
      },
    });
    render(<GateDeskPage />);
    await lookup('DN-261011-0001');
    await screen.findByText(/100 bags to go out/i);

    expect(screen.queryByLabelText(/authorise on credit/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /let truck out/i }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/payment pending/i);
  });

  it('a MANAGER can authorise credit and the exit carries it', async () => {
    role = 'MANAGER';
    const exitCalls: unknown[] = [];
    route({
      '/v1/gate/lookup': () => OUTWARD,
      '/v1/gate/outward/ob-1/exit': (opts) => {
        exitCalls.push(opts?.body);
        return { ...OUTWARD, exited_at: '2026-10-11T10:00:00Z', credit_authorized: true, gate_count: 100 };
      },
    });
    render(<GateDeskPage />);
    await lookup('DN-261011-0001');
    await screen.findByText(/100 bags to go out/i);

    fireEvent.click(screen.getByLabelText(/authorise on credit/i));
    fireEvent.change(screen.getByLabelText(/bags you counted/i), { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: /let truck out/i }));

    await waitFor(() => expect(exitCalls).toEqual([{ counted_bags: 100, credit_authorization: true }]));
    expect((await screen.findByText(/counted 100/)).textContent).toMatch(/Exited .* · counted 100$/);
    expect(screen.getByText(/credit authorised by a manager/i)).toBeTruthy();
    // once out, the button is gone — no second exit
    expect(screen.queryByRole('button', { name: /let truck out/i })).toBeNull();
  });

  it('warns while typing when the count differs from the pass', async () => {
    route({ '/v1/gate/lookup': () => OUTWARD });
    render(<GateDeskPage />);
    await lookup('DN-261011-0001');
    await screen.findByText(/100 bags to go out/i);

    fireEvent.change(screen.getByLabelText(/bags you counted/i), { target: { value: '96' } });
    expect(screen.getByText(/recorded as a mismatch/i)).toBeTruthy();
  });

  it('an inward pass has nothing to check at the gate', async () => {
    route({
      '/v1/gate/lookup': () => ({ ...OUTWARD, kind: 'INWARD', pass_number: 'LOT-261011-0001', payment: undefined }),
    });
    render(<GateDeskPage />);
    await lookup('LOT-261011-0001');

    expect(await screen.findByText(/100 bags received/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /let truck out/i })).toBeNull();
  });
});
