/**
 * The core workflow on screen, with every click counted: one mixed truck in, part of a lot out.
 *
 *   1. The gate logs a truck; the desk enters two kinds of goods off it ("Next lot, same truck").
 *   2. A part withdrawal is booked, billed and paid at the desk.
 *   3. The guard counts the bags and releases the truck.
 *
 * The ceilings are what the screens take today: a change that adds a click to the munshi's
 * day fails here. Typing is not a click.
 */
import { test, expect, API_URL, resetFacility } from './fixtures';
import { authHeaders } from './helpers/season-helpers';

const MAX_ARRIVAL_CLICKS = 15;
const MAX_WITHDRAWAL_CLICKS = 5;

interface Goods { id: string; name: string; is_active?: boolean }
interface Room { name: string; commodity_restriction_id: string | null; is_active: boolean; available_capacity_bags: number }
interface Plan { name: string; commodity_id: string | null; party_id?: string | null; is_active: boolean }

test.beforeAll(async () => {
  await resetFacility();
});

test('a mixed truck in, part of a lot out: the clicks', async ({ page, request, loginAs }) => {
  test.setTimeout(240_000);
  const op = await authHeaders('OPERATOR');
  const mgr = await authHeaders('MANAGER');
  const sec = await authHeaders('SECURITY');
  const read = async <T,>(path: string) => (await (await request.get(`${API_URL}${path}`, { headers: mgr })).json()).data as T;

  // Two kinds of goods that share one room, each with a rate.
  const plans = (await read<Plan[]>('/v1/rate-plans?is_active=true')).filter((p) => p.is_active && !p.party_id);
  const planFor = (g: Goods) => plans.find((p) => p.commodity_id === g.id) ?? plans.find((p) => !p.commodity_id);
  const goods = (await read<Goods[]>('/v1/commodities')).filter((g) => g.is_active !== false && planFor(g)).slice(0, 2);
  const room = (await read<Room[]>('/v1/chambers')).find((r) => r.is_active && !r.commodity_restriction_id && r.available_capacity_bags >= 50);
  expect(goods).toHaveLength(2);
  expect(room).toBeDefined();

  const tag = Date.now().toString(36).slice(-5).toUpperCase();
  const owner = `Walk Farmer ${tag}`;
  const party = await request.post(`${API_URL}/v1/parties`, {
    headers: op,
    data: { name: owner, party_type: 'FARMER', phone_primary: `0313${Math.floor(Math.random() * 9_000_000 + 1_000_000)}` },
  });
  expect(party.ok(), await party.text()).toBeTruthy();
  const partyId = (await party.json()).data.id as string;
  const digits = 1000 + Math.floor(Math.random() * 8000);
  const [inTruck, outTruck] = [`LEA-${digits}`, `LEB-${digits}`];
  for (const vehicle_number of [inTruck, outTruck]) {
    const pass = await request.post(`${API_URL}/v1/gate-passes/inward`, { headers: sec, data: { vehicle_number } });
    expect(pass.ok(), await pass.text()).toBeTruthy();
  }
  await page.route('**/dispatch-note', (route) =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF' }),
  );

  let clicks = 0;
  const tap = async (target: ReturnType<typeof page.locator>) => {
    clicks += 1;
    await target.click();
  };
  const pick = async (field: string, option: string) => {
    await tap(page.getByTestId(`combobox-${field}`));
    await tap(page.getByRole('option', { name: option }).first());
  };

  // ── 1. The arrival: two lots off one truck.
  await loginAs('MANAGER');
  await page.goto('/lots/new');
  await expect(page.getByTestId('combobox-owner_party_id')).toBeVisible({ timeout: 30_000 });
  await pick('owner_party_id', owner);
  await pick('commodity_id', goods[0]!.name);
  await pick('chamber_id', room!.name);
  await pick('rate_plan_id', planFor(goods[0]!)!.name);
  await page.getByLabel(/^Quantity/).fill('30'); // typing
  await tap(page.getByRole('button', { name: inTruck, exact: true }));
  await tap(page.getByRole('button', { name: /next lot, same truck/i }));
  await expect(page.getByLabel(/^Quantity/)).toHaveValue('', { timeout: 20_000 });

  await pick('commodity_id', goods[1]!.name);
  await pick('rate_plan_id', planFor(goods[1]!)!.name);
  await page.getByLabel(/^Quantity/).fill('20'); // typing
  await tap(page.getByRole('button', { name: /^create inbound lot$/i }));
  await page.waitForURL(/\/lots\/[0-9a-f-]{36}$/, { timeout: 30_000 });

  const arrival = clicks;
  console.log(`arrival: ${arrival} clicks for two lots off one truck`);
  const lots = await read<{ id: string; lot_number: string; quantity_bags: number; chamber_name: string; vehicle_number: string }[]>(
    `/v1/lots?party_id=${partyId}`,
  );
  expect(lots.map((l) => l.quantity_bags).sort((a, b) => a - b)).toEqual([20, 30]);
  for (const l of lots) expect(l).toMatchObject({ chamber_name: room!.name, vehicle_number: inTruck });
  const lot = lots.find((l) => l.quantity_bags === 30)!;

  // ── 2. Twelve of the thirty go out: booked, billed and paid at the desk.
  await page.goto('/dispatch');
  await expect(page.getByRole('heading', { name: /dispatch desk/i })).toBeVisible({ timeout: 20_000 });
  clicks = 0;
  await page.getByLabel('Find a lot').fill(lot.lot_number); // typing
  await tap(page.getByRole('button', { name: new RegExp(lot.lot_number) }));
  await page.getByLabel(/^Quantity/).fill('12'); // typing
  await tap(page.getByLabel('Trucks inside').getByRole('button', { name: outTruck, exact: true }));
  await tap(page.getByRole('button', { name: 'Create Withdrawal' }));
  const row = page.locator('tr', { hasText: outTruck });
  await tap(row.getByRole('button', { name: /Dispatch & Collect/ }));
  await tap(page.getByRole('button', { name: /Dispatch & Collect Rs\s?[\d,]+/ }));
  await expect(page.getByText(/Dispatched and collected/i).first()).toBeVisible({ timeout: 30_000 });

  const withdrawal = clicks;
  console.log(`withdrawal: ${withdrawal} clicks from the open desk to a paid part withdrawal`);
  expect((await read<{ current_balance_bags: number }>(`/v1/lots/${lot.id}`)).current_balance_bags).toBe(18);

  // ── 3. The guard counts twelve and lets it go.
  await loginAs('SECURITY');
  await page.goto('/gate');
  const ready = page.locator('li', { hasText: outTruck }).filter({ has: page.getByRole('button', { name: 'Release' }) });
  await expect(ready).toBeVisible({ timeout: 20_000 });
  await ready.getByRole('button', { name: 'Release' }).click();
  await page.getByLabel(/bags counted/i).fill('12');
  await page.getByRole('button', { name: /^clear outward$/i }).click();
  await expect(ready).toHaveCount(0, { timeout: 20_000 });

  expect(arrival).toBeLessThanOrEqual(MAX_ARRIVAL_CLICKS);
  expect(withdrawal).toBeLessThanOrEqual(MAX_WITHDRAWAL_CLICKS);
});
