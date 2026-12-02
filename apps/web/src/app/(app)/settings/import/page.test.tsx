import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const apiClient = vi.fn();
vi.mock('@/lib/api-client', () => ({ apiClient: (...args: unknown[]) => apiClient(...args) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import ImportPage from './page';

const csv = (text: string) => new File([text], 'clients.csv', { type: 'text/csv' });

beforeEach(() => {
  apiClient.mockReset();
  apiClient.mockImplementation((_path: string, opts: { body: { dry_run: boolean } }) =>
    Promise.resolve({
      dry_run: opts.body.dry_run,
      counts: { created: opts.body.dry_run ? 0 : 1, would_create: opts.body.dry_run ? 1 : 0, kept: 0, errors: 1 },
      rows: [
        { row: 1, status: opts.body.dry_run ? 'would create' : 'created' },
        { row: 2, status: 'error', message: 'type: Invalid enum value' },
      ],
    }),
  );
});

describe('Import page (docs/32 Stage 9)', () => {
  it('reads the file, checks it first (nothing written), then imports, and lists the rows with a problem', async () => {
    render(<ImportPage />);
    const input = screen.getByLabelText('Clients file');
    fireEvent.change(input, { target: { files: [csv('Name,Type,Phone\nHaji Bashir,farmer,0300-1\nBad,landlord,0300-2\n')] } });
    expect(await screen.findByText(/clients.csv: 2 rows/)).toBeInTheDocument();

    // Import waits for a check.
    expect(screen.getAllByRole('button', { name: 'Import' })[0]).toBeDisabled();
    fireEvent.click(screen.getAllByRole('button', { name: 'Check the file' })[0]!);
    await waitFor(() =>
      expect(apiClient).toHaveBeenCalledWith('/v1/setup/import/parties', {
        method: 'POST',
        body: { dry_run: true, rows: [{ name: 'Haji Bashir', type: 'farmer', phone: '0300-1' }, { name: 'Bad', type: 'landlord', phone: '0300-2' }] },
      }),
    );
    expect(await screen.findByText(/1 will be added, 0 already there, 1 with a problem. Nothing was written./)).toBeInTheDocument();
    expect(screen.getByText('type: Invalid enum value')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Import' })[0]!);
    expect(await screen.findByText(/Imported: 1 added/)).toBeInTheDocument();
  });
});
