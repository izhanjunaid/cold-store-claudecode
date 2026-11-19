import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiClient = vi.fn();
vi.mock('@/lib/api-client', () => ({ apiClient: (...args: unknown[]) => apiClient(...args) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { StoreTemplates } from './store-templates';

const T = (id: string, name: string) => ({ id, name, description: `${name} description`, points: [`${name} point`], goods: [], rooms: 3, rate_plans: [] });
const LIST = [T('potato-season', 'Potato season store'), T('lahore-fruit-mixed', 'Lahore fruit and mixed store'), T('sindh-tax-registered', 'Tax-registered store in Sindh')];

function page(canApply: boolean, onApplied = vi.fn()) {
  apiClient.mockImplementation((path: string, opts?: { method?: string }) => {
    if (opts?.method === 'POST') {
      return Promise.resolve({
        goods: [{ name: 'Apple', status: 'kept' }, { name: 'Potato', status: 'created' }],
        rooms: [{ name: 'Fruit room 1', status: 'created' }],
        rate_plans: [{ name: 'Apple — half a month, then months', status: 'created' }],
        service_charges: [],
      });
    }
    if (path === '/v1/setup/templates') return Promise.resolve({ can_apply: canApply, templates: LIST });
    return Promise.resolve(null);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <StoreTemplates onApplied={onApplied} />
    </QueryClientProvider>,
  );
  return onApplied;
}

beforeEach(() => {
  apiClient.mockReset();
});

describe('StoreTemplates (docs/32 Stage 9)', () => {
  it('offers the three templates to a store that has not started', async () => {
    page(true);
    expect(await screen.findByText('Start from a template')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Use /i })).toHaveLength(3);
  });

  it('is not shown once the store has started', async () => {
    page(false);
    await waitFor(() => expect(apiClient).toHaveBeenCalledWith('/v1/setup/templates'));
    expect(screen.queryByText('Start from a template')).not.toBeInTheDocument();
  });

  it('applies the one chosen, says what was added and what was already there, and reloads the settings', async () => {
    const onApplied = page(true);
    fireEvent.click(await screen.findByRole('button', { name: /Use “Lahore fruit and mixed store”/ }));
    await waitFor(() => expect(apiClient).toHaveBeenCalledWith('/v1/setup/templates/lahore-fruit-mixed/apply', { method: 'POST' }));
    const report = await screen.findByTestId('template-report');
    expect(report).toHaveTextContent('Goods Apple: already there, left as it is');
    expect(report).toHaveTextContent('Goods Potato: added');
    expect(onApplied).toHaveBeenCalled();
  });
});
