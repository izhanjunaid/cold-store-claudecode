/** Help conversations are kept per person in this browser tab (docs/33). No imports: the auth store uses it. */
export const ASSISTANT_STORAGE_PREFIX = 'coldchain.assistant.';

/** Forget every Help conversation kept in this tab. Called on sign-out: a munshi's PC is shared. */
export function clearAssistantConversation(): void {
  try {
    for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
      const k = window.sessionStorage.key(i);
      if (k?.startsWith(ASSISTANT_STORAGE_PREFIX)) window.sessionStorage.removeItem(k);
    }
  } catch {
    /* storage unavailable: nothing kept */
  }
}
