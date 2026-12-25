import { useSyncExternalStore } from 'react';

/** The last refusal the API gave this page, so Help can explain it (docs/33). Kept in memory only. */
export interface LastApiError {
  code: string | null;
  message: string;
  at: number;
}

const FRESH_MS = 10 * 60_000;
let last: LastApiError | null = null;
const listeners = new Set<() => void>();

/** null forgets it: on sign-out, so the next person on a shared PC never carries it into Help. */
export function setLastApiError(e: LastApiError | null): void {
  last = e;
  listeners.forEach((fn) => fn());
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

/** The last error, if it happened in the last ten minutes. */
export function useLastApiError(): LastApiError | null {
  const e = useSyncExternalStore(subscribe, () => last, () => null);
  return e && Date.now() - e.at < FRESH_MS ? e : null;
}
