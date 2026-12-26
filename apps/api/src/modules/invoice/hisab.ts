import type { BookType, Prisma, PrismaClient } from '@coldchain/db';
import {
  AR_CONTROL_ACCOUNTS,
  SYSTEM_ACCOUNTS,
  businessDate,
  fromIsoDate,
  round2,
  sumMoney,
  toIsoDate,
  type PartyHisabType,
} from '@coldchain/shared';
import { partyBalances, signedBalance } from '../accounting/ledger';
import { previewRentPeriodBill } from './invoice.builder';
import { arBalances, peshgiOutstanding } from './receivables';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * What a client pays to be clear today: what the books say he owes (`totalOwed`, the statement's
 * own figure), plus what is not in the books yet (rent on goods still in the room, bills not
 * finalised), less the advances held for him. Reads only; nothing is billed.
 *
 * Everything posted counts, whatever date it carries. A truck booked for tomorrow and paid today
 * has its bill dated tomorrow and its cash today: stop at today and a client who is clear reads
 * as in credit. What the statement leaves out for its date is its own line (`later_dated_pkr`).
 *
 * Rent is priced exactly as his month-end bill would price it, and a draft of that bill already
 * counts as billed (rentBilledPerUnit), so the two are never both in the sum. Charges added at
 * dispatch (loading) are not here: the goods have not gone. Null for a supplier, who is never billed.
 *
 * ponytail: about five small reads per lot; price the lots together if one client holds hundreds.
 */
export async function hisabToday(
  db: Db,
  args: { facilityId: string; partyId: string; book: BookType; totalOwed: number },
): Promise<PartyHisabType | null> {
  const { facilityId, partyId, book } = args;
  const party = await db.party.findFirst({ where: { id: partyId, facilityId }, select: { controlAccountCode: true } });
  if (!party || !(AR_CONTROL_ACCOUNTS as readonly string[]).includes(party.controlAccountCode)) return null;

  const today = businessDate();
  const lots = await db.lot.findMany({
    where: { facilityId, billingPartyId: partyId, bookType: book, status: 'ACTIVE', currentBalanceBags: { gt: 0 } },
    select: {
      id: true,
      lotNumber: true,
      marka: true,
      currentBalanceBags: true,
      inboundDate: true,
      ownerParty: { select: { name: true } },
      commodity: { select: { name: true } },
    },
    orderBy: [{ inboundDate: 'asc' }, { lotNumber: 'asc' }],
  });
  const goods = [];
  for (const lot of lots) {
    const price = await previewRentPeriodBill(db, { facilityId, lotId: lot.id, asOf: fromIsoDate(today) });
    goods.push({
      lot_id: lot.id,
      lot_number: lot.lotNumber,
      marka: lot.marka,
      owner_party_name: lot.ownerParty?.name ?? null,
      commodity_name: lot.commodity.name,
      bags: lot.currentBalanceBags,
      since: toIsoDate(lot.inboundDate),
      rent_pkr: price?.total ?? 0,
    });
  }

  const drafts = await db.invoice.aggregate({
    where: { facilityId, billingPartyId: partyId, bookType: book, status: 'DRAFT' },
    _sum: { totalPkr: true },
  });
  const advances = await partyBalances(db, { facilityId, book, partyId, accounts: [SYSTEM_ACCOUNTS.CUSTOMER_ADVANCES] });
  const receivable = (await arBalances(db, { facilityId, book, partyId })).get(partyId) ?? 0;
  const owed = round2(receivable + (await peshgiOutstanding(db, { facilityId, book, partyId })));

  const unbilledRent = sumMoney(goods.map((g) => g.rent_pkr));
  const draftBills = round2(Number(drafts._sum.totalPkr ?? 0));
  const advanceHeld = signedBalance(advances.get(partyId), 'CREDIT');
  return {
    as_of: today,
    goods,
    later_dated_pkr: round2(owed - args.totalOwed),
    unbilled_rent_pkr: unbilledRent,
    draft_bills_pkr: draftBills,
    advance_held_pkr: advanceHeld,
    settle_today_pkr: round2(owed + unbilledRent + draftBills - advanceHeld),
  };
}
