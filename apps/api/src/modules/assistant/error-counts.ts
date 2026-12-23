import type { FastifyInstance, FastifyError } from 'fastify';
import fp from 'fastify-plugin';
import { businessDate, fromIsoDate, toIsoDate } from '@coldchain/shared';
import { AppError } from '../../common/errors';
import { requestContext } from '../../common/request-context';
import { readAssistantConfig } from './config';
import { postToRelay } from './relay-client';

/**
 * Which refusals people meet, per day, route pattern and code (docs/33), so the developer sees the
 * errors that repeat across stores. Counted only while the owner has Help switched on; codes and route
 * patterns only, never data. Earlier days are sent to the relay once.
 */

const CACHE_TTL_MS = 60_000;
const onCache = new Map<string, { expires: number; on: boolean }>();

async function helpIsOn(app: FastifyInstance, facilityId: string): Promise<boolean> {
  const cached = onCache.get(facilityId);
  if (cached && cached.expires > Date.now()) return cached.on;
  const on = (await readAssistantConfig(app.prisma, facilityId)).enabled;
  onCache.set(facilityId, { expires: Date.now() + CACHE_TTL_MS, on });
  return on;
}

/** Tests only: forget whether Help is on, after changing the setting directly. */
export function clearErrorCountCache(): void {
  onCache.clear();
}

function codeOf(error: FastifyError, statusCode: number): string {
  if (error instanceof AppError) return error.code;
  if (error.validation) return 'VALIDATION_ERROR';
  return String(error.statusCode ?? statusCode);
}

async function errorCountsPlugin(app: FastifyInstance) {
  app.addHook('onError', async (request, reply, error) => {
    const facilityId = request.user?.facilityId;
    if (!facilityId) return;
    const code = codeOf(error, reply.statusCode);
    const route = request.routeOptions?.url ?? 'unknown';
    // Written after the response, without making it wait; a failure here never reaches the person.
    void (async () => {
      if (!(await helpIsOn(app, facilityId))) return;
      const day = fromIsoDate(businessDate());
      await app.prisma.apiErrorDaily.upsert({
        where: { facilityId_day_route_code: { facilityId, day, route, code } },
        create: { facilityId, day, route, code, count: 1 },
        update: { count: { increment: 1 } },
      });
    })().catch((err) => request.log.warn({ err }, 'error count not recorded'));
  });
}

export default fp(errorCountsPlugin);

/** The relay takes at most 1,000 rows in one post; a store that was offline for weeks catches up over several ticks. */
const MAX_ROWS = 1000;

/** Send each facility's finished days to the relay once. Returns the number of rows sent. */
export async function sendErrorCounts(app: FastifyInstance, fetchImpl: typeof fetch = fetch): Promise<number> {
  const unsent = { sentAt: null, day: { lt: fromIsoDate(businessDate()) } };
  // A timer has no request behind it, so row-level security refuses it `facilities`. The stores are read from
  // this table, which has none, and everything else runs inside that store's own context.
  const stores = await app.prisma.apiErrorDaily.groupBy({ by: ['facilityId'], where: unsent });

  const sendFor = async (facilityId: string): Promise<number> => {
    const config = await readAssistantConfig(app.prisma, facilityId);
    if (!config.enabled || !config.token) return 0;
    const rows = await app.prisma.apiErrorDaily.findMany({
      where: { facilityId, ...unsent },
      orderBy: [{ day: 'asc' }, { route: 'asc' }, { code: 'asc' }],
      take: MAX_ROWS,
    });
    if (!rows.length) return 0;
    await postToRelay(
      config.token,
      '/v1/error-counts',
      { rows: rows.map((r) => ({ day: toIsoDate(r.day), route: r.route, code: r.code, count: r.count })) },
      fetchImpl,
    );
    const now = new Date();
    for (const r of rows) {
      await app.prisma.apiErrorDaily.update({
        where: { facilityId_day_route_code: { facilityId, day: r.day, route: r.route, code: r.code } },
        data: { sentAt: now },
      });
    }
    return rows.length;
  };

  let sent = 0;
  for (const { facilityId } of stores) {
    try {
      sent += await requestContext.run({ facilityId }, () => sendFor(facilityId));
    } catch (err) {
      app.log.warn({ err, facilityId }, 'error counts not sent; will retry');
    }
  }
  return sent;
}

const TICK_MS = 10 * 60_000;

/** Every ten minutes, send finished days. Off under test/reset envs, like the digest scheduler. */
export function startErrorCountSender(app: FastifyInstance): NodeJS.Timeout | null {
  if (process.env['NODE_ENV'] === 'test' || process.env['ALLOW_TEST_RESET'] === '1') return null;
  // The catch matters: Node ends the process on a rejection nobody handles, and with it the whole API.
  const tick = () => void sendErrorCounts(app).catch((err) => app.log.error({ err }, 'error count sender tick failed'));
  const handle = setInterval(tick, TICK_MS);
  handle.unref?.();
  return handle;
}
