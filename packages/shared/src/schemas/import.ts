import { z } from 'zod';

/**
 * Bringing a store's old records in (docs/32 Stage 9). Each file is a list of rows; a row
 * that fails is reported by its number and the rest go ahead. Every import can be checked
 * first (a dry run writes nothing), and running the same file twice adds nothing.
 */
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().max(max).optional());
const optionalNumber = z.preprocess((v) => (v === '' || v === null ? undefined : v), z.coerce.number().nonnegative().optional());

export const ImportPartyRow = z.object({
  name: text(200),
  /** FARMER, TRADER, ARHTI, BUYER or OTHER (any case). */
  type: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.enum(['FARMER', 'TRADER', 'ARHTI', 'BUYER', 'OTHER']),
  ),
  phone: text(20),
  name_urdu: optionalText(200),
  /** The arhti who pays for this farmer: his name or phone, imported or already in the store. */
  arhti: optionalText(200),
  credit_limit_pkr: optionalNumber,
  cnic: optionalText(15),
});
export type ImportPartyRowType = z.infer<typeof ImportPartyRow>;

export const ImportStockRow = z.object({
  /** The number on the store's own paper receipt: an import keys on it. */
  receipt_no: text(40),
  /** The owner's phone, or his name when it is unique. */
  owner: text(200),
  goods: text(100),
  quantity: z.coerce.number().int().positive(),
  arrival_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
  room: text(100),
  rate_plan: text(200),
  marka: optionalText(100),
  /** Rent already billed or paid per unit for this stay in the old records: not billed again. */
  rent_paid_per_unit: optionalNumber,
});
export type ImportStockRowType = z.infer<typeof ImportStockRow>;

export const ImportPeshgiRow = z.object({
  /** The store's own reference for this peshgi: an import keys on it. */
  reference: text(40),
  /** The client's phone, or his name when it is unique. */
  client: text(200),
  /** What is still owed, not what was first lent. */
  amount_pkr: z.coerce.number().positive(),
  issue_date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD'),
  /** Old receipt numbers of the imported stock it is lent against, separated by ";". */
  lots: optionalText(400),
  note: optionalText(300),
});
export type ImportPeshgiRowType = z.infer<typeof ImportPeshgiRow>;

export const ImportRequest = z.object({
  dry_run: z.boolean().default(true),
  rows: z.array(z.record(z.unknown())).min(1).max(5000),
});
export type ImportRequestType = z.infer<typeof ImportRequest>;

export type ImportRowResult = {
  row: number;
  status: 'created' | 'would create' | 'kept' | 'error';
  id?: string;
  message?: string;
};
