'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import type { AssistantAskResponseType } from '@coldchain/shared';
import { ApiError, apiClient } from '@/lib/api-client';
import { useLastApiError } from '@/lib/last-api-error';
import { navItemsForUser } from '@/components/layout/nav-config';
import { useAuthStore } from '@/stores/auth.store';
import { ASSISTANT_STORAGE_PREFIX as PREFIX } from '@/lib/assistant-storage';

export { clearAssistantConversation } from '@/lib/assistant-storage';

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
  insight_id?: string | null;
  rating?: boolean;
}

export type AssistantState = 'idle' | 'answering' | 'off' | 'offline' | 'limit' | 'error';

/** The last 6 exchanges go with each question (the API takes at most 12 turns). */
const SENT_TURNS = 12;
/** What the API accepts. An answer or a refusal may be longer; it is shown in full and sent cut. */
const MAX = { turn: 4000, title: 300, error: 1000 };

const STATE_FOR_CODE: Record<string, AssistantState> = {
  ASSISTANT_OFF: 'off',
  ASSISTANT_NOT_CONNECTED: 'off',
  ASSISTANT_OFFLINE: 'offline',
  DAILY_LIMIT_REACHED: 'limit',
};

function read(key: string | null): Turn[] {
  if (!key) return [];
  try {
    return JSON.parse(window.sessionStorage.getItem(key) ?? '[]') as Turn[];
  } catch {
    return [];
  }
}

export function useAssistant() {
  const user = useAuthStore((s: { user: { id: string; role?: string; permissions?: string[] } | null }) => s.user);
  const key = user ? `${PREFIX}${user.id}` : null;
  const pathname = usePathname();
  const lastError = useLastApiError();
  const [turns, setTurns] = useState<Turn[]>(() => read(key));
  const [state, setState] = useState<AssistantState>('idle');

  // A different person signed in on this tab: show their conversation, never the last one.
  useEffect(() => setTurns(read(key)), [key]);
  useEffect(() => {
    if (!key) return;
    try {
      window.sessionStorage.setItem(key, JSON.stringify(turns));
    } catch {
      /* storage full or unavailable: the conversation lasts for this page only */
    }
  }, [key, turns]);

  const ask = useCallback(
    async (text: string) => {
      const question = text.trim();
      if (!question || state === 'answering') return;
      const next = [...turns, { role: 'user' as const, text: question }];
      setTurns(next);
      setState('answering');
      try {
        const res = await apiClient<AssistantAskResponseType>('/v1/assistant/ask', {
          method: 'POST',
          body: {
            history: next.slice(-SENT_TURNS).map(({ role, text: t }) => ({ role, text: t.slice(0, MAX.turn) })),
            page: {
              path: pathname ?? '/',
              title: document.title.slice(0, MAX.title),
              ...(lastError?.code ? { error_code: lastError.code } : {}),
              ...(lastError ? { error_message: lastError.message.slice(0, MAX.error) } : {}),
            },
            screens: navItemsForUser(user).map(({ label, href }) => ({ label, href })),
          },
        });
        setTurns([...next, { role: 'assistant', text: res.answer, insight_id: res.insight_id }]);
        setState('idle');
      } catch (err) {
        setState((err instanceof ApiError && err.code && STATE_FOR_CODE[err.code]) || 'error');
      }
    },
    [turns, state, pathname, lastError, user],
  );

  const rate = useCallback((insightId: string, helpful: boolean) => {
    setTurns((all) => all.map((t) => (t.insight_id === insightId ? { ...t, rating: helpful } : t)));
    void apiClient('/v1/assistant/feedback', { method: 'POST', body: { insight_id: insightId, helpful } }).catch(() => undefined);
  }, []);

  return { turns, state, ask, rate };
}
