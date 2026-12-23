import { z } from 'zod';
import { AppError } from '../../common/errors';

/**
 * The box's side of the relay contract (docs/33). The relay is the developer's Cloudflare Worker: it holds
 * the free model's key, enforces the shared daily quota and keeps the stuck-point insights. Messages use
 * the OpenAI chat-completions shape, which every free provider accepts, so the model can change without a
 * store update. Only scrubbed text may be put in a body (scrub.ts).
 */

/**
 * Where the relay lives. Set before the first release that ships Help (the owner picks the address when
 * deploying the Worker); ASSISTANT_RELAY_URL overrides it for development and tests. Empty = not connected.
 */
export const DEFAULT_RELAY_URL = '';

export const relayUrl = (): string => (process.env['ASSISTANT_RELAY_URL'] ?? DEFAULT_RELAY_URL).replace(/\/+$/, '');

const ToolCall = z.object({
  id: z.string(),
  type: z.literal('function').catch('function'),
  function: z.object({ name: z.string(), arguments: z.string() }),
});
export type ToolCall = z.infer<typeof ToolCall>;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface Tool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface RelayChatBody {
  messages: ChatMessage[];
  tools?: Tool[];
  meta: { version: string; screen: string; error_code?: string; question: string; insight_id?: string };
}

/** What a free model sends back is not to be trusted: any part of the wrong shape reads as absent. */
const RelayReply = z.object({
  message: z
    .object({ content: z.string().nullable().catch(null), tool_calls: z.array(ToolCall).optional().catch(undefined) })
    .catch({ content: null }),
  insight_id: z.string().catch(''),
});
export type RelayReply = z.infer<typeof RelayReply>;

const TIMEOUT_MS = 60_000;

export const AssistantErrors = {
  OFF: () => new AppError('ASSISTANT_OFF', 'Help is switched off. The owner can switch it on in Settings → Assistant.', 409),
  NOT_CONNECTED: () =>
    new AppError('ASSISTANT_NOT_CONNECTED', 'Help is not connected. The owner should check the connection code in Settings → Assistant.', 409),
  OFFLINE: () => new AppError('ASSISTANT_OFFLINE', 'Help cannot be reached right now. Everything else in ColdChain keeps working.', 503),
  DAILY_LIMIT: () => new AppError('DAILY_LIMIT_REACHED', "Today's free questions are used up. Try again tomorrow.", 429),
};

/** POST a JSON body to the relay with the store's token. Maps the relay's refusals to the box's codes. */
export async function postToRelay(token: string, path: string, body: unknown, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const base = relayUrl();
  if (!base) throw AssistantErrors.NOT_CONNECTED();
  let res: Response;
  try {
    // ponytail: one overall timeout; a refused or unreachable host fails fast on its own. Add a health ping if real offline hangs.
    res = await fetchImpl(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw AssistantErrors.OFFLINE();
  }
  if (res.status === 429) throw AssistantErrors.DAILY_LIMIT();
  if (res.status === 401 || res.status === 403) throw AssistantErrors.NOT_CONNECTED();
  if (!res.ok) throw AssistantErrors.OFFLINE();
  return res;
}

export async function callRelay(token: string, body: RelayChatBody, fetchImpl: typeof fetch = fetch): Promise<RelayReply> {
  const res = await postToRelay(token, '/v1/chat', body, fetchImpl);
  try {
    return RelayReply.parse(await res.json());
  } catch {
    throw AssistantErrors.OFFLINE();
  }
}
