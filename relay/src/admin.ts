import { createRemoteJWKSet, jwtVerify } from 'jose';
import { sha256Hex, utcDay, type Env } from './relay';

/**
 * The developer's page (docs/33), behind Cloudflare Access. The Worker checks the Access token itself
 * as well, so the page stays closed even if Access were misconfigured; every POST must also come from
 * this page's own origin.
 */

export type AccessVerifier = (jwt: string, env: Env) => Promise<boolean>;

let jwks: { domain: string; set: ReturnType<typeof createRemoteJWKSet> } | null = null;

export const verifyAccessJwt: AccessVerifier = async (jwt, env) => {
  if (!jwks || jwks.domain !== env.ACCESS_TEAM_DOMAIN) {
    jwks = { domain: env.ACCESS_TEAM_DOMAIN, set: createRemoteJWKSet(new URL(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`)) };
  }
  try {
    await jwtVerify(jwt, jwks.set, { issuer: `https://${env.ACCESS_TEAM_DOMAIN}`, audience: env.ACCESS_AUD });
    return true;
  } catch {
    return false;
  }
};

export const esc = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const page = (title: string, body: string) =>
  new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font:14px system-ui;margin:24px;max-width:1200px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:4px 6px;text-align:left;vertical-align:top}th{background:#f5f5f5}nav a{margin-right:12px}.bad{background:#fff1f0}</style>
</head><body><nav><a href="/admin">Stores</a><a href="/admin/questions">Questions</a><a href="/admin/errors">Errors</a></nav><h1>${esc(title)}</h1>${body}</body></html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  );

const forbidden = () => new Response('Forbidden', { status: 403 });

export async function handleAdmin(req: Request, env: Env, verify: AccessVerifier = verifyAccessJwt): Promise<Response> {
  const jwt = req.headers.get('cf-access-jwt-assertion');
  if (!jwt || !(await verify(jwt, env))) return forbidden();
  const url = new URL(req.url);
  if (req.method === 'POST' && req.headers.get('origin') !== url.origin) return forbidden();

  if (req.method === 'POST' && url.pathname === '/admin/stores') {
    const name = String((await req.formData()).get('name') ?? '').trim().slice(0, 100);
    if (!name) return page('Stores', '<p>A store needs a name.</p>');
    const token = (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, '');
    await env.DB.prepare('INSERT INTO stores (id, name, token_hash, enabled, created_at) VALUES (?, ?, ?, 1, ?)')
      .bind(crypto.randomUUID(), name, await sha256Hex(token), new Date().toISOString())
      .run();
    return page(
      `Connection code for ${name}`,
      `<p>Copy this code now and enter it in that store's Settings → Assistant. It is not shown again.</p><p><code data-token="${token}">${token}</code></p><p><a href="/admin">Back</a></p>`,
    );
  }

  const disable = /^\/admin\/stores\/([0-9a-f-]{1,64})\/disable$/.exec(url.pathname);
  if (req.method === 'POST' && disable) {
    await env.DB.prepare('UPDATE stores SET enabled = 0 WHERE id = ?').bind(disable[1]).run();
    return Response.redirect(`${url.origin}/admin`, 303);
  }

  if (req.method !== 'GET') return new Response('Not found', { status: 404 });

  if (url.pathname === '/admin/questions') {
    const days = Math.min(90, Math.max(1, Number(url.searchParams.get('days')) || 7));
    const storeFilter = url.searchParams.get('store');
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const { results } = await env.DB.prepare(
      `SELECT i.created_at, s.name AS store, i.version, i.screen, i.error_code, i.question, i.status, i.model, i.helpful
         FROM insights i JOIN stores s ON s.id = i.store_id
        WHERE i.created_at >= ? AND (? IS NULL OR i.store_id = ?)
        ORDER BY CASE WHEN i.helpful = 0 THEN 0 ELSE 1 END, i.created_at DESC
        LIMIT 500`,
    )
      .bind(since, storeFilter, storeFilter)
      .all<Record<string, unknown>>();
    const rows = results
      .map(
        (r) =>
          `<tr class="${r['helpful'] === 0 ? 'bad' : ''}"><td>${esc(r['created_at'])}</td><td>${esc(r['store'])}</td><td>${esc(r['version'])}</td><td>${esc(r['screen'])}</td><td>${esc(r['error_code'])}</td><td dir="auto">${esc(r['question'])}</td><td>${esc(r['status'])}</td><td>${esc(r['model'])}</td><td>${r['helpful'] === 1 ? '👍' : r['helpful'] === 0 ? '👎' : ''}</td></tr>`,
      )
      .join('');
    return page(
      `Questions, last ${days} days`,
      `<p>👎 first, then newest. Names and numbers were removed on each store's box.</p><table><tr><th>When (UTC)</th><th>Store</th><th>Version</th><th>Screen</th><th>Error on screen</th><th>Question</th><th>Status</th><th>Model</th><th>Helpful</th></tr>${rows}</table>`,
    );
  }

  if (url.pathname === '/admin/errors') {
    const days = Math.min(365, Math.max(1, Number(url.searchParams.get('days')) || 30));
    const since = utcDay(new Date(Date.now() - days * 86_400_000));
    const { results } = await env.DB.prepare(
      `SELECT code, route, SUM(count) AS total, COUNT(DISTINCT store_id) AS stores
         FROM error_counts WHERE day >= ? GROUP BY code, route ORDER BY total DESC LIMIT 200`,
    )
      .bind(since)
      .all<Record<string, unknown>>();
    const rows = results
      .map((r) => `<tr><td>${esc(r['code'])}</td><td>${esc(r['route'])}</td><td>${esc(r['total'])}</td><td>${esc(r['stores'])}</td></tr>`)
      .join('');
    return page(
      `Refusals, last ${days} days`,
      `<table><tr><th>Code</th><th>Route</th><th>Times</th><th>Stores</th></tr>${rows}</table>`,
    );
  }

  if (url.pathname === '/admin') {
    const { results } = await env.DB.prepare('SELECT id, name, enabled, created_at FROM stores ORDER BY created_at').all<Record<string, unknown>>();
    const used = (await env.DB.prepare('SELECT count FROM usage WHERE day = ?').bind(utcDay()).first<number>('count')) ?? 0;
    const rows = results
      .map(
        (s) =>
          `<tr><td>${esc(s['name'])}</td><td>${esc(s['created_at'])}</td><td>${s['enabled'] ? 'on' : 'off'}</td><td>${
            s['enabled']
              ? `<form method="post" action="/admin/stores/${esc(s['id'])}/disable"><button>Switch off</button></form>`
              : ''
          }</td></tr>`,
      )
      .join('');
    return page(
      'Stores',
      `<p>Free requests used today (UTC): ${esc(used)} of ${esc(env.DAILY_LIMIT)}.</p>
<table><tr><th>Store</th><th>Added</th><th>Help</th><th></th></tr>${rows}</table>
<h2>Add a store</h2><form method="post" action="/admin/stores"><input name="name" placeholder="Store name" maxlength="100" required> <button>Create connection code</button></form>`,
    );
  }

  return new Response('Not found', { status: 404 });
}
