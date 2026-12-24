import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PrismaClient } from '@coldchain/db';
import bcrypt from 'bcryptjs';
import { getTestApp, closeTestApp, loginAsRole, authHeaders, TEST_FACILITY_ID } from '../../../test/helpers';
import { withGuardsDisabled } from '../../../test/financial-guards';
import { loadScrubNames } from '../scrub';

const prisma = new PrismaClient();
let app: FastifyInstance;
let partyId: string;
let passId: string;

const OTHER_FACILITY = '00000000-0000-0000-0000-0000000a5517';
const PARTY = 'Qudratullah Scrubtest';
const PARTY_URDU = 'قدرت اللہ';
const EMPLOYEE = 'Barkatullah Scrubtest';
const DRIVER = 'Fazlullah Scrubtest';
const PLATE = 'SCRUB-777';
const OUTSIDER = 'Zebulon Outsider';

// Suite setup/teardown only: the second facility's audit rows are append-only otherwise.
async function cleanup() {
  await withGuardsDisabled(prisma, async () => {
    if (partyId) await prisma.party.deleteMany({ where: { id: partyId } });
    if (passId) await prisma.gatePass.deleteMany({ where: { id: passId } });
    await prisma.employee.deleteMany({ where: { facilityId: TEST_FACILITY_ID, name: EMPLOYEE } });
    const outsiders = (await prisma.user.findMany({ where: { facilityId: OTHER_FACILITY }, select: { id: true } })).map((u) => u.id);
    await prisma.auditLog.deleteMany({ where: { facilityId: OTHER_FACILITY } });
    await prisma.user.deleteMany({ where: { id: { in: outsiders } } });
    await prisma.facility.deleteMany({ where: { id: OTHER_FACILITY } });
  });
}

beforeAll(async () => {
  app = await getTestApp();
  await cleanup();
  const owner = await loginAsRole(app, 'OWNER');
  const security = await loginAsRole(app, 'SECURITY');

  const party = await app.inject({
    method: 'POST',
    url: '/v1/parties',
    headers: authHeaders(owner.accessToken),
    payload: { name: PARTY, name_urdu: PARTY_URDU, party_type: 'FARMER', phone_primary: '03009990001', credit_terms_days: 30 },
  });
  expect(party.statusCode, party.body).toBe(201);
  partyId = party.json().data.id;

  const ownerRow = await prisma.user.findFirstOrThrow({ where: { facilityId: TEST_FACILITY_ID, role: 'OWNER' } });
  await prisma.employee.create({
    data: { facilityId: TEST_FACILITY_ID, name: EMPLOYEE, employeeType: 'DAILY_WAGE', joinDate: new Date('2026-01-01'), createdBy: ownerRow.id },
  });

  const pass = await app.inject({
    method: 'POST',
    url: '/v1/gate-passes/inward',
    headers: authHeaders(security.accessToken),
    payload: { vehicle_number: PLATE, driver_name: DRIVER },
  });
  expect(pass.statusCode, pass.body).toBe(201);
  passId = pass.json().data.id;

  await prisma.facility.create({ data: { id: OTHER_FACILITY, name: 'Other Store', city: 'Multan', settings: {} } });
  await prisma.user.create({
    data: { facilityId: OTHER_FACILITY, email: 'outsider@scrub.test', name: OUTSIDER, role: 'OWNER', passwordHash: await bcrypt.hash('x', 4) },
  });
}, 60_000);

afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
  await closeTestApp();
}, 60_000);

describe('loadScrubNames', () => {
  it("returns this facility's party (both spellings), employee, staff and driver names", async () => {
    const owner = await prisma.user.findFirstOrThrow({ where: { facilityId: TEST_FACILITY_ID, role: 'OWNER' } });
    const names = await loadScrubNames(prisma, TEST_FACILITY_ID);
    expect(names).toEqual(expect.arrayContaining([PARTY, PARTY_URDU, EMPLOYEE, DRIVER, owner.name]));
  });

  it('knows a name added a moment ago', async () => {
    expect(await loadScrubNames(prisma, OTHER_FACILITY)).toEqual(['Other Store', OUTSIDER]); // the store's own name too
    await prisma.user.update({ where: { facilityId_email: { facilityId: OTHER_FACILITY, email: 'outsider@scrub.test' } }, data: { name: 'Naya Naam' } });
    expect(await loadScrubNames(prisma, OTHER_FACILITY)).toEqual(['Other Store', 'Naya Naam']);
  });

  it("never another facility's names", async () => {
    const names = await loadScrubNames(prisma, TEST_FACILITY_ID);
    expect(names).not.toContain(OUTSIDER);
  });
});

