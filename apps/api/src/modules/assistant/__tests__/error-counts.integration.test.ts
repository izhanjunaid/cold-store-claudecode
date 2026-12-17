import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { PrismaClient, Prisma } from '@coldchain/db';
import { addDays, businessDate, fromIsoDate } from '@coldchain/shared';
import { getTestApp, closeTestApp, loginAsRole, authHeaders, TEST_FACILITY_ID } from '../../../test/helpers';
import { sendErrorCounts, clearErrorCountCache } from '../error-counts';

const prisma = new PrismaClient();
let app: FastifyInstance;
let ownerToken: string;
let operatorToken: string;
const MISSING_LOT = '00000000-0000-0000-0000-00000000dead';
const TOKEN = 'tok_error_counts_0123456789abcdef';

let posted: { path: string; body: any }[] = [];
let relayStatus = 204;
let relay: Server;

async function setAssistant(value: Record<string, unknown> | null) {
  const f = await prisma.facility.findUniqueOrThrow({ where: { id: TEST_FACILITY_ID }, select: { settings: true } });
  const s = { ...((f.settings as Record<string, unknown>) ?? {}) };
  if (value === null) delete s['assistant'];
  else s['assistant'] = value;
  await prisma.facility.update({ where: { id: TEST_FACILITY_ID }, data: { settings: s as Prisma.InputJsonValue } });
  clearErrorCountCache();
}

const rows = () => prisma.apiErrorDaily.findMany({ where: { facilityId: TEST_FACILITY_ID } });
const getMissingLot = (token: string) => app.inject({ method: 'GET', url: `/v1/lots/${MISSING_LOT}`, headers: authHeaders(token) });

/** The count is written after the response, without making it wait: poll briefly. */
async function eventually<T>(read: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 40; i++) {
    const v = await read();
    if (ok(v)) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  return read();
}

beforeAll(async () => {
  app = await getTestApp();
  relay = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      posted.push({ path: req.url ?? '', body: raw ? JSON.parse(raw) : {} });
      res.writeHead(relayStatus);
      res.end();
    });
  });
  await new Promise<void>((r) => relay.listen(0, '127.0.0.1', () => r()));
  process.env['ASSISTANT_RELAY_URL'] = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  ownerToken = (await loginAsRole(app, 'OWNER')).accessToken;
  operatorToken = (await loginAsRole(app, 'OPERATOR')).accessToken;
  await prisma.apiErrorDaily.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
  await setAssistant(null);
});

afterAll(async () => {
  delete process.env['ASSISTANT_RELAY_URL'];
  await new Promise((r) => relay.close(() => r(null)));
  await prisma.apiErrorDaily.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
  await setAssistant(null);
  await prisma.$disconnect();
  await closeTestApp();
});

beforeEach(() => {
  posted = [];
  relayStatus = 204;
});

describe('error counts (docs/33)', () => {
  it('counts nothing while Help is off', async () => {
    expect((await getMissingLot(operatorToken)).statusCode).toBe(404);
    await new Promise((r) => setTimeout(r, 300));
    expect(await rows()).toHaveLength(0);
  });

  it('counts refusals per day, route pattern and code while Help is on', async () => {
    await setAssistant({ enabled: true });
    await getMissingLot(operatorToken);
    await getMissingLot(operatorToken);
    const r = await eventually(rows, (x) => x[0]?.count === 2);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ route: '/v1/lots/:id', code: 'LOT_NOT_FOUND', count: 2, sentAt: null });
    expect(r[0]!.day.toISOString().slice(0, 10)).toBe(businessDate());
  });

  it('a request with no signed-in user is not counted', async () => {
    const before = (await rows()).reduce((n, x) => n + x.count, 0);
    expect((await app.inject({ method: 'GET', url: `/v1/lots/${MISSING_LOT}` })).statusCode).toBe(401);
    await new Promise((r) => setTimeout(r, 300));
    expect((await rows()).reduce((n, x) => n + x.count, 0)).toBe(before);
  });

  it('the Help routes are counted like any other', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/assistant/ask',
      headers: authHeaders(operatorToken),
      payload: { history: [{ role: 'user', text: 'hi' }], page: { path: '/', title: 'x' }, screens: [] },
    });
    expect(res.statusCode).toBe(409); // on, but no relay token: ASSISTANT_OFF
    const r = await eventually(rows, (x) => x.some((y) => y.route === '/v1/assistant/ask'));
    expect(r.find((y) => y.route === '/v1/assistant/ask')).toMatchObject({ code: 'ASSISTANT_OFF', count: 1 });
  });

  it("sends earlier days once, marks them sent, and keeps today's for later", async () => {
    await prisma.apiErrorDaily.deleteMany({ where: { facilityId: TEST_FACILITY_ID } });
    const yesterday = addDays(businessDate(), -1);
    await prisma.apiErrorDaily.create({
      data: { facilityId: TEST_FACILITY_ID, day: fromIsoDate(yesterday), route: '/v1/parties', code: 'FORBIDDEN', count: 3 },
    });
    await prisma.apiErrorDaily.create({
      data: { facilityId: TEST_FACILITY_ID, day: fromIsoDate(businessDate()), route: '/v1/parties', code: 'FORBIDDEN', count: 1 },
    });
    const res = await app.inject({
      method: 'PATCH',
      url: '/v1/facilities/me',
      headers: authHeaders(ownerToken),
      payload: { settings: { assistant: { enabled: true, relay_token: TOKEN } } },
    });
    expect(res.statusCode, res.body).toBe(200);
    clearErrorCountCache();

    expect(await sendErrorCounts(app)).toBe(1);
    expect(posted).toEqual([{ path: '/v1/error-counts', body: { rows: [{ day: yesterday, route: '/v1/parties', code: 'FORBIDDEN', count: 3 }] } }]);
    const r = await rows();
    expect(r.find((x) => x.day.toISOString().slice(0, 10) === yesterday)!.sentAt).not.toBeNull();
    expect(r.find((x) => x.day.toISOString().slice(0, 10) === businessDate())!.sentAt).toBeNull();

    posted = [];
    expect(await sendErrorCounts(app)).toBe(0);
    expect(posted).toHaveLength(0);
  });

  it('a relay that cannot take them leaves them unsent', async () => {
    const twoDaysAgo = addDays(businessDate(), -2);
    await prisma.apiErrorDaily.create({
      data: { facilityId: TEST_FACILITY_ID, day: fromIsoDate(twoDaysAgo), route: '/v1/lots', code: 'VALIDATION_ERROR', count: 1 },
    });
    relayStatus = 503;
    expect(await sendErrorCounts(app)).toBe(0);
    const row = (await rows()).find((x) => x.day.toISOString().slice(0, 10) === twoDaysAgo)!;
    expect(row.sentAt).toBeNull();
  });
});
