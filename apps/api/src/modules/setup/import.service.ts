import type { PrismaClient } from '@coldchain/db';
import {
  ImportPartyRow,
  ImportPeshgiRow,
  ImportStockRow,
  type ImportPartyRowType,
  type ImportRowResult,
  type ImportStockRowType,
} from '@coldchain/shared';
import { AppError } from '../../common/errors';
import { PartyRepository } from '../party/party.repository';
import { PartyService } from '../party/party.service';
import { LotRepository } from '../lot/lot.repository';
import { LotService } from '../lot/lot.service';
import { JournalEntryService } from '../accounting/journal-entry.service';
import { PeriodLockService } from '../accounting/period-lock.service';
import { PeshgiService } from '../peshgi/peshgi.service';

/**
 * Bringing a store's old records in (docs/32 Stage 9): its clients, and the stock already in
 * its rooms. Every row goes through the same service as the screens (the party form, the
 * arrival form), so every check applies: capacity, client rates, required fields, numbering.
 *
 * A dry run checks every row and writes nothing. A real run creates what is new and reports
 * the rest by row number; a row that fails does not stop the others. Clients are keyed by
 * phone and stock by its old receipt number, so the same file run twice adds nothing.
 */
type User = { userId: string; role: string };
const digits = (s: string) => s.replace(/\D/g, '');
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function zodMessage(issues: { path: (string | number)[]; message: string }[]) {
  return issues.map((i) => `${i.path.join('.') || 'row'}: ${i.message}`).join('; ');
}

export class ImportService {
  private parties: PartyService;
  private lots: LotService;
  private peshgi: PeshgiService;

  constructor(private prisma: PrismaClient) {
    this.parties = new PartyService(new PartyRepository(prisma));
    this.lots = new LotService(prisma, new LotRepository(prisma));
    this.peshgi = new PeshgiService(prisma, new JournalEntryService(prisma, new PeriodLockService(prisma)));
  }

  /** Clients. Arhtis are taken first, so a farmer can name an arhti further down the file. */
  async importParties(facilityId: string, user: User, raw: Record<string, unknown>[], dryRun: boolean): Promise<ImportRowResult[]> {
    const results: ImportRowResult[] = new Array(raw.length);
    const parsed: { index: number; row: ImportPartyRowType }[] = [];
    raw.forEach((r, index) => {
      const p = ImportPartyRow.safeParse(r);
      if (p.success) parsed.push({ index, row: p.data });
      else results[index] = { row: index + 1, status: 'error', message: zodMessage(p.error.issues) };
    });

    const existing = await this.prisma.party.findMany({
      where: { facilityId },
      select: { id: true, name: true, phonePrimary: true, partyType: true },
    });
    const byPhone = new Map(existing.map((p) => [digits(p.phonePrimary), p]));
    const seenInFile = new Set<string>();

    const order = [...parsed].sort((a, b) => Number(b.row.type === 'ARHTI') - Number(a.row.type === 'ARHTI'));
    for (const { index, row } of order) {
      const phone = digits(row.phone);
      const at = { row: index + 1 };
      if (seenInFile.has(phone)) {
        results[index] = { ...at, status: 'error', message: `Phone ${row.phone} appears twice in the file` };
        continue;
      }
      seenInFile.add(phone);
      const found = byPhone.get(phone);
      if (found) {
        results[index] = { ...at, status: 'kept', id: found.id, message: `Already in the store as ${found.name}` };
        continue;
      }
      let parentArhtiId: string | undefined;
      if (row.arhti) {
        const arhtis = [...byPhone.values()].filter(
          (p) => p.partyType === 'ARHTI' && (same(p.name, row.arhti!) || (digits(row.arhti!) !== '' && digits(p.phonePrimary) === digits(row.arhti!))),
        );
        if (arhtis.length !== 1) {
          results[index] = {
            ...at,
            status: 'error',
            message: arhtis.length === 0 ? `No arhti called ${row.arhti}` : `More than one arhti matches ${row.arhti}; use his phone`,
          };
          continue;
        }
        parentArhtiId = arhtis[0]!.id;
      }
      if (dryRun) {
        results[index] = { ...at, status: 'would create' };
        // A dry run still lets the farmers below find this arhti.
        if (row.type === 'ARHTI') byPhone.set(phone, { id: `new-${index}`, name: row.name, phonePrimary: row.phone, partyType: 'ARHTI' });
        continue;
      }
      try {
        const created = (await this.parties.create(
          {
            facilityId,
            createdBy: user.userId,
            name: row.name,
            nameUrdu: row.name_urdu,
            partyType: row.type,
            phonePrimary: row.phone,
            cnic: row.cnic,
            parentArhtiId,
            creditLimitPkr: row.credit_limit_pkr,
            creditTermsDays: 30,
          } as never,
          true,
        )) as { id: string };
        results[index] = { ...at, status: 'created', id: created.id };
        byPhone.set(phone, { id: created.id, name: row.name, phonePrimary: row.phone, partyType: row.type });
      } catch (e) {
        results[index] = { ...at, status: 'error', message: message(e) };
      }
    }
    return results;
  }

  /** Stock already in the rooms, as lots with their real arrival dates. */
  async importStock(facilityId: string, user: User, raw: Record<string, unknown>[], dryRun: boolean): Promise<ImportRowResult[]> {
    const [parties, goods, rooms, plans, imported] = await Promise.all([
      this.prisma.party.findMany({ where: { facilityId, isActive: true }, select: { id: true, name: true, phonePrimary: true } }),
      this.prisma.commodity.findMany({ select: { id: true, name: true } }),
      this.prisma.chamber.findMany({ where: { facilityId, isActive: true }, select: { id: true, name: true } }),
      this.prisma.ratePlan.findMany({ where: { facilityId, isActive: true }, select: { id: true, name: true } }),
      this.prisma.lot.findMany({
        where: { facilityId, legacyReceiptNumber: { not: null } },
        select: { id: true, legacyReceiptNumber: true },
      }),
    ]);
    const done = new Map(imported.map((l) => [l.legacyReceiptNumber!.toLowerCase(), l.id]));
    const seen = new Set<string>();

    const one = <T extends { name: string }>(list: T[], name: string, what: string): T | string => {
      const hits = list.filter((x) => same(x.name, name));
      if (hits.length === 1) return hits[0]!;
      return hits.length === 0 ? `No ${what} called ${name}` : `More than one ${what} called ${name}`;
    };

    const results: ImportRowResult[] = [];
    for (const [index, r] of raw.entries()) {
      const at = { row: index + 1 };
      const p = ImportStockRow.safeParse(r);
      if (!p.success) {
        results.push({ ...at, status: 'error', message: zodMessage(p.error.issues) });
        continue;
      }
      const row: ImportStockRowType = p.data;
      const key = row.receipt_no.toLowerCase();
      if (seen.has(key)) {
        results.push({ ...at, status: 'error', message: `Receipt ${row.receipt_no} appears twice in the file` });
        continue;
      }
      seen.add(key);
      if (done.has(key)) {
        results.push({ ...at, status: 'kept', id: done.get(key), message: `Receipt ${row.receipt_no} is already in the store` });
        continue;
      }
      const owners = digits(row.owner).length >= 7
        ? parties.filter((x) => digits(x.phonePrimary) === digits(row.owner))
        : parties.filter((x) => same(x.name, row.owner));
      if (owners.length !== 1) {
        results.push({
          ...at,
          status: 'error',
          message: owners.length === 0 ? `No client ${row.owner}` : `More than one client called ${row.owner}; use his phone`,
        });
        continue;
      }
      const g = one(goods, row.goods, 'goods');
      const room = one(rooms, row.room, 'room');
      const plan = one(plans, row.rate_plan, 'rent plan');
      const problem = [g, room, plan].find((x): x is string => typeof x === 'string');
      if (problem) {
        results.push({ ...at, status: 'error', message: problem });
        continue;
      }
      if (dryRun) {
        results.push({ ...at, status: 'would create' });
        continue;
      }
      try {
        const created = (await this.lots.create({
          facilityId,
          createdBy: user.userId,
          userRole: user.role,
          // Old stock carries its real arrival date, however far back.
          canBackdate: true,
          ownerPartyId: owners[0]!.id,
          commodityId: (g as { id: string }).id,
          ratePlanId: (plan as { id: string }).id,
          chamberId: (room as { id: string }).id,
          quantityBags: row.quantity,
          inboundDate: row.arrival_date,
          marka: row.marka,
          notes: `Brought over from the old records, receipt ${row.receipt_no}`,
          legacyReceiptNumber: row.receipt_no,
          rentBilledCarriedPkr: row.rent_paid_per_unit ?? 0,
        })) as { lot?: { id: string }; id?: string };
        const id = created.lot?.id ?? created.id;
        results.push({ ...at, status: 'created', id });
        done.set(key, id ?? '');
      } catch (e) {
        results.push({ ...at, status: 'error', message: message(e) });
      }
    }
    return results;
  }

  /** Peshgi still owed under the old records: each a full peshgi document (PeshgiService.bringForward). */
  async importPeshgi(facilityId: string, user: User, raw: Record<string, unknown>[], dryRun: boolean): Promise<ImportRowResult[]> {
    const [parties, loans, lots] = await Promise.all([
      this.prisma.party.findMany({ where: { facilityId, isActive: true }, select: { id: true, name: true, phonePrimary: true } }),
      this.prisma.partyLoan.findMany({ where: { facilityId, legacyReference: { not: null } }, select: { id: true, legacyReference: true } }),
      this.prisma.lot.findMany({
        where: { facilityId, legacyReceiptNumber: { not: null }, status: 'ACTIVE' },
        select: { id: true, legacyReceiptNumber: true, ownerPartyId: true },
      }),
    ]);
    const done = new Map(loans.map((l) => [l.legacyReference!.toLowerCase(), l.id]));
    const seen = new Set<string>();
    const results: ImportRowResult[] = [];
    for (const [index, r] of raw.entries()) {
      const at = { row: index + 1 };
      const p = ImportPeshgiRow.safeParse(r);
      if (!p.success) {
        results.push({ ...at, status: 'error', message: zodMessage(p.error.issues) });
        continue;
      }
      const row = p.data;
      const key = row.reference.toLowerCase();
      if (seen.has(key)) {
        results.push({ ...at, status: 'error', message: `Reference ${row.reference} appears twice in the file` });
        continue;
      }
      seen.add(key);
      if (done.has(key)) {
        results.push({ ...at, status: 'kept', id: done.get(key), message: `Reference ${row.reference} is already in the store` });
        continue;
      }
      const clients = digits(row.client).length >= 7
        ? parties.filter((x) => digits(x.phonePrimary) === digits(row.client))
        : parties.filter((x) => same(x.name, row.client));
      if (clients.length !== 1) {
        results.push({
          ...at,
          status: 'error',
          message: clients.length === 0 ? `No client ${row.client}` : `More than one client called ${row.client}; use his phone`,
        });
        continue;
      }
      const receipts = (row.lots ?? '').split(';').map((x) => x.trim()).filter(Boolean);
      const lotIds: string[] = [];
      const missing = receipts.filter((no) => {
        const hit = lots.find((l) => same(l.legacyReceiptNumber!, no) && l.ownerPartyId === clients[0]!.id);
        if (hit) lotIds.push(hit.id);
        return !hit;
      });
      if (missing.length) {
        results.push({ ...at, status: 'error', message: `No stock of this client with receipt ${missing.join(', ')}` });
        continue;
      }
      if (dryRun) {
        results.push({ ...at, status: 'would create' });
        continue;
      }
      try {
        const loan = (await this.peshgi.bringForward(facilityId, user.userId, {
          partyId: clients[0]!.id,
          amountPkr: row.amount_pkr,
          issueDate: row.issue_date,
          reference: row.reference,
          notes: row.note,
          lotIds,
        })) as { id: string };
        results.push({ ...at, status: 'created', id: loan.id });
        done.set(key, loan.id);
      } catch (e) {
        results.push({ ...at, status: 'error', message: message(e) });
      }
    }
    return results;
  }

  async run(facilityId: string, user: User, kind: string, rows: Record<string, unknown>[], dryRun: boolean) {
    const results =
      kind === 'parties'
        ? await this.importParties(facilityId, user, rows, dryRun)
        : kind === 'stock'
          ? await this.importStock(facilityId, user, rows, dryRun)
          : kind === 'peshgi'
            ? await this.importPeshgi(facilityId, user, rows, dryRun)
            : (() => {
              throw new AppError('IMPORT_KIND_UNKNOWN', 'Import clients (parties), stock or peshgi', 404);
            })();
    const count = (s: ImportRowResult['status']) => results.filter((r) => r.status === s).length;
    return {
      kind,
      dry_run: dryRun,
      counts: { created: count('created'), would_create: count('would create'), kept: count('kept'), errors: count('error') },
      rows: results,
    };
  }
}
