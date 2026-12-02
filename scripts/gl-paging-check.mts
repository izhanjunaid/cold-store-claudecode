// General-ledger paging on season-sized data (docs/32 Stage 10): every line on exactly one page,
// and each page's running balance carrying on from the page before. Calls the service directly,
// so no API need be running. scripts/migration-proof.sh runs it on the store it has updated:
//   cd apps/api && DATABASE_URL=<that store> pnpm exec tsx ../../scripts/gl-paging-check.mts
// Only volume shows the fault it guards against (lines that tie in the page order coming back in
// a different order on different pages): before the fix, 2,386 of 13,674 lines were wrong.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const api = new URL('../apps/api/', import.meta.url);
const req = createRequire(new URL('package.json', api));
const load = (p: string) => import(pathToFileURL(p).href);
const { PrismaClient } = await load(req.resolve('@coldchain/db'));
const { GlService } = await import(new URL('src/modules/accounting/gl.service.ts', api).href);

const db = new PrismaClient();
const gl = new GlService(db);
const FAC = '00000000-0000-0000-0000-000000000001';
const q = { account_code: '1110', date_from: '2026-06-01', date_to: '2026-06-30', book_type: 'PACCI' };
type Line = { entry_id: string; debit_pkr: number; credit_pkr: number; balance_pkr: number };

const whole = await gl.getAccountLedger(FAC, q);
const per = 500;
const pages = Math.ceil(whole.total_lines / per);
const key = (e: Line) => `${e.entry_id}|${e.debit_pkr}|${e.credit_pkr}`;
const count = new Map<string, number>();
for (const e of whole.entries as Line[]) count.set(key(e), (count.get(key(e)) ?? 0) + 1);

let last = whole.opening_balance_pkr;
let breaks = 0;
let joined = 0;
for (let p = 1; p <= pages; p++) {
  const page = await gl.getAccountLedger(FAC, { ...q, page: p, per_page: per });
  for (const e of page.entries as Line[]) {
    count.set(key(e), (count.get(key(e)) ?? 0) - 1);
    // 1110 is a debit account: a line moves the balance by debit less credit.
    if (Math.abs(e.balance_pkr - Math.round((last + e.debit_pkr - e.credit_pkr) * 100) / 100) > 0.005) breaks++;
    last = e.balance_pkr;
  }
  joined += page.entries.length;
}
const off = [...count.values()].filter((v) => v !== 0).length;
const ok = off === 0 && breaks === 0 && joined === whole.entries.length && Math.abs(last - whole.closing_balance_pkr) < 0.005;
console.log(
  `${ok ? 'ok  ' : 'FAIL'} ${whole.total_lines} lines on ${pages} pages: joined ${joined}, lines missing or doubled ${off}, ` +
    `running-balance breaks ${breaks}, last balance ${last} against closing ${whole.closing_balance_pkr}`,
);
await db.$disconnect();
process.exit(ok ? 0 : 1);
