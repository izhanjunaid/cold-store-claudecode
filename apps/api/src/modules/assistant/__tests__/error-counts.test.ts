import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { addDays, businessDate, fromIsoDate } from '@coldchain/shared';
import { encryptSecret } from '../../../common/crypto';
import { requestContext } from '../../../common/request-context';
import { sendErrorCounts, startErrorCountSender } from '../error-counts';

/**
 * The timer has no request behind it. In production the API is not the tables' owner, so `facilities` can
 * only be read inside a store's context: outside one PostgreSQL answers with an error, because a pooled
 * connection that has served a request holds '' as its facility id. The integration suite connects as the
 * owner and cannot show that, so it is pinned here with a stand-in that behaves the same way.
 */
const STORE = '11111111-1111-1111-1111-111111111111';
const yesterday = fromIsoDate(addDays(businessDate(), -1));

function fakeApp(rowCount: number) {
  const rows = Array.from({ length: rowCount }, (_, i) => ({
    facilityId: STORE, day: yesterday, route: `/v1/r${i}`, code: 'X', count: 1, sentAt: null as Date | null,
  }));
  const facility = async () => {
    if (requestContext.getStore()?.facilityId !== STORE) throw new Error('invalid input syntax for type uuid: ""');
    return { id: STORE, settings: { assistant: { enabled: true, relay_token_enc: encryptSecret('tok_0123456789abcdef') } } };
  };
  const unsent = () => rows.filter((r) => !r.sentAt);
  const app = {
    log: { warn: vi.fn(), error: vi.fn() },
    prisma: {
      facility: { findUnique: facility, findUniqueOrThrow: facility, findFirst: facility, findMany: async () => [await facility()] },
      apiErrorDaily: {
        groupBy: async () => (unsent().length ? [{ facilityId: STORE }] : []),
        findMany: async ({ take }: { take?: number }) => unsent().slice(0, take),
        update: async ({ where }: any) => {
          rows.find((r) => r.route === where.facilityId_day_route_code.route)!.sentAt = new Date();
        },
      },
    },
  };
  return { app: app as unknown as FastifyInstance, log: app.log, rows, prisma: app.prisma };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('sendErrorCounts without a request behind it', () => {
  it("reads each store inside that store's context", async () => {
    vi.stubEnv('ASSISTANT_RELAY_URL', 'http://relay.test');
    const { app, rows } = fakeApp(2);
    const relay = vi.fn(async () => new Response(null, { status: 204 }));
    expect(await sendErrorCounts(app, relay as unknown as typeof fetch)).toBe(2);
    expect(rows.every((r) => r.sentAt)).toBe(true);
  });

  it('sends at most 1,000 rows at a time, so a store that was offline for weeks catches up', async () => {
    vi.stubEnv('ASSISTANT_RELAY_URL', 'http://relay.test');
    const { app, rows } = fakeApp(1500);
    const sizes: number[] = [];
    const relay = (async (_url: string, init: RequestInit) => {
      const n = JSON.parse(String(init.body)).rows.length;
      sizes.push(n);
      return new Response(null, { status: n > 1000 ? 400 : 204 }); // what the relay does
    }) as unknown as typeof fetch;
    await sendErrorCounts(app, relay);
    await sendErrorCounts(app, relay);
    expect(sizes).toEqual([1000, 500]);
    expect(rows.every((r) => r.sentAt)).toBe(true);
  });

  it('a database failure at the tick is logged and never escapes', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('ALLOW_TEST_RESET', '');
    vi.useFakeTimers();
    const { app, log, prisma } = fakeApp(1);
    prisma.apiErrorDaily.groupBy = prisma.facility.findMany = async () => {
      throw new Error('database is restarting');
    };
    const escaped = vi.fn();
    process.on('unhandledRejection', escaped);
    const timer = startErrorCountSender(app)!;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    clearInterval(timer);
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 20));
    process.off('unhandledRejection', escaped);
    expect(escaped).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledOnce();
  });
});
