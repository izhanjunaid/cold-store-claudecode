import type { Prisma } from '@coldchain/db';
import type { NumberedPaper } from '@coldchain/shared';
import { advisoryXactLock } from './advisory-lock';
import { documentNumberPrefix } from './document-number';
import { settingsOn } from '../modules/facility/settings-store';

/**
 * A store's own numbering for a paper (docs/32 section 2.9).
 *
 * Returns the next number when the store has set its own numbering for this paper, and
 * null when it has not: the caller then uses the built-in numbering, unchanged. So a
 * store that sets nothing sees no difference.
 *
 * A number is CODE-PERIOD-NNNN, or CODE-NNNN for one unbroken series. The count is the
 * highest number already issued under the same code and period, plus one, and never
 * below the store's starting number: that is how a store carries on from its paper books.
 */

/** The table and column each paper's number lives in. A closed list: both go into SQL. */
const PAPER = {
  lot: { table: 'lots', column: 'lot_number' },
  dispatch_note: { table: 'outbound_events', column: 'dispatch_note_number' },
  invoice: { table: 'invoices', column: 'invoice_number' },
  receipt: { table: 'payments', column: 'receipt_number' },
} as const satisfies Record<NumberedPaper, { table: string; column: string }>;

export async function storeNumber(
  tx: Prisma.TransactionClient,
  facilityId: string,
  paper: NumberedPaper,
  date: Date,
): Promise<string | null> {
  const rule = (await settingsOn(tx, facilityId)).numbering?.[paper];
  if (!rule) return null;

  // The code is letters and digits only (the schema enforces it), so the prefix is safe
  // inside the pattern below.
  const prefix = rule.period === 'none' ? `${rule.code}-` : documentNumberPrefix(rule.code, date, rule.period);
  await advisoryXactLock(tx, `${facilityId}:${prefix}`);
  const { table, column } = PAPER[paper];
  const rows = await tx.$queryRawUnsafe<{ last: number | bigint | null }[]>(
    `SELECT MAX(CAST(substring(${column} from ${prefix.length + 1}) AS BIGINT)) AS last
     FROM ${table}
     WHERE facility_id = $1::uuid AND ${column} ~ $2`,
    facilityId,
    `^${prefix}[0-9]+$`,
  );
  const next = Math.max(Number(rows[0]?.last ?? 0) + 1, rule.start ?? 1);
  return `${prefix}${String(next).padStart(rule.width ?? 4, '0')}`;
}
