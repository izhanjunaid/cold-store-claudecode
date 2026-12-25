'use client';

import { createContext, useContext, useState } from 'react';
import { HelpCircle, ThumbsDown, ThumbsUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { can } from '@/lib/permissions';
import { useWords } from '@/lib/words';
import { useAuthStore } from '@/stores/auth.store';
import { cn } from '@/lib/utils';
import { useAssistant, type AssistantState } from './use-assistant';

/** The exact promise the scrub keeps (docs/33): no more. */
export const HELP_FOOTER =
  'Your question goes to a free AI service and to the ColdChain developer. Names this store has on record, and numbers, are removed first.';

const STATE_COPY: Partial<Record<AssistantState, string>> = {
  off: 'Help is switched off. The owner can switch it on in Settings → Assistant.',
  // Also when the free service itself is down or busy, which is often: never say the internet is the cause.
  offline: 'Help cannot be reached right now. Check the internet, or try again in a few minutes. Everything else in ColdChain keeps working.',
  limit: "Today's free questions are used up. Try again tomorrow.",
  error: 'Help could not answer right now. Please try again.',
};

const AssistantContext = createContext<{ open: () => void }>({ open: () => {} });

export function useAssistantPanel() {
  return useContext(AssistantContext);
}

/** Help on every page (docs/33). Mounted once in the app's providers, so a conversation follows the person across pages. */
export function AssistantProvider({ children }: { children: React.ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const { t } = useWords();
  const { turns, state, ask, rate } = useAssistant();
  const [draft, setDraft] = useState('');
  const answering = state === 'answering';

  const send = () => {
    if (!draft.trim() || answering) return;
    void ask(draft);
    setDraft('');
  };

  return (
    <AssistantContext.Provider value={{ open: () => setIsOpen(true) }}>
      {children}
      <Sheet open={isOpen} onOpenChange={setIsOpen}>
        <SheetContent side="right" className="flex w-full flex-col gap-3 sm:max-w-md">
          <SheetHeader>
            <SheetTitle>{t('Help')}</SheetTitle>
            <SheetDescription>{t('Ask how to do something on this screen, or why something was refused.')}</SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-3 overflow-y-auto pr-1" aria-live="polite">
            {turns.map((turn, i) => (
              <div key={i} className={cn('flex flex-col', turn.role === 'user' ? 'items-end' : 'items-start')}>
                <p
                  dir="auto"
                  className={cn(
                    'max-w-[90%] whitespace-pre-wrap rounded-md px-3 py-2 text-sm',
                    turn.role === 'user' ? 'bg-primary/10' : 'bg-muted',
                  )}
                >
                  {turn.text}
                </p>
                {turn.role === 'assistant' && turn.insight_id && (
                  <div className="mt-1 flex gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={cn('h-7 px-2', turn.rating === true && 'text-primary')}
                      aria-label={t('Helpful')}
                      onClick={() => rate(turn.insight_id!, true)}
                    >
                      <ThumbsUp className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={cn('h-7 px-2', turn.rating === false && 'text-primary')}
                      aria-label={t('Not helpful')}
                      onClick={() => rate(turn.insight_id!, false)}
                    >
                      <ThumbsDown className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                  </div>
                )}
              </div>
            ))}
            {answering && <p className="text-sm text-muted-foreground">{t('Typing…')}</p>}
            {STATE_COPY[state] && <p className="rounded-md border px-3 py-2 text-sm">{t(STATE_COPY[state]!)}</p>}
          </div>

          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <Textarea
              aria-label={t('Ask Help')}
              dir="auto"
              rows={3}
              maxLength={4000}
              value={draft}
              placeholder={t('Type in English, Urdu or Roman Urdu…')}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={answering || !draft.trim()}>
                {t('Send')}
              </Button>
            </div>
          </form>

          <p className="text-xs text-muted-foreground">{t(HELP_FOOTER)}</p>
        </SheetContent>
      </Sheet>
    </AssistantContext.Provider>
  );
}

/** The topbar's Help button, shown to those who hold assistant.use. */
export function HelpButton() {
  const user = useAuthStore((s: { user: { role?: string; permissions?: string[] } | null }) => s.user);
  const { open } = useAssistantPanel();
  const { t } = useWords();
  if (!can(user, 'assistant.use')) return null;
  return (
    <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={open}>
      <HelpCircle className="h-3.5 w-3.5" aria-hidden />
      {t('Help')}
    </Button>
  );
}
