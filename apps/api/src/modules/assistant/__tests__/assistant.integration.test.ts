import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { PrismaClient, Prisma } from '@coldchain/db';
import { getTestApp, closeTestApp, loginAsRole, authHeaders, TEST_FACILITY_ID } from '../../../test/helpers';
import { withGuardsDisabled } from '../../../test/financial-guards';
import { FALLBACK_ANSWER } from '../prompt';

const prisma = new PrismaClient();
let app: FastifyInstance;
let ownerToken: string;
let operatorToken: string;
let partyId: string;
let lotId: string;

const POTATO_ID = '00000000-0000-0000-0000-000000000100';
const CHAMBER_A = '00000000-0000-0000-0000-000000000300';
const RATE_PLAN_SEASONAL = '00000000-0000-0000-0000-000000000550';
const PARTY = 'Zubair Khan';
const PHONE = '03001234567';
const MARKA = 'ZK-STAR';
const TOKEN = 'tok_assistant_integration_0123456789';

// The stub relay: records every request and answers from a queue (default: a plain answer).
interface Seen { path: string; auth: string | undefined; body: Record<string, any> }
let seen: Seen[] = [];
let replies: { status: number; body: unknown }[] = [];
let relay: Server;
let relayUrl: string;

function startRelay(): Promise<void> {
  relay = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ path: req.url ?? '', auth: req.headers.authorization, body: raw ? JSON.parse(raw) : {} });
      const next = replies.shift() ?? { status: 200, body: { message: { content: 'Plain answer.' }, insight_id: 'ins-1' } };
      res.writeHead(next.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(next.body));
    });
  });
  return new Promise((r) => relay.listen(0, '127.0.0.1', () => r()));
}

const ask = (token: string, text: string, extra: Record<string, unknown> = {}) =>
  app.inject({
    method: 'POST',
    url: '/v1/assistant/ask',
    headers: authHeaders(token),
    payload: {
      history: [{ role: 'user', text }],
      page: { path: '/dispatch', title: 'Dispatch Desk' },
      screens: [{ label: 'Dispatch Desk', href: '/dispatch' }],
      ...extra,
    },
  });

async function setAssistant(value: Record<string, unknown> | null) {
  const f = await prisma.facility.findUniqueOrThrow({ where: { id: TEST_FACILITY_ID }, select: { settings: true } });
  const s = { ...((f.settings as Record<string, unknown>) ?? {}) };
  if (value === null) delete s['assistant'];
  else s['assistant'] = value;
  await prisma.facility.update({ where: { id: TEST_FACILITY_ID }, data: { settings: s as Prisma.InputJsonValue } });
}

async function turnOn() {
  const res = await app.inject({
    method: 'PATCH',
    url: '/v1/facilities/me',
    headers: authHeaders(ownerToken),
    payload: { settings: { assistant: { enabled: true, relay_token: TOKEN } } },
  });
  expect(res.statusCode, res.body).toBe(200);
}

beforeAll(async () => {
  app = await getTestApp();
  await startRelay();
  relayUrl = `http://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  process.env['ASSISTANT_RELAY_URL'] = relayUrl;
  ownerToken = (await loginAsRole(app, 'OWNER')).accessToken;
  operatorToken = (await loginAsRole(app, 'OPERATOR')).accessToken;
  await setAssistant(null);

  const party = await app.inject({
    method: 'POST',
    url: '/v1/parties',
    headers: authHeaders(ownerToken),
    payload: { name: PARTY, party_type: 'FARMER', phone_primary: PHONE, credit_terms_days: 30 },
  });
  expect(party.statusCode, party.body).toBe(201);
  partyId = party.json().data.id;
  const lot = await app.inject({
    method: 'POST',
    url: '/v1/lots',
    headers: authHeaders(ownerToken),
    payload: {
      owner_party_id: partyId,
      commodity_id: POTATO_ID,
      rate_plan_id: RATE_PLAN_SEASONAL,
      chamber_id: CHAMBER_A,
      quantity_bags: 5,
      inbound_date: '2026-12-01',
      marka: MARKA,
    },
  });
  expect(lot.statusCode, lot.body).toBe(201);
  lotId = lot.json().data.id;
}, 60_000);

afterAll(async () => {
  delete process.env['ASSISTANT_RELAY_URL'];
  await new Promise((r) => relay.close(() => r(null)));
  await app.inject({ method: 'POST', url: '/v1/permissions/reset', headers: authHeaders(ownerToken) });
  await setAssistant(null);
  await withGuardsDisabled(prisma, async () => {
    if (lotId) {
      await prisma.ownershipHistory.deleteMany({ where: { lotId } });
      await prisma.lotRackPlacement.deleteMany({ where: { lotId } });
      await prisma.lotMovement.deleteMany({ where: { lotId } });
      await prisma.lot.deleteMany({ where: { id: lotId } });
    }
    if (partyId) await prisma.party.deleteMany({ where: { id: partyId } });
  });
  await prisma.$disconnect();
  await closeTestApp();
}, 60_000);

beforeEach(() => {
  seen = [];
  replies = [];
  process.env['ASSISTANT_RELAY_URL'] = relayUrl;
});

describe('Help assistant: switched off', () => {
  it('answers ASSISTANT_OFF and sends nothing', async () => {
    const res = await ask(operatorToken, 'kaise?');
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ASSISTANT_OFF');
    expect(seen).toHaveLength(0);
  });
});

describe('Help assistant: switched on', () => {
  beforeAll(turnOn);

  it('sends the relay the store token and answers', async () => {
    const res = await ask(operatorToken, 'nikasi kaise karun?');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toEqual({ answer: 'Plain answer.', insight_id: 'ins-1' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.path).toBe('/v1/chat');
    expect(seen[0]!.auth).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]!.body['meta'].question).toBe('nikasi kaise karun?');
    expect(seen[0]!.body['meta'].screen).toBe('/dispatch');
  });

  it("never sends a client's name, phone, marka or amount", async () => {
    replies.push({ status: 200, body: { message: { content: 'ok' }, insight_id: 'ins-2' } });
    const res = await ask(operatorToken, `${PARTY} ka 1,50,000 kyun? ${MARKA} ${PHONE}`, {
      page: { path: `/lots/${lotId}`, title: `Lot ${MARKA} - ${PARTY}`, error_message: `${PARTY} owes 1,50,000` },
    });
    expect(res.statusCode, res.body).toBe(200);
    const sent = JSON.stringify(seen[0]!.body);
    for (const secret of ['Zubair', '150', '1,50,000', MARKA, '0300', lotId]) expect(sent).not.toContain(secret);
  });

  it("never sends a client's first name alone, a short amount or a bag count, in the question or the page's error", async () => {
    const res = await ask(operatorToken, 'Zubair ka 5 lakh udhaar aur 40 bags kahan hain?', {
      page: { path: '/dispatch', title: 'Dispatch Desk', error_code: 'X', error_message: 'Zubair has 45 bags left.' },
    });
    expect(res.statusCode, res.body).toBe(200);
    // The parts that carry what the person typed or saw; the guide and the screen list are the software's own text.
    const { messages, meta } = seen[0]!.body;
    const system: string = messages[0].content;
    const error = system.split('\n').find((l) => l.startsWith('The last error'))!;
    const sent = [messages.at(-1).content, meta.question, error].join('\n');
    expect(sent).toContain('[name 1] ka [num 1] lakh');
    expect(sent.replace(/\[(name|num) \d+\]/g, '')).not.toMatch(/zubair|\d/i);
  });

  it("puts the client's name back into the answer", async () => {
    replies.push({ status: 200, body: { message: { content: '[name 1] ka bill Invoices par hai.' }, insight_id: 'ins-3' } });
    const res = await ask(operatorToken, `${PARTY} ka bill kahan hai?`);
    expect(res.json().data.answer).toBe(`${PARTY} ka bill Invoices par hai.`);
  });

  it('reads one guide section when the model asks for it', async () => {
    replies.push({
      status: 200,
      body: {
        message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_guide', arguments: '{"section_id":"overview"}' } }] },
        insight_id: 'ins-4',
      },
    });
    replies.push({ status: 200, body: { message: { content: 'From the guide.' }, insight_id: 'ins-4' } });
    const res = await ask(operatorToken, 'gate pass kya hai?');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toEqual({ answer: 'From the guide.', insight_id: 'ins-4' });
    expect(seen).toHaveLength(2);
    const second = seen[1]!.body;
    expect(second['meta'].insight_id).toBe('ins-4');
    const toolMsg = second['messages'].find((m: { role: string }) => m.role === 'tool');
    expect(toolMsg.tool_call_id).toBe('c1');
    expect(toolMsg.content).toContain('ColdChain runs a cold store');
  });

  it.each([
    ['malformed tool arguments', { content: null, tool_calls: [{ id: 'x', type: 'function', function: { name: 'read_guide', arguments: '{oops' } }] }],
    ['an unknown section', { content: null, tool_calls: [{ id: 'x', type: 'function', function: { name: 'read_guide', arguments: '{"section_id":"nope"}' } }] }],
    ['empty content', { content: '' }],
    ['an empty tool call', { content: null, tool_calls: [{}] }],
    ['a null tool call', { content: null, tool_calls: [null] }],
    ['tool calls that are not a list', { content: null, tool_calls: 'read_guide' }],
    ['content in parts', { content: [{ type: 'text', text: 'hi' }] }],
    ['no message at all', null],
    [
      'two tool calls',
      {
        content: null,
        tool_calls: [
          { id: 'a', type: 'function', function: { name: 'read_guide', arguments: '{"section_id":"overview"}' } },
          { id: 'b', type: 'function', function: { name: 'read_guide', arguments: '{"section_id":"overview"}' } },
        ],
      },
    ],
  ])('a model reply with %s gives the fallback answer, never a 500', async (_label, message) => {
    replies.push({ status: 200, body: { message, insight_id: 'ins-5' } });
    const res = await ask(operatorToken, 'kuch bhi?');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data.answer).toBe(FALLBACK_ANSWER);
    expect(seen).toHaveLength(1);
  });

  it('a second tool round is not followed', async () => {
    const toolCall = { content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'read_guide', arguments: '{"section_id":"overview"}' } }] };
    replies.push({ status: 200, body: { message: toolCall, insight_id: 'ins-6' } });
    replies.push({ status: 200, body: { message: toolCall, insight_id: 'ins-6' } });
    const res = await ask(operatorToken, 'aur?');
    expect(res.statusCode).toBe(200);
    expect(res.json().data.answer).toBe(FALLBACK_ANSWER);
    expect(seen).toHaveLength(2);
  });

  describe('when reading another section fails', () => {
    const wantsGuide = (content: string | null) => ({
      status: 200,
      body: {
        message: { content, tool_calls: [{ id: 'c', type: 'function', function: { name: 'read_guide', arguments: '{"section_id":"overview"}' } }] },
        insight_id: 'ins-7',
      },
    });
    const limit = { status: 429, body: { error: { code: 'DAILY_LIMIT_REACHED' } } };

    it('the person still gets what the model had already said', async () => {
      replies.push(wantsGuide('Open Gate Pass.'), limit);
      const res = await ask(operatorToken, 'gate?');
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data).toEqual({ answer: 'Open Gate Pass.', insight_id: 'ins-7' });
    });

    it('with nothing said yet, the person is told the real reason', async () => {
      replies.push(wantsGuide(null), limit);
      const res = await ask(operatorToken, 'gate?');
      expect(res.statusCode).toBe(429);
      expect(res.json().error.code).toBe('DAILY_LIMIT_REACHED');
    });
  });

  it('a pasted list of figures still fits the relay, though placeholders are longer than the figures', async () => {
    const list = Array.from({ length: 700 }, (_, i) => String(1000 + i)).join('; ').slice(0, 4000);
    const res = await ask(operatorToken, list);
    expect(res.statusCode, res.body).toBe(200);
    expect(seen[0]!.body['meta'].question.length).toBeLessThanOrEqual(4000); // the relay refuses more
  });

  it('a relay 429 is DAILY_LIMIT_REACHED', async () => {
    replies.push({ status: 429, body: { error: { code: 'DAILY_LIMIT_REACHED' } } });
    const res = await ask(operatorToken, 'kal?');
    expect(res.statusCode).toBe(429);
    expect(res.json().error.code).toBe('DAILY_LIMIT_REACHED');
  });

  it('a relay 401 is ASSISTANT_NOT_CONNECTED', async () => {
    replies.push({ status: 401, body: { error: { code: 'STORE_UNKNOWN' } } });
    const res = await ask(operatorToken, 'kal?');
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('ASSISTANT_NOT_CONNECTED');
  });

  it('a relay that cannot be reached is ASSISTANT_OFFLINE, fast, and other routes keep working', async () => {
    const dead = createServer();
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', () => r()));
    const port = (dead.address() as AddressInfo).port;
    await new Promise((r) => dead.close(() => r(null)));
    process.env['ASSISTANT_RELAY_URL'] = `http://127.0.0.1:${port}`;

    const t0 = Date.now();
    const [res, parties] = await Promise.all([
      ask(operatorToken, 'internet?'),
      app.inject({ method: 'GET', url: '/v1/parties', headers: authHeaders(operatorToken) }),
    ]);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('ASSISTANT_OFFLINE');
    expect(parties.statusCode).toBe(200);
  });

  it('refuses a 4001-character question and sends nothing', async () => {
    const res = await ask(operatorToken, 'x'.repeat(4001));
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
    expect(seen).toHaveLength(0);
  });

  it('feedback goes to the relay', async () => {
    replies.push({ status: 204, body: {} });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/assistant/feedback',
      headers: authHeaders(operatorToken),
      payload: { insight_id: 'ins-1', helpful: false },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(seen[0]!.path).toBe('/v1/feedback');
    expect(seen[0]!.body).toEqual({ insight_id: 'ins-1', helpful: false });
  });

  it('status says on and configured', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/assistant/status', headers: authHeaders(operatorToken) });
    expect(res.json().data).toEqual({ enabled: true, configured: true });
  });

  it('a role without assistant.use is refused', async () => {
    const put = await app.inject({
      method: 'PUT',
      url: '/v1/permissions',
      headers: authHeaders(ownerToken),
      payload: { overrides: { OPERATOR: { grant: [], revoke: ['assistant.use'] } } },
    });
    expect(put.statusCode, put.body).toBe(200);
    const res = await ask(operatorToken, 'kaise?');
    expect(res.statusCode).toBe(403);
    expect(seen).toHaveLength(0);
    await app.inject({ method: 'POST', url: '/v1/permissions/reset', headers: authHeaders(ownerToken) });
  });
});
