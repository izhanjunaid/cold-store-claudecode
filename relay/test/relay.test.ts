import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeD1 } from './d1';
import { handleChat, handleFeedback, handleErrorCounts, sha256Hex, utcDay, type Env } from '../src/relay';
import { handleAdmin } from '../src/admin';

const TOKEN = 'store-token-0123456789abcdef';
const OTHER_TOKEN = 'other-token-0123456789abcdef';
const UPSTREAMS = [
  { name: 'a', url: 'https://up-a.test/chat/completions', model: 'model-a:free', key_secret: 'KEY_A' },
  { name: 'b', url: 'https://up-b.test/chat/completions', model: 'model-b:free', key_secret: 'KEY_B' },
];

let db: ReturnType<typeof makeD1>;
let env: Env;

beforeEach(async () => {
  db = makeD1();
  env = {
    DB: db as unknown as Env['DB'],
    DAILY_LIMIT: '50',
    UPSTREAMS: JSON.stringify(UPSTREAMS),
    ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
    KEY_A: 'secret-a',
    KEY_B: 'secret-b',
  };
  const now = new Date().toISOString();
  db.raw.prepare('INSERT INTO stores (id, name, token_hash, enabled, created_at) VALUES (?, ?, ?, 1, ?)').run('s1', 'Lahore', await sha256Hex(TOKEN), now);
  db.raw.prepare('INSERT INTO stores (id, name, token_hash, enabled, created_at) VALUES (?, ?, ?, 1, ?)').run('s2', 'Multan', await sha256Hex(OTHER_TOKEN), now);
});

const chatBody = (meta: Record<string, unknown> = {}) => ({
  messages: [
    { role: 'system', content: 'rules' },
    { role: 'user', content: 'nikasi kaise?' },
  ],
  tools: [{ type: 'function', function: { name: 'read_guide', description: 'd', parameters: {} } }],
  meta: { version: 'v1', screen: '/dispatch', question: 'nikasi kaise?', ...meta },
});

const post = (path: string, body: unknown, token = TOKEN, headers: Record<string, string> = {}) =>
  new Request(`https://relay.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers },
    body: JSON.stringify(body),
  });

const ok = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), { status: 200 });

const insights = () => db.raw.prepare('SELECT * FROM insights ORDER BY created_at').all() as Record<string, unknown>[];

describe('POST /v1/chat', () => {
  it('refuses an unknown token (401) and a disabled store (403)', async () => {
    const up = vi.fn();
    expect((await handleChat(post('/v1/chat', chatBody(), 'nope-nope-nope-nope'), env, up)).status).toBe(401);
    db.raw.prepare('UPDATE stores SET enabled = 0 WHERE id = ?').run('s1');
    const res = await handleChat(post('/v1/chat', chatBody()), env, up);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('STORE_DISABLED');
    expect(up).not.toHaveBeenCalled();
  });

  it('answers through the first upstream with its own key, never forwarding meta, and records the question', async () => {
    const up = vi.fn(async () => ok('Use Find a lot.'));
    const res = await handleChat(post('/v1/chat', chatBody()), env, up);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { message: { content: string }; insight_id: string };
    expect(body.message.content).toBe('Use Find a lot.');
    const [url, init] = up.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(UPSTREAMS[0]!.url);
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer secret-a');
    const sent = JSON.parse(init.body as string);
    expect(sent.model).toBe('model-a:free');
    expect(sent.meta).toBeUndefined();
    expect(sent.tools).toHaveLength(1);
    expect(insights()).toEqual([
      expect.objectContaining({ id: body.insight_id, store_id: 's1', screen: '/dispatch', question: 'nikasi kaise?', status: 'answered', model: 'model-a:free' }),
    ]);
  });

  it('the 51st request of the UTC day is refused without calling upstream', async () => {
    db.raw.prepare('INSERT INTO usage (day, count) VALUES (?, 50)').run(utcDay());
    const up = vi.fn();
    const res = await handleChat(post('/v1/chat', chatBody()), env, up);
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('DAILY_LIMIT_REACHED');
    expect(up).not.toHaveBeenCalled();
    expect(insights()[0]).toMatchObject({ status: 'limit' });
  });

  it("an upstream's daily-limit 429 is passed on, and the next request is refused without calling upstream", async () => {
    const up = vi.fn(async () => new Response('{"error":{"message":"Rate limit exceeded: free-models-per-day"}}', { status: 429 }));
    expect((await handleChat(post('/v1/chat', chatBody()), env, up)).status).toBe(429);
    expect(up).toHaveBeenCalledTimes(1); // no failover on a 429: the free limit covers the whole account
    expect((await handleChat(post('/v1/chat', chatBody()), env, up)).status).toBe(429);
    expect(up).toHaveBeenCalledTimes(1);
  });

  it('a per-minute 429 says busy, never that the day is used up, and the next question is tried', async () => {
    const up = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"Rate limit exceeded: free-models-per-min"}}', { status: 429 }))
      .mockResolvedValueOnce(ok('a minute later'));
    const res = await handleChat(post('/v1/chat', chatBody()), env, up);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('UPSTREAM_BUSY');
    expect(up).toHaveBeenCalledTimes(1); // the limit covers the whole account
    expect(insights()[0]).toMatchObject({ status: 'busy' });
    expect((await handleChat(post('/v1/chat', chatBody()), env, up)).status).toBe(200);
  });

  it('fails over to the next upstream on a 5xx', async () => {
    const up = vi.fn(async (url: string) => (url === UPSTREAMS[0]!.url ? new Response('down', { status: 503 }) : ok('from b')));
    const res = await handleChat(post('/v1/chat', chatBody()), env, up as unknown as typeof fetch);
    expect(res.status).toBe(200);
    expect(insights()[0]).toMatchObject({ status: 'answered', model: 'model-b:free' });
  });

  it('when every upstream fails it answers 502 and marks the question failed', async () => {
    const up = vi.fn(async () => new Response('{"error":"bad"}', { status: 200 })); // no choices: a provider error
    const res = await handleChat(post('/v1/chat', chatBody()), env, up);
    expect(res.status).toBe(502);
    expect(insights()[0]).toMatchObject({ status: 'failed' });
  });

  it('a continuation with meta.insight_id records no new question', async () => {
    const up = vi.fn(async () => ok('done'));
    const first = (await (await handleChat(post('/v1/chat', chatBody()), env, up)).json()) as { insight_id: string };
    await handleChat(post('/v1/chat', chatBody({ insight_id: first.insight_id })), env, up);
    expect(insights()).toHaveLength(1);
  });

  it('refuses a malformed body', async () => {
    const up = vi.fn();
    expect((await handleChat(post('/v1/chat', { messages: [] }), env, up)).status).toBe(400);
    expect((await handleChat(post('/v1/chat', chatBody({ question: 'x'.repeat(4001) })), env, up)).status).toBe(400);
    expect(up).not.toHaveBeenCalled();
  });
});

describe('POST /v1/feedback and /v1/error-counts', () => {
  it("sets helpful only on the caller's own store's question", async () => {
    const up = vi.fn(async () => ok('x'));
    const { insight_id } = (await (await handleChat(post('/v1/chat', chatBody()), env, up)).json()) as { insight_id: string };
    expect((await handleFeedback(post('/v1/feedback', { insight_id, helpful: false }, OTHER_TOKEN), env)).status).toBe(204);
    expect(insights()[0]!.helpful).toBeNull();
    expect((await handleFeedback(post('/v1/feedback', { insight_id, helpful: false }), env)).status).toBe(204);
    expect(insights()[0]!.helpful).toBe(0);
  });

  it('error counts posted twice keep the same count', async () => {
    const rows = { rows: [{ day: '2026-12-16', route: '/v1/lots/:id', code: 'LOT_NOT_FOUND', count: 3 }] };
    expect((await handleErrorCounts(post('/v1/error-counts', rows), env)).status).toBe(204);
    expect((await handleErrorCounts(post('/v1/error-counts', rows), env)).status).toBe(204);
    expect(db.raw.prepare('SELECT count FROM error_counts').all()).toEqual([{ count: 3 }]);
  });
});

describe('/admin', () => {
  const allow = async () => true;
  const deny = async () => false;
  const get = (path: string, headers: Record<string, string> = {}) =>
    new Request(`https://relay.test${path}`, { headers: { 'cf-access-jwt-assertion': 'jwt', ...headers } });

  it('needs a valid Access token', async () => {
    expect((await handleAdmin(new Request('https://relay.test/admin'), env, allow)).status).toBe(403);
    expect((await handleAdmin(get('/admin'), env, deny)).status).toBe(403);
    expect((await handleAdmin(get('/admin'), env, allow)).status).toBe(200);
  });

  it('refuses a POST from another origin', async () => {
    const req = new Request('https://relay.test/admin/stores', {
      method: 'POST',
      headers: { 'cf-access-jwt-assertion': 'jwt', origin: 'https://evil.test', 'content-type': 'application/x-www-form-urlencoded' },
      body: 'name=Evil',
    });
    expect((await handleAdmin(req, env, allow)).status).toBe(403);
  });

  it('creates a store and shows its token once', async () => {
    const req = new Request('https://relay.test/admin/stores', {
      method: 'POST',
      headers: { 'cf-access-jwt-assertion': 'jwt', origin: 'https://relay.test', 'content-type': 'application/x-www-form-urlencoded' },
      body: 'name=Okara',
    });
    const res = await handleAdmin(req, env, allow);
    expect(res.status).toBe(200);
    const token = /data-token="([0-9a-f]{64})"/.exec(await res.text())![1]!;
    const row = db.raw.prepare('SELECT token_hash FROM stores WHERE name = ?').get('Okara') as { token_hash: string };
    expect(row.token_hash).toBe(await sha256Hex(token));
  });

  it('escapes what people typed', async () => {
    const up = vi.fn(async () => ok('x'));
    await handleChat(post('/v1/chat', chatBody({ question: '<script>alert(1)</script>' })), env, up);
    const html = await (await handleAdmin(get('/admin/questions'), env, allow)).text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
