import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PrismaClient, Prisma } from '@coldchain/db';
import { getTestApp, closeTestApp, loginAsRole, authHeaders, TEST_FACILITY_ID } from '../../../test/helpers';
import { readAssistantConfig } from '../../assistant/config';

const prisma = new PrismaClient();
let app: FastifyInstance;
let ownerToken: string;
let managerToken: string;

const TOKEN = 'tok_0123456789abcdef0123456789abcdef';

async function clearAssistant() {
  const f = await prisma.facility.findUniqueOrThrow({ where: { id: TEST_FACILITY_ID }, select: { settings: true } });
  const s = { ...((f.settings as Record<string, unknown>) ?? {}) };
  delete s['assistant'];
  await prisma.facility.update({ where: { id: TEST_FACILITY_ID }, data: { settings: s as Prisma.InputJsonValue } });
}

const patch = (token: string, assistant: Record<string, unknown>) =>
  app.inject({ method: 'PATCH', url: '/v1/facilities/me', headers: authHeaders(token), payload: { settings: { assistant } } });

beforeAll(async () => {
  app = await getTestApp();
  ownerToken = (await loginAsRole(app, 'OWNER')).accessToken;
  managerToken = (await loginAsRole(app, 'MANAGER')).accessToken;
  await clearAssistant();
});

afterAll(async () => {
  await clearAssistant();
  await prisma.$disconnect();
  await closeTestApp();
});

describe('Settings → Assistant (docs/33)', () => {
  it('starts off, with no token', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/facilities/me', headers: authHeaders(ownerToken) });
    expect(res.json().data.settings.assistant).toEqual({ enabled: false, relay_token_set: false });
    expect(await readAssistantConfig(prisma, TEST_FACILITY_ID)).toEqual({ enabled: false, token: null });
  });

  it('owner saves a token: the response shows relay_token_set and never the token', async () => {
    const versionsBefore = await prisma.facilitySettingVersion.count({ where: { facilityId: TEST_FACILITY_ID, key: 'assistant' } });
    const res = await patch(ownerToken, { enabled: true, relay_token: TOKEN });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.settings.assistant).toEqual({ enabled: true, relay_token_set: true });
    expect(res.body).not.toContain(TOKEN);
    expect(res.body).not.toContain('relay_token_enc');

    const stored = await prisma.facility.findUniqueOrThrow({ where: { id: TEST_FACILITY_ID }, select: { settings: true } });
    expect(JSON.stringify(stored.settings)).not.toContain(TOKEN); // encrypted at rest
    // An undated setting: no dated version rows.
    expect(await prisma.facilitySettingVersion.count({ where: { facilityId: TEST_FACILITY_ID, key: 'assistant' } })).toBe(versionsBefore);
  });

  it('readAssistantConfig returns the decrypted token', async () => {
    expect(await readAssistantConfig(prisma, TEST_FACILITY_ID)).toEqual({ enabled: true, token: TOKEN });
  });

  it('saving without relay_token keeps the stored token', async () => {
    const res = await patch(ownerToken, { enabled: false });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.settings.assistant).toEqual({ enabled: false, relay_token_set: true });
    expect(await readAssistantConfig(prisma, TEST_FACILITY_ID)).toEqual({ enabled: false, token: TOKEN });
  });

  it('a MANAGER cannot change it', async () => {
    const res = await patch(managerToken, { enabled: true });
    expect(res.statusCode).toBe(403);
  });
});
