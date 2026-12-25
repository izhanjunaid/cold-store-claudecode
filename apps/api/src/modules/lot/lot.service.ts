import { missingRequiredField } from '@coldchain/shared';
import { unpaidPeshgiOnLot } from '../peshgi/secured-stock';
import { lotUnit } from '../../common/lot-unit';
import { roomLoads, spaceTaken } from '../../common/room-load';
import type { PrismaClient, Prisma } from '@coldchain/db';
import { RATE_UNIT_LABEL, addDays, businessDate, fromIsoDate, type RateType } from '@coldchain/shared';
import { LotRepository, LOT_INCLUDE_SHAPE } from './lot.repository';
import { applyPlacements, type PlacementInput } from './placement.service';
import { Errors } from '../../common/errors';
import { receivableParty } from '../party/receivable-party';
import { roleAtLeast } from '../../plugins/auth';
import { resolveFacilitySettings } from '../facility/facility.service';
import { generateLotNumber } from './lot-number';
import { renderStorageReceipt } from '../pdf/pdf.service';
import { storeContact } from '../pdf/store-contact';
import type { StorageReceiptData } from '../pdf/pdf.service';
import { recordedKg } from '../../common/weight';

interface LotRecord {
  id: string;
  facilityId: string;
  lotNumber: string;
  chamberId: string;
  ownerPartyId: string;
  billingPartyId: string;
  commodityId: string;
  varietyId: string | null;
  ratePlanId: string;
  quantityBags: number;
  currentBalanceBags: number;
  acceptedWeightKg: { toString(): string };
  declaredWeightKg: { toString(): string } | null;
  weightDisputeFlag: boolean;
  weightDisputeNote: string | null;
  qualityGradeInbound: string | null;
  inboundDate: Date;
  entryDate: Date;
  parentLotId: string | null;
  vehicleNumber: string | null;
  marka: string | null;
  status: 'ACTIVE' | 'CLOSED' | 'SUSPENDED';
  closedAt: Date | null;
  bookType: 'PACCI' | 'KATCHI';
  notes: string | null;
  createdAt: Date;
  createdBy: string;
  chamber?: { name: string } | null;
  ownerParty?: { name: string } | null;
  billingParty?: { name: string } | null;
  commodity?: { name: string } | null;
  variety?: { name: string } | null;
  ratePlan?: { name: string } | null;
}

interface OwnershipEvent {
  id: string;
  lotId: string;
  eventType: string;
  fromPartyId: string | null;
  fromParty: { name: string } | null;
  toPartyId: string;
  toParty: { name: string } | null;
  quantityBags: number;
  transferPricePkr: { toString(): string } | null;
  effectiveDate: Date;
  operatorId: string;
  operator: { name: string } | null;
  notes: string | null;
  createdAt: Date;
}

import { daysInStorage } from './days-in-storage';
import { settingsOn } from '../facility/settings-store';
import { openReservation } from '../outbound/reservation';
export { daysInStorage };

function toResponse(lot: LotRecord) {
  return {
    id: lot.id,
    facility_id: lot.facilityId,
    lot_number: lot.lotNumber,
    chamber_id: lot.chamberId,
    chamber_name: lot.chamber?.name ?? null,
    owner_party_id: lot.ownerPartyId,
    owner_party_name: lot.ownerParty?.name ?? null,
    billing_party_id: lot.billingPartyId,
    billing_party_name: lot.billingParty?.name ?? null,
    commodity_id: lot.commodityId,
    commodity_name: lot.commodity?.name ?? null,
    variety_id: lot.varietyId,
    variety_name: lot.variety?.name ?? null,
    rate_plan_id: lot.ratePlanId,
    rate_plan_name: lot.ratePlan?.name ?? null,
    quantity_bags: lot.quantityBags,
    current_balance_bags: lot.currentBalanceBags,
    accepted_weight_kg: recordedKg(lot.acceptedWeightKg),
    declared_weight_kg: lot.declaredWeightKg != null ? Number(lot.declaredWeightKg) : null,
    weight_dispute_flag: lot.weightDisputeFlag,
    weight_dispute_note: lot.weightDisputeNote,
    quality_grade_inbound: lot.qualityGradeInbound,
    inbound_date: lot.inboundDate.toISOString().slice(0, 10),
    entry_date: lot.entryDate.toISOString().slice(0, 10),
    parent_lot_id: lot.parentLotId,
    vehicle_number: lot.vehicleNumber,
    marka: lot.marka,
    status: lot.status,
    closed_at: lot.closedAt ? lot.closedAt.toISOString().slice(0, 10) : null,
    book_type: lot.bookType,
    notes: lot.notes,
    days_in_storage: daysInStorage(lot.inboundDate),
    created_at: lot.createdAt.toISOString(),
    created_by: lot.createdBy,
  };
}

export interface CreateLotInput {
  facilityId: string;
  createdBy: string;
  userRole?: string;
  /** Holds entries.backdate. Left out (internal callers), the old MANAGER+ rule decides. */
  canBackdate?: boolean;
  ownerPartyId: string;
  billingPartyId?: string;
  commodityId: string;
  varietyId?: string;
  ratePlanId: string;
  chamberId: string;
  quantityBags: number;
  acceptedWeightKg?: number;
  declaredWeightKg?: number;
  weightDisputeNote?: string;
  qualityGradeInbound?: 'A' | 'B' | 'C';
  inboundDate?: string;
  vehicleNumber?: string;
  marka?: string;
  notes?: string;
  bookType?: 'PACCI' | 'KATCHI';
  placements?: PlacementInput[];
  /** Stock brought over from the store's old records (docs/32 Stage 9): its old receipt number, */
  legacyReceiptNumber?: string;
  /** and the rent already billed or paid per unit for this stay, which is not billed again. */
  rentBilledCarriedPkr?: number;
}

export class LotService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly repo: LotRepository,
  ) {}

  async list(
    facilityId: string,
    query: {
      status?: 'ACTIVE' | 'CLOSED' | 'SUSPENDED';
      party_id?: string;
      commodity_id?: string;
      chamber_id?: string;
      inbound_date_from?: string;
      inbound_date_to?: string;
      marka?: string;
      search?: string;
      page: number;
      per_page: number;
    },
  ) {
    const { data, total } = await this.repo.findMany({
      facilityId,
      status: query.status,
      partyId: query.party_id,
      commodityId: query.commodity_id,
      chamberId: query.chamber_id,
      inboundDateFrom: query.inbound_date_from,
      inboundDateTo: query.inbound_date_to,
      marka: query.marka,
      search: query.search,
      page: query.page,
      perPage: query.per_page,
    });
    return {
      data: (data as unknown as LotRecord[]).map(toResponse),
      meta: { page: query.page, per_page: query.per_page, total },
    };
  }

  async getById(facilityId: string, id: string) {
    const lot = await this.repo.findById(facilityId, id);
    if (!lot) throw Errors.LOT_NOT_FOUND();
    const record = lot as unknown as LotRecord;
    // Peshgi against stock (docs/32 2.7): the desk is told that these goods secure an
    // unpaid peshgi before it books them out. A flag only: the amount is billing data,
    // and this endpoint is read by roles that may not see it.
    const rule = (await settingsOn(this.prisma, facilityId)).peshgi_leave_rule;
    const secured =
      rule !== 'ALLOW' &&
      record.status === 'ACTIVE' &&
      (await unpaidPeshgiOnLot(this.prisma, facilityId, record)) > 0;
    // What can still be booked: bags on withdrawals that have not left are not free.
    const reserved = await openReservation(this.prisma, facilityId, id);
    return {
      ...toResponse(record),
      available_bags: Math.max(0, record.currentBalanceBags - reserved.bags),
      secured_peshgi_unpaid: secured,
      peshgi_leave_rule: rule,
    };
  }

  async getOwnershipHistory(facilityId: string, id: string) {
    const lot = await this.repo.findById(facilityId, id);
    if (!lot) throw Errors.LOT_NOT_FOUND();
    const events = (await this.repo.findOwnershipHistory(id)) as OwnershipEvent[];
    return events.map((e) => ({
      id: e.id,
      lot_id: e.lotId,
      event_type: e.eventType,
      from_party_id: e.fromPartyId,
      from_party_name: e.fromParty?.name ?? null,
      to_party_id: e.toPartyId,
      to_party_name: e.toParty?.name ?? null,
      quantity_bags: e.quantityBags,
      transfer_price_pkr: e.transferPricePkr ? Number(e.transferPricePkr) : null,
      effective_date: e.effectiveDate.toISOString().slice(0, 10),
      operator_id: e.operatorId,
      operator_name: e.operator?.name ?? null,
      notes: e.notes,
      created_at: e.createdAt.toISOString(),
    }));
  }

  async create(input: CreateLotInput) {
    const warnings: string[] = [];

    // 1. Owner party
    const owner = await this.prisma.party.findFirst({
      where: { id: input.ownerPartyId, facilityId: input.facilityId },
    });
    if (!owner) throw Errors.VALIDATION_ERROR('Owner party not found', 'owner_party_id');
    if (!owner.isActive) {
      throw Errors.VALIDATION_ERROR('Owner party is inactive', 'owner_party_id');
    }
    // Storage is billed to the lot's parties, so they are customers (docs/25 R-01).
    receivableParty(owner, 'owner_party_id');

    // 2. Billing party. Named on the form, it is that party. Otherwise it is the owner,
    // or, where the store's arhtis pay for their farmers, the owner's arhti (docs/32 2.7).
    const arhtiPays =
      !input.billingPartyId &&
      owner.parentArhtiId != null &&
      (await settingsOn(this.prisma, input.facilityId)).bill_farmer_lots_to_arhti;
    const billingPartyId = input.billingPartyId ?? (arhtiPays ? owner.parentArhtiId! : input.ownerPartyId);
    if (billingPartyId !== input.ownerPartyId) {
      const billing = await this.prisma.party.findFirst({
        where: { id: billingPartyId, facilityId: input.facilityId },
      });
      if (!billing || !billing.isActive) {
        throw Errors.VALIDATION_ERROR('Billing party invalid or inactive', 'billing_party_id');
      }
      receivableParty(billing, 'billing_party_id');
    }

    // 3. Chamber
    const chamber = await this.prisma.chamber.findFirst({
      where: { id: input.chamberId, facilityId: input.facilityId },
    });
    if (!chamber) throw Errors.VALIDATION_ERROR('Chamber not found', 'chamber_id');
    if (!chamber.isActive) throw Errors.VALIDATION_ERROR('Chamber is inactive', 'chamber_id');
    if (
      chamber.commodityRestrictionId &&
      chamber.commodityRestrictionId !== input.commodityId
    ) {
      throw Errors.VALIDATION_ERROR(
        'Chamber is restricted to a different commodity',
        'chamber_id',
      );
    }

    // Facility settings drive the capacity-warning, weight-dispute and
    // backdating checks below.
    const settings = await settingsOn(this.prisma, input.facilityId);

    // Fields this store requires on the arrival form (docs/32 2.10).
    const missing = missingRequiredField(settings.field_rules, 'arrival', {
      variety_id: input.varietyId,
      marka: input.marka,
      vehicle_number: input.vehicleNumber,
      quality_grade_inbound: input.qualityGradeInbound,
      accepted_weight_kg: input.acceptedWeightKg,
      notes: input.notes,
    });
    if (missing) throw Errors.VALIDATION_ERROR(`${missing.label} is required at this store`, missing.field);

    // 3a. Capacity check (aggregate over ACTIVE lots)
    // The room these units take, in the room's capacity units (docs/32 2.4).
    const currentOccupancy = (await roomLoads(this.prisma, [input.chamberId])).get(input.chamberId) ?? 0;
    const goods = await this.prisma.commodity.findUnique({ where: { id: input.commodityId }, select: { spaceFactor: true } });
    const incoming = spaceTaken(input.quantityBags, goods?.spaceFactor ?? 1);
    if (currentOccupancy + incoming > chamber.maxCapacityBags) {
      throw Errors.CHAMBER_CAPACITY_EXCEEDED();
    }
    const warningPct = settings.chamber_capacity_warning_pct;
    if (currentOccupancy + incoming > chamber.maxCapacityBags * (warningPct / 100)) {
      warnings.push(
        `Chamber ${chamber.name} will be >${warningPct}% full after this inbound`,
      );
    }

    // 4. Rate plan
    const ratePlan = await this.prisma.ratePlan.findFirst({
      where: { id: input.ratePlanId, facilityId: input.facilityId },
    });
    if (!ratePlan) throw Errors.VALIDATION_ERROR('Rate plan not found', 'rate_plan_id');
    if (!ratePlan.isActive) {
      throw Errors.VALIDATION_ERROR('Rate plan is inactive', 'rate_plan_id');
    }
    // A rate agreed with one client prices only the lots he owns or is billed for (docs/32 2.5).
    if (ratePlan.partyId && ratePlan.partyId !== input.ownerPartyId && ratePlan.partyId !== billingPartyId) {
      throw Errors.VALIDATION_ERROR('This rate plan belongs to another client', 'rate_plan_id');
    }
    if (ratePlan.commodityId && ratePlan.commodityId !== input.commodityId) {
      throw Errors.VALIDATION_ERROR(
        'Rate plan does not apply to this commodity',
        'rate_plan_id',
      );
    }

    // 5. Weight dispute detection (absolute kg threshold from settings), only when both weights
    // were typed: weight is optional (docs/27).
    let disputeFlag = false;
    if (input.declaredWeightKg != null && input.acceptedWeightKg != null) {
      const varianceKg = Math.abs(input.acceptedWeightKg - input.declaredWeightKg);
      if (varianceKg > settings.weight_dispute_threshold_kg) disputeFlag = true;
    }
    if (disputeFlag && !input.weightDisputeNote) {
      throw Errors.WEIGHT_DISPUTE_UNRESOLVED();
    }

    // 6/7/8. Dates + lot number + insert in one transaction. "Today" is the
    // facility's calendar date, not the container's (UTC) one.
    const today = businessDate();
    const entryDate = fromIsoDate(today);
    const inboundIso = input.inboundDate ?? today;
    const inboundDate = fromIsoDate(inboundIso);

    // 5a. Date guards: below MANAGER, no future inbound date (it would shorten the
    // billed stay) and backdating only within the configured window; MANAGER+ may
    // exceed both (audit-logged via trigger).
    const isManager = input.canBackdate ?? roleAtLeast(input.userRole, 'MANAGER');
    if (!isManager && inboundIso > today) {
      throw Errors.DATE_IN_FUTURE('inbound_date');
    }
    const maxBackdateDays = settings.backdating_max_days;
    if (maxBackdateDays !== null && !isManager) {
      if (inboundIso < addDays(today, -maxBackdateDays)) {
        throw Errors.BACKDATING_LIMIT_EXCEEDED(maxBackdateDays);
      }
    }

    // Retry up to 5 times on unique-constraint collision (P2002) which
    // can occur under high concurrency despite the advisory lock.
    const MAX_RETRIES = 5;
    let lot: unknown;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        lot = await this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
          const lotNumber = await generateLotNumber(tx, input.facilityId, entryDate);
          const created = await tx.lot.create({
            data: {
              facilityId: input.facilityId,
              lotNumber,
              chamberId: input.chamberId,
              ownerPartyId: input.ownerPartyId,
              billingPartyId,
              commodityId: input.commodityId,
              varietyId: input.varietyId,
              ratePlanId: input.ratePlanId,
              quantityBags: input.quantityBags,
              currentBalanceBags: input.quantityBags,
              // 0 = not weighed; read back through recordedKg() (docs/27).
              acceptedWeightKg: input.acceptedWeightKg ?? 0,
              declaredWeightKg: input.declaredWeightKg,
              weightDisputeFlag: disputeFlag,
              weightDisputeNote: disputeFlag ? input.weightDisputeNote : null,
              qualityGradeInbound: input.qualityGradeInbound,
              inboundDate,
              entryDate,
              vehicleNumber: input.vehicleNumber,
              marka: input.marka,
              notes: input.notes,
              bookType: input.bookType ?? 'PACCI',
              legacyReceiptNumber: input.legacyReceiptNumber ?? null,
              rentBilledCarriedPkr: input.rentBilledCarriedPkr ?? 0,
              createdBy: input.createdBy,
            },
            include: LOT_INCLUDE_SHAPE,
          });

          await tx.ownershipHistory.create({
            data: {
              lotId: created.id,
              eventType: 'INITIAL',
              fromPartyId: null,
              toPartyId: input.ownerPartyId,
              quantityBags: input.quantityBags,
              effectiveDate: inboundDate,
              operatorId: input.createdBy,
            },
          });

          if (input.placements && input.placements.length > 0) {
            const placementWarnings = await applyPlacements(tx, {
              facilityId: input.facilityId,
              lotId: created.id,
              chamberId: input.chamberId,
              currentBalanceBags: input.quantityBags,
              placements: input.placements,
              movedBy: input.createdBy,
            });
            warnings.push(...placementWarnings);
          }

          return created;
        });
        break; // success
      } catch (err: unknown) {
        const isUniqueViolation =
          err instanceof Error &&
          'code' in err &&
          (err as { code: string }).code === 'P2002';
        if (!isUniqueViolation || attempt === MAX_RETRIES - 1) throw err;
        // retry
      }
    }

    const response = toResponse(lot as unknown as LotRecord);
    return { ...response, warnings: warnings.length > 0 ? warnings : undefined };
  }

  async update(
    facilityId: string,
    id: string,
    input: { notes?: string; qualityGradeInbound?: 'A' | 'B' | 'C'; marka?: string },
  ) {
    const lot = (await this.repo.findById(facilityId, id)) as LotRecord | null;
    if (!lot) throw Errors.LOT_NOT_FOUND();
    if (lot.status === 'CLOSED') throw Errors.LOT_CLOSED();

    const updated = await this.repo.update(id, {
      ...(input.notes !== undefined && { notes: input.notes }),
      ...(input.qualityGradeInbound !== undefined && {
        qualityGradeInbound: input.qualityGradeInbound,
      }),
      ...(input.marka !== undefined && { marka: input.marka }),
    });
    return toResponse(updated as unknown as LotRecord);
  }

  async getReceipt(facilityId: string, id: string) {
    const lot = await this.repo.findById(facilityId, id);
    if (!lot) throw Errors.LOT_NOT_FOUND();

    const typedLot = lot as unknown as LotRecord & {
      chamber: { name: string } | null;
      ownerParty: { name: string; nameUrdu: string | null } | null;
      commodity: { name: string } | null;
      variety: { name: string } | null;
      ratePlan: { name: string; rateAmountPkr: { toString(): string }; rateType: string } | null;
      createdByUser: { name: string } | null;
      facility?: { name: string; city: string } | null;
    };

    // Fetch facility separately (not in standard include)
    const facility = await this.prisma.facility.findUnique({
      where: { id: facilityId },
      select: { name: true, city: true, settings: true, address: true, phone: true, gstNumber: true },
    });
    const settings = resolveFacilitySettings(facility?.settings ?? null);
    const numberLocale = settings.number_format;
    // A facility that hides weights prints none, not even a lot weighed before it switched (docs/27).
    const showWeights = !settings.hide_weights;

    const data: StorageReceiptData = {
      facilityName: facility?.name ?? 'ColdChain',
      facilityCity: facility?.city ?? '',
      facilityContact: storeContact(facility),
      lotNumber: typedLot.lotNumber,
      inboundDate: typedLot.inboundDate.toISOString().slice(0, 10),
      entryDate: typedLot.entryDate.toISOString().slice(0, 10),
      ownerName: typedLot.ownerParty?.name ?? '',
      ownerNameUrdu: null,
      commodityName: typedLot.commodity?.name ?? '',
      ...(await lotUnit(this.prisma, id).then(({ unitLabel, unitLabelUrdu }) => ({ unitLabel, unitLabelUrdu }))),
      varietyName: typedLot.variety?.name ?? null,
      quantityBags: typedLot.quantityBags,
      acceptedWeightKg: showWeights ? recordedKg(typedLot.acceptedWeightKg) : null,
      declaredWeightKg: showWeights ? recordedKg(typedLot.declaredWeightKg) : null,
      weightDisputeFlag: showWeights && typedLot.weightDisputeFlag,
      weightDisputeNote: showWeights ? typedLot.weightDisputeNote : null,
      qualityGradeInbound: typedLot.qualityGradeInbound,
      chamberName: typedLot.chamber?.name ?? '',
      ratePlanName: typedLot.ratePlan?.name ?? '',
      rateAmountPkr: typedLot.ratePlan ? Number(typedLot.ratePlan.rateAmountPkr) : 0,
      rateType: typedLot.ratePlan ? (RATE_UNIT_LABEL[typedLot.ratePlan.rateType as RateType] ?? typedLot.ratePlan.rateType) : '',
      vehicleNumber: typedLot.vehicleNumber,
      marka: typedLot.marka,
      operatorName: typedLot.createdByUser?.name ?? '',
      bookType: typedLot.bookType,
    };

    const pdfBuffer = await renderStorageReceipt(data, numberLocale);
    return { lotNumber: typedLot.lotNumber, pdfBuffer };
  }
}
