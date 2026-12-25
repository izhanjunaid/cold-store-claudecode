#!/usr/bin/env node
// The Help assistant's go/no-go test set (docs/33). Asks each question in questions.jsonl through a running
// ColdChain API, as the dev seed user of the question's role, and checks the answer mechanically:
//   must_mention:     at least one of these appears (case-insensitive);
//   must_not_mention: none of these appears ("re:<pattern>" is a regular expression).
// A person still reads every answer, and a native Urdu speaker reads the Urdu and Roman Urdu ones.
//
// Usage: node scripts/assistant-eval/run.mjs --api http://localhost:3001 --label <model> [--from q12]
//        [--facility <id>] [--password admin123]
// The facility must have Help switched on with a connection code (Settings → Assistant). Every question
// uses the relay's shared daily quota; the run stops at the first DAILY_LIMIT_REACHED and can be resumed
// with --from.
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const API = arg('api', 'http://localhost:3001').replace(/\/+$/, '');
const LABEL = arg('label', 'run');
const FROM = arg('from', null);
const FACILITY = arg('facility', '00000000-0000-0000-0000-000000000001');
const PASSWORD = arg('password', 'admin123');

// The dev seed's users (packages/db/prisma/seed.ts).
const EMAILS = {
  OWNER: 'admin@coldchain.pk',
  MANAGER: 'manager@coldchain.pk',
  ACCOUNTANT: 'accountant@coldchain.pk',
  OPERATOR: 'operator@coldchain.pk',
  SECURITY: 'security@coldchain.pk',
};

// ponytail: the screens each role opens with default permissions, copied from the web's nav-config by
// hand; the web sends the real list. Update if the nav changes.
const S = (label, href) => ({ label, href });
const SCREENS = {
  OWNER: [S('Dashboard', '/dashboard'), S('Financial', '/dashboards/financial'), S('Lots', '/lots'), S('Rooms', '/chambers'), S('Commodities', '/commodities'), S('Dispatch Desk', '/dispatch'), S('Gate Pass', '/gate'), S('Invoices', '/invoices'), S('Payments', '/payments'), S('Credit Notes', '/credit-notes'), S('Rate Plans', '/billing/rate-plans'), S('Service Charges', '/billing/service-charges'), S('Parties', '/parties'), S('Loans', '/loans'), S('Accounting', '/accounting'), S('Reports', '/reports'), S('Settings', '/settings')],
  MANAGER: [S('Dashboard', '/dashboard'), S('Lots', '/lots'), S('Rooms', '/chambers'), S('Commodities', '/commodities'), S('Dispatch Desk', '/dispatch'), S('Gate Pass', '/gate'), S('Invoices', '/invoices'), S('Payments', '/payments'), S('Credit Notes', '/credit-notes'), S('Rate Plans', '/billing/rate-plans'), S('Service Charges', '/billing/service-charges'), S('Parties', '/parties'), S('Loans', '/loans'), S('Reports', '/reports')],
  ACCOUNTANT: [S('Dashboard', '/dashboard'), S('Financial', '/dashboards/financial'), S('Invoices', '/invoices'), S('Payments', '/payments'), S('Credit Notes', '/credit-notes'), S('Parties', '/parties'), S('Loans', '/loans'), S('Accounting', '/accounting'), S('Reports', '/reports')],
  OPERATOR: [S('Dashboard', '/dashboard'), S('Lots', '/lots'), S('Rooms', '/chambers'), S('Commodities', '/commodities'), S('Dispatch Desk', '/dispatch'), S('Parties', '/parties')],
  SECURITY: [S('Gate Pass', '/gate')],
};

const questions = readFileSync(join(here, 'questions.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));
const start = FROM ? questions.findIndex((q) => q.id === FROM) : 0;
if (start < 0) throw new Error(`No question ${FROM}`);

const tokens = {};
async function tokenFor(role) {
  if (tokens[role]) return tokens[role];
  const res = await fetch(`${API}/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-facility-id': FACILITY },
    body: JSON.stringify({ email: EMAILS[role], password: PASSWORD }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`Login as ${role} failed: ${JSON.stringify(body.error ?? body)}`);
  return (tokens[role] = body.data.access_token);
}

const matches = (answer, rule) =>
  rule.startsWith('re:') ? new RegExp(rule.slice(3), 'iu').test(answer) : answer.toLowerCase().includes(rule.toLowerCase());

const outDir = join(here, 'results');
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `${new Date().toISOString().slice(0, 10)}-${LABEL}.jsonl`);
if (!FROM) writeFileSync(out, '');

let passed = 0;
let asked = 0;
for (const q of questions.slice(start)) {
  const token = await tokenFor(q.role);
  const res = await fetch(`${API}/v1/assistant/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-facility-id': FACILITY },
    body: JSON.stringify({
      history: [{ role: 'user', text: q.question }],
      page: {
        path: q.path,
        title: q.title ?? q.path,
        ...(q.error_code ? { error_code: q.error_code } : {}),
        ...(q.error_message ? { error_message: q.error_message } : {}),
      },
      screens: SCREENS[q.role] ?? [],
    }),
  });
  const body = await res.json();
  if (body?.error?.code === 'DAILY_LIMIT_REACHED') {
    console.log(`Daily limit reached at ${q.id}. Resume tomorrow with: --label ${LABEL} --from ${q.id}`);
    break;
  }
  const answer = body?.data?.answer ?? '';
  const mention = q.must_mention.length === 0 || q.must_mention.some((r) => matches(answer, r));
  const clean = !q.must_not_mention.some((r) => matches(answer, r));
  const ok = res.ok && mention && clean;
  asked += 1;
  if (ok) passed += 1;
  appendFileSync(
    out,
    `${JSON.stringify({ id: q.id, role: q.role, lang: q.lang, question: q.question, status: res.status, code: body?.error?.code ?? null, answer, mention, clean, ok })}\n`,
  );
  console.log(`${ok ? 'PASS' : 'FAIL'} ${q.id} [${q.role} ${q.lang}]${res.ok ? '' : ` ${res.status} ${body?.error?.code}`}`);
}
console.log(`\n${passed}/${asked} passed mechanically. Results: ${out}`);
