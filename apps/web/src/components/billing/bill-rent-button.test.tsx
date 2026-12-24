import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const apiClient = vi.fn();
vi.mock('@/lib/api-client', () => ({ apiClient: (...a: unknown[]) => apiClient(...a) }));
const toast = vi.hoisted(() => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

import { BillRentButton } from './bill-rent-button';

const DRAFTS = [
  { invoice_id: 'inv-1', lot_id: 'l1', lot_number: 'LOT-1', total_pkr: 300, period_end: '2026-11-30' },
  { invoice_id: 'inv-2', lot_id: 'l2', lot_number: 'LOT-2', total_pkr: 1400, period_end: '2026-12-24' },
];

describe('Bill rent to today', () => {
  beforeEach(() => {
    apiClient.mockReset();
    Object.values(toast).forEach((f) => f.mockReset());
  });

  it('shows the bills, old drafts too, and finalises them together at the total shown', async () => {
    apiClient.mockResolvedValueOnce({ as_of_date: '2026-12-24', invoices: [{ invoice_id: 'inv-2' }], drafts: DRAFTS });
    apiClient.mockResolvedValueOnce({ count: 2, total_pkr: 1700 });
    const onBilled = vi.fn();
    render(<BillRentButton partyId="p1" onBilled={onBilled} />);
    fireEvent.click(screen.getByRole('button', { name: /bill rent to today/i }));
    expect(await screen.findByText('LOT-1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /finalise all.*1,700/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(apiClient).toHaveBeenLastCalledWith('/v1/billing/rent-bills/finalize', {
      method: 'POST',
      body: { invoice_ids: ['inv-1', 'inv-2'], expected_total_pkr: 1700 },
    });
    expect(onBilled).toHaveBeenCalledTimes(2); // once billed, once finalised
    expect(screen.queryByText('LOT-1')).toBeNull();
  });

  it('keeps the bills on screen with the reason when the server refuses', async () => {
    apiClient.mockResolvedValueOnce({ as_of_date: '2026-12-24', invoices: [], drafts: DRAFTS });
    apiClient.mockRejectedValueOnce(new Error('These bills now come to Rs 1800.00'));
    render(<BillRentButton partyId="p1" />);
    fireEvent.click(screen.getByRole('button', { name: /bill rent to today/i }));
    fireEvent.click(await screen.findByRole('button', { name: /finalise all/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Rs 1800.00');
    expect(screen.getByText('LOT-2')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('says so when nothing is owed', async () => {
    apiClient.mockResolvedValueOnce({ as_of_date: '2026-12-24', invoices: [], drafts: [] });
    render(<BillRentButton lotId="l1" />);
    fireEvent.click(screen.getByRole('button', { name: /bill rent to today/i }));
    await waitFor(() => expect(toast.info).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
