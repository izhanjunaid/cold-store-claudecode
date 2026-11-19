import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiClient = vi.fn();
vi.mock('@/lib/api-client', () => ({ apiClient: (...args: unknown[]) => apiClient(...args) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { CountCorrections, type CountCorrection } from './count-corrections';

const ROW: CountCorrection = {
  id: 'c1',
  correction_date: '2026-11-10',
  bags: 3,
  reason: 'ROT',
  reason_label: 'Rotted or spoiled',
  borne_by: 'CLIENT',
  note: 'wet corner',
  rent_invoice_id: 'inv-1',
  rent_invoice_number: null,
  rent_invoice_status: 'DRAFT',
  rent_waived_reason: null,
  created_by_name: 'Manager',
  undone_at: null,
  undo_reason: null,
};

function page(rows: CountCorrection[], props: Partial<React.ComponentProps<typeof CountCorrections>> = {}) {
  apiClient.mockImplementation((path: string, opts?: { method?: string }) => {
    if (opts?.method === 'POST') return Promise.resolve({ id: 'c2' });
    if (path.includes('/count-corrections')) return Promise.resolve(rows);
    return Promise.resolve([]);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CountCorrections lotId="lot-1" commodityName="POTATO" canCorrect available={10} onChanged={vi.fn()} {...props} />
    </QueryClientProvider>,
  );
}

// Braces matter: a function returned from beforeEach is run as a clean-up step, and
// mockReset() returns the mock itself, which would then be called with no arguments.
beforeEach(() => {
  apiClient.mockReset();
});

describe('CountCorrections (docs/32 Stage 8)', () => {
  it('lists a correction with its reason, who bears it and its draft bill, and offers Undo', async () => {
    page([ROW]);
    expect(await screen.findByText('Rotted or spoiled')).toBeInTheDocument();
    expect(screen.getByText('wet corner')).toBeInTheDocument();
    expect(screen.getByText('The client')).toBeInTheDocument();
    expect(screen.getByText(/Bill \(draft\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('no Undo once the bill is finalised, and none for someone without the permission', async () => {
    const { unmount } = page([{ ...ROW, rent_invoice_number: 'INV-1', rent_invoice_status: 'FINALIZED' }]);
    await screen.findByText('Rotted or spoiled');
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    unmount();
    page([ROW], { canCorrect: false });
    await screen.findByText('Rotted or spoiled');
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /correct the count/i })).not.toBeInTheDocument();
  });

  it('sends the units, the reason, who bears it, and a waived rent only with its reason', async () => {
    page([]);
    fireEvent.click(await screen.findByRole('button', { name: /correct the count/i }));
    fireEvent.change(screen.getByLabelText(/to take off/i), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Why'), { target: { value: 'SHORTAGE' } });
    fireEvent.change(screen.getByLabelText('Who bears the loss'), { target: { value: 'STORE' } });
    fireEvent.click(screen.getByLabelText(/do not bill the rent/i));
    const save = screen.getAllByRole('button', { name: /correct the count/i }).at(-1)!;
    expect(save).toBeDisabled(); // a waived rent needs its reason
    fireEvent.change(screen.getByLabelText(/why the rent is not billed/i), { target: { value: 'our fault' } });
    fireEvent.click(save);
    await waitFor(() => expect(apiClient).toHaveBeenCalledWith('/v1/lots/lot-1/count-corrections', expect.objectContaining({ method: 'POST' })));
    const body = apiClient.mock.calls.find(([, o]) => o?.method === 'POST')![1].body;
    expect(body).toMatchObject({ bags: 4, reason: 'SHORTAGE', borne_by: 'STORE', rent: 'WAIVE', rent_waived_reason: 'our fault' });
  });

  it('refuses more units than the lot holds', async () => {
    page([], { available: 3 });
    fireEvent.click(await screen.findByRole('button', { name: /correct the count/i }));
    fireEvent.change(screen.getByLabelText(/to take off/i), { target: { value: '4' } });
    expect(screen.getAllByRole('button', { name: /correct the count/i }).at(-1)).toBeDisabled();
  });
});
