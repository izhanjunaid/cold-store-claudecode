import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiClient = vi.fn();
vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>();
  return { ...actual, apiClient: (...a: unknown[]) => apiClient(...a) };
});
import { ApiError } from '@/lib/api-client';
import { AssistantAskRequest } from '@coldchain/shared';

let currentUser: { id: string; role: string; permissions: string[] } | null = null;
vi.mock('@/stores/auth.store', () => ({
  useAuthStore: (selector?: (s: unknown) => unknown) => {
    const state = { user: currentUser };
    return selector ? selector(state) : state;
  },
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/dispatch' }));

import { AssistantProvider, HelpButton } from './assistant-provider';
import { clearAssistantConversation } from './use-assistant';
import { setLastApiError } from '@/lib/last-api-error';
import { navItemsForUser } from '@/components/layout/nav-config';

const FOOTER =
  'Your question goes to a free AI service and to the ColdChain developer. Names this store has on record, and numbers, are removed first.';
const OPERATOR = { id: 'user-a', role: 'OPERATOR', permissions: ['assistant.use', 'outbound.record', 'lots.manage'] };

function answerWith(answer: string, insight_id: string | null = 'ins-1') {
  apiClient.mockImplementation(async (path: string) => {
    if (path === '/v1/facilities/me') return { settings: { language: 'en', words: {} } };
    if (path === '/v1/assistant/ask') return { answer, insight_id };
    return {};
  });
}

function renderHelp() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AssistantProvider>
        <HelpButton />
      </AssistantProvider>
    </QueryClientProvider>,
  );
}

async function openAndAsk(text: string) {
  fireEvent.click(screen.getByRole('button', { name: /help/i }));
  const box = await screen.findByLabelText('Ask Help');
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

const askCalls = () => apiClient.mock.calls.filter(([p]) => p === '/v1/assistant/ask');

beforeEach(() => {
  cleanup();
  apiClient.mockReset();
  clearAssistantConversation();
  currentUser = OPERATOR;
  document.title = 'Dispatch Desk';
});

describe('Help button', () => {
  it('is hidden without assistant.use', () => {
    currentUser = { ...OPERATOR, permissions: [] };
    answerWith('x');
    renderHelp();
    expect(screen.queryByRole('button', { name: /help/i })).toBeNull();
  });
});

describe('Help panel', () => {
  it('sends the question with the page, the last error and the screens, and shows the answer', async () => {
    answerWith('Use Find a lot.');
    setLastApiError({ code: 'LOT_BALANCE_INSUFFICIENT', message: 'Cannot withdraw 50 bags.', at: Date.now() });
    renderHelp();
    await openAndAsk('nikasi kaise karun?');
    expect(await screen.findByText('Use Find a lot.')).toBeTruthy();
    const [, opts] = askCalls()[0]!;
    expect(opts).toEqual({
      method: 'POST',
      body: {
        history: [{ role: 'user', text: 'nikasi kaise karun?' }],
        page: { path: '/dispatch', title: 'Dispatch Desk', error_code: 'LOT_BALANCE_INSUFFICIENT', error_message: 'Cannot withdraw 50 bags.' },
        screens: navItemsForUser(OPERATOR).map(({ label, href }) => ({ label, href })),
      },
    });
  });

  it('a very long answer or error does not break the next question', async () => {
    answerWith('x'.repeat(9000));
    setLastApiError({ code: 'VALIDATION_ERROR', message: 'e'.repeat(3000), at: Date.now() });
    document.title = 't'.repeat(500);
    renderHelp();
    await openAndAsk('pehla');
    await screen.findByText('x'.repeat(9000)); // shown in full
    fireEvent.change(screen.getByLabelText('Ask Help'), { target: { value: 'doosra' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(askCalls()).toHaveLength(2));
    // Exactly what the API checks before it answers.
    expect(AssistantAskRequest.safeParse(askCalls()[1]![1].body).success).toBe(true);
  });

  it('disables Send while answering', async () => {
    let resolve: (v: unknown) => void = () => {};
    apiClient.mockImplementation((path: string) =>
      path === '/v1/assistant/ask' ? new Promise((r) => (resolve = r)) : Promise.resolve({ settings: {} }),
    );
    renderHelp();
    await openAndAsk('pehla');
    expect(await screen.findByText('Typing…')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    resolve({ answer: 'done', insight_id: null });
    expect(await screen.findByText('done')).toBeTruthy();
  });

  it.each([
    ['ASSISTANT_OFFLINE', 'Help cannot be reached right now. Check the internet, or try again in a few minutes. Everything else in ColdChain keeps working.'],
    ['ASSISTANT_OFF', 'Help is switched off. The owner can switch it on in Settings → Assistant.'],
    ['ASSISTANT_NOT_CONNECTED', 'Help is switched off. The owner can switch it on in Settings → Assistant.'],
    ['DAILY_LIMIT_REACHED', "Today's free questions are used up. Try again tomorrow."],
  ])('%s shows its message', async (code, copy) => {
    apiClient.mockImplementation(async (path: string) => {
      if (path === '/v1/assistant/ask') throw new ApiError('x', { code, status: 409 });
      return { settings: {} };
    });
    renderHelp();
    await openAndAsk('kuch?');
    expect(await screen.findByText(copy)).toBeTruthy();
  });

  it('👎 sends feedback', async () => {
    answerWith('An answer', 'ins-9');
    renderHelp();
    await openAndAsk('kuch?');
    await screen.findByText('An answer');
    fireEvent.click(screen.getByRole('button', { name: 'Not helpful' }));
    await waitFor(() =>
      expect(apiClient).toHaveBeenCalledWith('/v1/assistant/feedback', { method: 'POST', body: { insight_id: 'ins-9', helpful: false } }),
    );
  });

  it('keeps the conversation across a remount, and forgets it on clearAssistantConversation()', async () => {
    answerWith('Remember me');
    const first = renderHelp();
    await openAndAsk('kuch?');
    await screen.findByText('Remember me');
    first.unmount();

    renderHelp();
    fireEvent.click(screen.getByRole('button', { name: /help/i }));
    expect(await screen.findByText('Remember me')).toBeTruthy();
    cleanup();

    clearAssistantConversation();
    renderHelp();
    fireEvent.click(screen.getByRole('button', { name: /help/i }));
    await screen.findByLabelText('Ask Help');
    expect(screen.queryByText('Remember me')).toBeNull();
  });

  it("another user never sees the previous user's conversation", async () => {
    answerWith('For user A only');
    renderHelp();
    await openAndAsk('kuch?');
    await screen.findByText('For user A only');
    cleanup();

    currentUser = { ...OPERATOR, id: 'user-b' };
    renderHelp();
    fireEvent.click(screen.getByRole('button', { name: /help/i }));
    await screen.findByLabelText('Ask Help');
    expect(screen.queryByText('For user A only')).toBeNull();
  });

  it('shows the footer', async () => {
    answerWith('x');
    renderHelp();
    fireEvent.click(screen.getByRole('button', { name: /help/i }));
    expect(await screen.findByText(FOOTER)).toBeTruthy();
  });

  it('renders an answer as text, never as HTML', async () => {
    answerWith('<script>alert(1)</script><b>bold</b>');
    renderHelp();
    await openAndAsk('kuch?');
    expect(await screen.findByText('<script>alert(1)</script><b>bold</b>')).toBeTruthy();
    expect(document.querySelector('script')).toBeNull();
  });
});
