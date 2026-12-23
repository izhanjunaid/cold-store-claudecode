import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiClient = vi.fn();
vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>();
  return { ...actual, apiClient: (...a: unknown[]) => apiClient(...a) };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import AssistantSettingsPage from './page';

const EXPLANATION =
  'When this is on, questions typed into Help are sent to a free AI service and to the ColdChain developer. Names this store has on record (clients, staff, drivers, markas) and numbers are removed first. A name spelled differently from your records, a two-letter name, a name that is also an everyday word, or an amount written in words, is not removed. Store records are never sent.';
const TOKEN = 'tok_secret_0123456789abcdef';

function stored(assistant: { enabled: boolean; relay_token_set: boolean }) {
  apiClient.mockImplementation(async (path: string, opts?: { method?: string; body?: any }) => {
    if (opts?.method === 'PATCH') {
      const a = opts.body.settings.assistant;
      return { settings: { assistant: { enabled: a.enabled, relay_token_set: assistant.relay_token_set || Boolean(a.relay_token) } } };
    }
    if (path === '/v1/facilities/me') return { settings: { assistant } };
    return {};
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AssistantSettingsPage />
    </QueryClientProvider>,
  );
}

const patches = () => apiClient.mock.calls.filter(([, o]) => o?.method === 'PATCH');

beforeEach(() => {
  cleanup();
  apiClient.mockReset();
});

describe('Settings → Assistant', () => {
  it('shows "Saved" when a code is stored, and never the code', async () => {
    stored({ enabled: true, relay_token_set: true });
    renderPage();
    const box = (await screen.findByLabelText('Connection code')) as HTMLInputElement;
    expect(box.value).toBe('');
    expect(box.placeholder).toBe('Saved');
    expect(box.type).toBe('password');
  });

  it('saving with an empty code box sends no relay_token', async () => {
    stored({ enabled: true, relay_token_set: true });
    renderPage();
    await screen.findByLabelText('Connection code');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]![1].body).toEqual({ settings: { assistant: { enabled: true } } });
  });

  it('saving a typed code sends it once and clears the box', async () => {
    stored({ enabled: false, relay_token_set: false });
    renderPage();
    const box = (await screen.findByLabelText('Connection code')) as HTMLInputElement;
    fireEvent.change(box, { target: { value: TOKEN } });
    fireEvent.click(screen.getByRole('switch', { name: 'Help assistant on' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(patches()[0]![1].body).toEqual({ settings: { assistant: { enabled: true, relay_token: TOKEN } } });
    await waitFor(() => expect(box.value).toBe(''));
  });

  it("switching on without any code says 'Enter the connection code first.' and sends nothing", async () => {
    stored({ enabled: false, relay_token_set: false });
    renderPage();
    await screen.findByLabelText('Connection code');
    fireEvent.click(screen.getByRole('switch', { name: 'Help assistant on' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter the connection code first.')).toBeTruthy();
    expect(patches()).toHaveLength(0);
  });

  it('shows the explanation of what leaves the store, word for word', async () => {
    stored({ enabled: false, relay_token_set: false });
    renderPage();
    expect(await screen.findByText(EXPLANATION)).toBeTruthy();
  });
});
