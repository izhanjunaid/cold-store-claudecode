/**
 * The Help assistant's relay (docs/33). Each store's box sends only text it has already scrubbed of
 * names and numbers. The relay holds the free model's key, counts every upstream request against the
 * free account's daily limit (shared by all stores), records the questions for the developer, and fails
 * over between upstreams on any failure but a 429: the free limit covers the whole account, so a 429 from one model
 * would come from every model of that provider too.
 */

export interface Env {
  DB: D1Database;
  /** Upstream requests per UTC day, across every store (OpenRouter's free account: 50). */
  DAILY_LIMIT: string;
  /** JSON: Upstream[], tried in order. */
  UPSTREAMS: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  [secret: string]: unknown;
}

export interface Upstream {
  name: string;
  url: string;
  model: string;
  /** The name of the secret holding this upstream's API key. */
  key_secret: string;
}

const MAX_BODY = 200_000;
const MAX_QUESTION = 4000;
const MAX_TOKENS = 2000;

export const utcDay = (d = new Date()): string => d.toISOString().slice(0, 10);

export const jsonError = (status: number, code: string): Response => Response.json({ error: { code } }, { status });

export async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The calling store, or the refusal to send back. */
async function storeOf(req: Request, env: Env): Promise<{ id: string } | Response> {
  const token = /^Bearer (.{16,200})$/.exec(req.headers.get('authorization') ?? '')?.[1];
  if (!token) return jsonError(401, 'STORE_UNKNOWN');
  const row = await env.DB.prepare('SELECT id, enabled FROM stores WHERE token_hash = ?')
    .bind(await sha256Hex(token))
    .first<{ id: string; enabled: number }>();
  if (!row) return jsonError(401, 'STORE_UNKNOWN');
  if (!row.enabled) return jsonError(403, 'STORE_DISABLED');
  return { id: row.id };
}

async function readJson(req: Request): Promise<Record<string, any> | null> {
  const raw = await req.text();
  if (raw.length > MAX_BODY) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

const str = (v: unknown, max: number): string | null => (typeof v === 'string' ? v.slice(0, max) : null);

export async function handleChat(req: Request, env: Env, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const store = await storeOf(req, env);
  if (store instanceof Response) return store;
  const body = await readJson(req);
  const meta = body?.['meta'];
  if (
    !body ||
    !Array.isArray(body['messages']) ||
    body['messages'].length === 0 ||
    typeof meta?.question !== 'string' ||
    meta.question.length > MAX_QUESTION
  ) {
    return jsonError(400, 'BAD_REQUEST');
  }

  const continuation = typeof meta.insight_id === 'string' && meta.insight_id !== '';
  const insightId: string = continuation ? meta.insight_id : crypto.randomUUID();
  const setStatus = (status: string, model: string | null = null) =>
    env.DB.prepare('UPDATE insights SET status = ?, model = COALESCE(?, model) WHERE id = ? AND store_id = ?')
      .bind(status, model, insightId, store.id)
      .run();

  if (!continuation) {
    await env.DB.prepare(
      'INSERT INTO insights (id, store_id, created_at, version, screen, error_code, question, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(insightId, store.id, new Date().toISOString(), str(meta.version, 50), str(meta.screen, 300), str(meta.error_code, 80), meta.question, 'pending')
      .run();
  }

  const limit = Number(env.DAILY_LIMIT) || 50;
  const day = utcDay();
  const used = await env.DB.prepare(
    'INSERT INTO usage (day, count) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET count = count + 1 RETURNING count',
  )
    .bind(day)
    .first<number>('count');
  if ((used ?? 0) > limit) {
    await setStatus('limit');
    return jsonError(429, 'DAILY_LIMIT_REACHED');
  }

  const upstreams = JSON.parse(env.UPSTREAMS) as Upstream[];
  for (const u of upstreams) {
    let res: Response;
    try {
      res = await fetchImpl(u.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${String(env[u.key_secret] ?? '')}` },
        body: JSON.stringify({
          model: u.model,
          messages: body['messages'],
          ...(Array.isArray(body['tools']) ? { tools: body['tools'] } : {}),
          max_tokens: MAX_TOKENS,
        }),
      });
    } catch {
      continue; // unreachable: try the next upstream
    }
    if (res.status === 429) {
      if (!/per[-_ ]day/i.test(await res.text())) {
        // A busy minute, not a spent day: the store shows "try again in a few minutes".
        await setStatus('busy');
        return jsonError(503, 'UPSTREAM_BUSY');
      }
      await env.DB.prepare('UPDATE usage SET count = ? WHERE day = ?').bind(limit, day).run();
      await setStatus('limit');
      return jsonError(429, 'DAILY_LIMIT_REACHED');
    }
    if (!res.ok) continue;
    let message: { content?: string | null; tool_calls?: unknown[] } | undefined;
    try {
      message = ((await res.json()) as { choices?: { message?: typeof message }[] }).choices?.[0]?.message;
    } catch {
      message = undefined;
    }
    if (!message) continue; // a provider error sent with 200
    await setStatus('answered', u.model);
    return Response.json({
      message: { content: message.content ?? null, ...(Array.isArray(message.tool_calls) ? { tool_calls: message.tool_calls } : {}) },
      insight_id: insightId,
    });
  }
  await setStatus('failed');
  return jsonError(502, 'UPSTREAM_FAILED');
}

export async function handleFeedback(req: Request, env: Env): Promise<Response> {
  const store = await storeOf(req, env);
  if (store instanceof Response) return store;
  const body = await readJson(req);
  if (!body || typeof body['insight_id'] !== 'string' || typeof body['helpful'] !== 'boolean') return jsonError(400, 'BAD_REQUEST');
  await env.DB.prepare('UPDATE insights SET helpful = ? WHERE id = ? AND store_id = ?')
    .bind(body['helpful'] ? 1 : 0, body['insight_id'], store.id)
    .run();
  return new Response(null, { status: 204 });
}

export async function handleErrorCounts(req: Request, env: Env): Promise<Response> {
  const store = await storeOf(req, env);
  if (store instanceof Response) return store;
  const body = await readJson(req);
  const rows = body?.['rows'];
  if (!Array.isArray(rows) || rows.length > 1000) return jsonError(400, 'BAD_REQUEST');
  const valid = rows.filter(
    (r: any) =>
      /^\d{4}-\d{2}-\d{2}$/.test(r?.day) &&
      typeof r?.route === 'string' &&
      r.route.length <= 200 &&
      typeof r?.code === 'string' &&
      r.code.length <= 80 &&
      Number.isInteger(r?.count) &&
      r.count >= 0,
  );
  if (valid.length !== rows.length) return jsonError(400, 'BAD_REQUEST');
  // Setting the count (not adding) makes a re-sent day harmless.
  await env.DB.batch(
    valid.map((r: any) =>
      env.DB.prepare(
        'INSERT INTO error_counts (store_id, day, route, code, count) VALUES (?, ?, ?, ?, ?) ON CONFLICT(store_id, day, route, code) DO UPDATE SET count = excluded.count',
      ).bind(store.id, r.day, r.route, r.code, r.count),
    ),
  );
  return new Response(null, { status: 204 });
}
