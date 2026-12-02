import type { Prisma, PrismaClient } from '@coldchain/db';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Peshgi against stock (docs/32 section 2.7).
 *
 * The unpaid peshgi a lot secures: the ACTIVE loans of the lot's owner or billing party
 * that name this lot, plus those that name no lot at all (secured by all the client's
 * goods, which is how every loan made before 0053 is read). The one rule the withdrawal
 * booking, the lot page and the issue limit share.
 */
export async function unpaidPeshgiOnLot(
  db: Db,
  facilityId: string,
  lot: { id: string; ownerPartyId: string; billingPartyId: string },
): Promise<number> {
  const loans = await db.partyLoan.findMany({
    where: {
      facilityId,
      status: 'ACTIVE',
      balanceOutstandingPkr: { gt: 0 },
      partyId: { in: [lot.ownerPartyId, lot.billingPartyId] },
      OR: [{ securedLots: { some: { lotId: lot.id } } }, { securedLots: { none: {} } }],
    },
    select: { balanceOutstandingPkr: true },
  });
  return Math.round(loans.reduce((s, l) => s + Number(l.balanceOutstandingPkr), 0) * 100) / 100;
}
