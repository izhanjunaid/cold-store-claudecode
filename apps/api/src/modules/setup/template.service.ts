import type { PrismaClient } from '@coldchain/db';
import { STORE_TEMPLATES, businessDate, seasonDates, type StoreTemplate, type TemplateId } from '@coldchain/shared';
import { AppError, Errors } from '../../common/errors';
import { FacilityService } from '../facility/facility.service';
import { CommodityRepository } from '../commodity/commodity.repository';
import { CommodityService } from '../commodity/commodity.service';
import { ChamberRepository } from '../chamber/chamber.repository';
import { ChamberService } from '../chamber/chamber.service';
import { RatePlanRepository } from '../rate-plan/rate-plan.repository';
import { RatePlanService } from '../rate-plan/rate-plan.service';
import { ServiceChargeRepository } from '../service-charge/service-charge.repository';
import { ServiceChargeService } from '../service-charge/service-charge.service';

/**
 * Store templates (docs/32 Stage 9): a new store applies one on its first day.
 *
 * Applying goes through the same services and checks as the screens: settings through the
 * dated settings save (a version row, the audit log, every rule already there), goods,
 * rooms, rent plans and charges through their own services. It is refused once the store
 * has stored a lot or posted an entry, so it can never rewrite a working store. Anything
 * that already exists by name is left as it is and reported; applying twice adds nothing.
 *
 * Goods are shared by the whole database (one store per database on a client box). A kind
 * of goods that already exists with the same name is used as it is when any lot uses it,
 * and given the template's unit when none does; the report says which.
 */
export type ApplyStatus = 'created' | 'updated' | 'kept';
export interface ApplyReport {
  template: TemplateId;
  goods: { name: string; id: string; status: ApplyStatus }[];
  rooms: { name: string; id: string; status: ApplyStatus }[];
  rate_plans: { name: string; id: string; status: ApplyStatus }[];
  service_charges: { name: string; id: string; status: ApplyStatus }[];
  settings_saved: string[];
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export class TemplateService {
  constructor(private prisma: PrismaClient) {}

  /** A store has started once it has stored a lot or posted an entry. */
  async started(facilityId: string): Promise<boolean> {
    const [lot, entry] = await Promise.all([
      this.prisma.lot.findFirst({ where: { facilityId }, select: { id: true } }),
      this.prisma.journalEntry.findFirst({ where: { facilityId, postingStatus: 'POSTED' }, select: { id: true } }),
    ]);
    return lot !== null || entry !== null;
  }

  async list(facilityId: string) {
    const started = await this.started(facilityId);
    return {
      can_apply: !started,
      templates: STORE_TEMPLATES.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        points: t.points,
        goods: t.goods.map((g) => `${g.name} (${g.unit_label.toLowerCase()})`),
        rooms: t.rooms.length,
        rate_plans: t.ratePlans.map((p) => p.name),
      })),
    };
  }

  async apply(facilityId: string, userId: string, id: string): Promise<ApplyReport> {
    const t: StoreTemplate | undefined = STORE_TEMPLATES.find((x) => x.id === id);
    if (!t) throw new AppError('TEMPLATE_NOT_FOUND', 'No such store template', 404);
    if (await this.started(facilityId)) {
      throw new AppError(
        'TEMPLATE_STORE_STARTED',
        'This store has already stored goods or posted entries. A template sets up a new store only; change the settings by hand instead.',
        409,
      );
    }
    const today = businessDate();
    const report: ApplyReport = { template: t.id, goods: [], rooms: [], rate_plans: [], service_charges: [], settings_saved: [] };

    // 1. Goods first: tax rules and rent plans name them.
    const commodities = new CommodityService(new CommodityRepository(this.prisma));
    const goodsId = new Map<string, string>();
    const allGoods = await this.prisma.commodity.findMany({ select: { id: true, name: true } });
    for (const g of t.goods) {
      const existing = allGoods.find((x) => same(x.name, g.name));
      const unit = {
        unitLabel: g.unit_label,
        unitName: g.unit_name,
        unitNameUrdu: g.unit_name_urdu,
        spaceFactor: g.space_factor,
        revenueAccountCode: g.revenue_account_code,
        defaultStorageDaysAlert: g.default_storage_days_alert,
      };
      if (!existing) {
        const created = await commodities.create(facilityId, { name: g.name, ...unit });
        goodsId.set(g.name, created.id);
        report.goods.push({ name: g.name, id: created.id, status: 'created' });
        continue;
      }
      goodsId.set(g.name, existing.id);
      const inUse = await this.prisma.lot.findFirst({ where: { commodityId: existing.id }, select: { id: true } });
      if (inUse) {
        report.goods.push({ name: existing.name, id: existing.id, status: 'kept' });
      } else {
        await commodities.update(facilityId, existing.id, unit);
        report.goods.push({ name: existing.name, id: existing.id, status: 'updated' });
      }
    }

    // 2. Settings, through the dated save: tax rules resolved to the goods' ids.
    const settings: Record<string, unknown> = { ...t.settings };
    settings['tax_rules'] = t.taxRules.map((r) => ({
      name: r.name,
      authority: r.authority,
      rate_pct: r.rate_pct,
      goods: r.goods === 'ALL' ? 'ALL' : r.goods.map((n) => goodsId.get(n)!),
    }));
    if (t.cashTrackingFromApplyDay) settings['cash_tracking_from'] = today;
    // From the start: the store has never traded (checked above), so the template's
    // settings also price any arrival or withdrawal entered for an earlier day.
    await new FacilityService(this.prisma).updateFacility(
      facilityId,
      { settings: settings as never, note: `Store template: ${t.name}` },
      userId,
      { fromTheStart: true },
    );
    report.settings_saved = Object.keys(settings);

    // 3. Rooms.
    const chambers = new ChamberService(new ChamberRepository(this.prisma));
    const ownRooms = await this.prisma.chamber.findMany({ where: { facilityId }, select: { id: true, name: true } });
    for (const r of t.rooms) {
      const existing = ownRooms.find((x) => same(x.name, r.name));
      if (existing) {
        report.rooms.push({ name: existing.name, id: existing.id, status: 'kept' });
        continue;
      }
      const created = (await chambers.create(facilityId, { name: r.name, maxCapacityBags: r.max_capacity_bags })) as { id: string };
      report.rooms.push({ name: r.name, id: created.id, status: 'created' });
    }

    // 4. Rent plans.
    const plans = new RatePlanService(new RatePlanRepository(this.prisma));
    const ownPlans = await this.prisma.ratePlan.findMany({ where: { facilityId }, select: { id: true, name: true } });
    for (const p of t.ratePlans) {
      const existing = ownPlans.find((x) => same(x.name, p.name));
      if (existing) {
        report.rate_plans.push({ name: existing.name, id: existing.id, status: 'kept' });
        continue;
      }
      const season = p.season ? seasonDates(p.season, today) : undefined;
      const created = await plans.create({
        facilityId,
        name: p.name,
        commodityId: p.goods ? goodsId.get(p.goods) ?? null : null,
        rateType: p.rate_type,
        rateAmountPkr: p.rate_amount_pkr,
        seasonStartDate: season?.start,
        seasonEndDate: season?.end,
        minBillingDays: p.min_billing_days,
        tariff: p.tariff,
      });
      report.rate_plans.push({ name: p.name, id: created.id, status: 'created' });
    }

    // 5. Charges. After the settings: a charge priced per ton needs weights shown.
    const charges = new ServiceChargeService(new ServiceChargeRepository(this.prisma));
    const ownCharges = await this.prisma.serviceCharge.findMany({ where: { facilityId }, select: { id: true, name: true } });
    for (const c of t.serviceCharges) {
      const existing = ownCharges.find((x) => same(x.name, c.name));
      if (existing) {
        report.service_charges.push({ name: existing.name, id: existing.id, status: 'kept' });
        continue;
      }
      const created = (await charges.create({
        facilityId,
        name: c.name,
        unitType: c.unit_type,
        unitPricePkr: c.unit_price_pkr,
        applyAtDispatch: c.apply_at_dispatch,
      })) as { id: string };
      report.service_charges.push({ name: c.name, id: created.id, status: 'created' });
    }

    if (report.goods.length !== t.goods.length) throw Errors.VALIDATION_ERROR('Template goods were not all set up');
    return report;
  }
}
