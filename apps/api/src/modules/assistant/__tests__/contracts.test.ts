import { describe, it, expect } from 'vitest';
import {
  ROLES,
  computeEffectivePermissions,
  DEFAULT_FACILITY_SETTINGS,
  AssistantAskRequest,
  UpdateFacilityRequest,
} from '@coldchain/shared';

const ask = (history: { role: 'user' | 'assistant'; text: string }[]) => ({
  history,
  page: { path: '/dispatch', title: 'Dispatch Desk' },
  screens: [{ label: 'Dispatch Desk', href: '/dispatch' }],
});

describe('assistant contracts', () => {
  it('every role holds assistant.use by default', () => {
    for (const role of ROLES) expect(computeEffectivePermissions(role)).toContain('assistant.use');
  });

  it('the assistant starts off', () => {
    expect(DEFAULT_FACILITY_SETTINGS.assistant).toEqual({ enabled: false });
  });

  it('accepts a normal question', () => {
    expect(AssistantAskRequest.safeParse(ask([{ role: 'user', text: 'nikasi kaise karun?' }])).success).toBe(true);
  });

  it('refuses a 4001-character turn', () => {
    expect(AssistantAskRequest.safeParse(ask([{ role: 'user', text: 'x'.repeat(4001) }])).success).toBe(false);
  });

  it('refuses a history that ends with the assistant', () => {
    const h = [
      { role: 'user' as const, text: 'hi' },
      { role: 'assistant' as const, text: 'hello' },
    ];
    expect(AssistantAskRequest.safeParse(ask(h)).success).toBe(false);
  });

  it('a settings update may carry the relay token', () => {
    const r = UpdateFacilityRequest.safeParse({ settings: { assistant: { enabled: true, relay_token: 'a'.repeat(32) } } });
    expect(r.success).toBe(true);
    // z.object strips unknown keys, so success alone proves nothing: the token must survive parsing.
    expect(r.success && (r.data.settings as { assistant?: { relay_token?: string } })?.assistant?.relay_token).toBe('a'.repeat(32));
  });
});
