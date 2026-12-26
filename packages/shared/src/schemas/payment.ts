import { z } from 'zod';
import { PaymentMethod, PaymentStatus, ClearanceStatus } from './enums';

// Discriminated allocation union â€” accepts either an invoice or a loan target.
// Legacy payloads `{invoice_id, allocated_amount_pkr}` are still accepted; the
// loan variant must explicitly set target='LOAN'.
const InvoiceAllocationLine = z.object({
  target: z.literal('INVOICE').optional().default('INVOICE'),
  invoice_id: z.string().uuid(),
  allocated_amount_pkr: z.number().positive(),
});

const LoanAllocationLine = z.object({
  target: z.literal('LOAN'),
  loan_id: z.string().uuid(),
  allocated_amount_pkr: z.number().positive(),
});

export const AllocationLine = z.union([LoanAllocationLine, InvoiceAllocationLine]);
export type AllocationLineType = z.infer<typeof AllocationLine>;

// CreatePaymentRequest
export const CreatePaymentRequest = z.object({
  party_id: z.string().uuid(),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount_pkr: z.number().positive(),
  payment_method: PaymentMethod,
  reference_number: z.string().max(100).optional(),
  // Tax the customer deducted at source (s.153). amount_pkr stays GROSS — it
  // is what settles the invoice — so allocation validation is unaffected.
  tax_withheld_pkr: z.number().nonnegative().optional(),
  is_advance: z.boolean().optional().default(false),
  cheque_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /**
   * Only for a receipt that settles nothing yet (on account, or an advance). When it
   * settles invoices or loans their book decides, and a conflicting value is refused.
   */
  book_type: z.enum(['PACCI', 'KATCHI']).optional(),
  notes: z.string().optional(),
  allocations: z.array(AllocationLine).optional().default([]),
});
export type CreatePaymentRequestType = z.infer<typeof CreatePaymentRequest>;

// AllocatePaymentRequest â€” add allocations to an existing payment
export const AllocatePaymentRequest = z.object({
  allocations: z.array(AllocationLine).min(1),
  /** When an advance is applied (its JE-04 date). Defaults to today. */
  applied_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type AllocatePaymentRequestType = z.infer<typeof AllocatePaymentRequest>;

// DishonourPaymentRequest
export const DishonourPaymentRequest = z.object({
  notes: z.string().optional(),
  /** Defaults to today when omitted — see payment.service.ts `dishonour()`. */
  dishonour_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type DishonourPaymentRequestType = z.infer<typeof DishonourPaymentRequest>;

// ClearPaymentRequest — mark a PENDING cheque as cleared (phase/25)
export const ClearPaymentRequest = z.object({
  /** Defaults to today when omitted — see payment.service.ts `clear()`. */
  clear_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type ClearPaymentRequestType = z.infer<typeof ClearPaymentRequest>;

// PaymentListQuery
export const PaymentListQuery = z.object({
  party_id: z.string().uuid().optional(),
  /** Only receipts with a live allocation to this invoice. */
  invoice_id: z.string().uuid().optional(),
  status: PaymentStatus.optional(),
  payment_method: PaymentMethod.optional(),
  date_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  date_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
});
export type PaymentListQueryType = z.infer<typeof PaymentListQuery>;

// PaymentAllocationResponse
export const PaymentAllocationResponse = z.object({
  id: z.string().uuid(),
  payment_id: z.string().uuid(),
  target: z.enum(['INVOICE', 'LOAN']),
  invoice_id: z.string().uuid().nullable(),
  invoice_number: z.string().nullable(),
  loan_id: z.string().uuid().nullable(),
  loan_number: z.string().nullable(),
  allocated_amount_pkr: z.number(),
});
export type PaymentAllocationResponseType = z.infer<typeof PaymentAllocationResponse>;

// PaymentResponse
export const PaymentResponse = z.object({
  id: z.string().uuid(),
  facility_id: z.string().uuid(),
  party_id: z.string().uuid(),
  party_name: z.string(),
  payment_date: z.string(),
  amount_pkr: z.number(),
  payment_method: PaymentMethod,
  receipt_number: z.string().nullable(),
  tax_withheld_pkr: z.number(),
  cash_received_pkr: z.number(),
  reference_number: z.string().nullable(),
  is_advance: z.boolean(),
  status: PaymentStatus,
  clearance_status: ClearanceStatus,
  cheque_date: z.string().nullable(),
  book_type: z.enum(['PACCI', 'KATCHI']),
  notes: z.string().nullable(),
  created_at: z.string(),
  created_by_name: z.string(),
  unallocated_pkr: z.number(),
  can_allocate: z.boolean(),
  can_clear: z.boolean(),
  can_dishonour: z.boolean(),
  allocations: z.array(PaymentAllocationResponse),
});
export type PaymentResponseType = z.infer<typeof PaymentResponse>;

export const PartyLedgerQuery = z.object({
  date_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  date_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  book_type: z.enum(['PACCI', 'KATCHI']).optional(),
});
export type PartyLedgerQueryType = z.infer<typeof PartyLedgerQuery>;

// PartyLedgerEntry — one journal entry's effect on the party's receivable (the AR read model)
export const PartyLedgerEntry = z.object({
  date: z.string(),
  type: z.enum([
    'OPENING_BALANCE',
    'INVOICE',
    'SURCHARGE',
    'PAYMENT',
    'ADVANCE_APPLIED',
    'CREDIT_NOTE',
    'WRITE_OFF',
    'REVERSAL',
    'ADJUSTMENT',
  ]),
  reference: z.string().nullable(),
  description: z.string(),
  debit_pkr: z.number(),
  credit_pkr: z.number(),
  balance_pkr: z.number(),
  id: z.string().uuid(),
});
export type PartyLedgerEntryType = z.infer<typeof PartyLedgerEntry>;

// PartyLedgerResponse
/** What a client pays to be clear today: the books' figure plus what is not in the books yet. */
export const PartyHisab = z.object({
  as_of: z.string(),
  goods: z.array(
    z.object({
      lot_id: z.string().uuid(),
      lot_number: z.string(),
      marka: z.string().nullable(),
      owner_party_name: z.string().nullable(),
      commodity_name: z.string(),
      bags: z.number(),
      since: z.string(),
      /** Rent to today not billed yet, sales tax included. */
      rent_pkr: z.number(),
    }),
  ),
  /** Posted but dated after the statement ends: a truck booked ahead, a post-dated receipt. */
  later_dated_pkr: z.number(),
  unbilled_rent_pkr: z.number(),
  draft_bills_pkr: z.number(),
  advance_held_pkr: z.number(),
  settle_today_pkr: z.number(),
});
export type PartyHisabType = z.infer<typeof PartyHisab>;

export const PartyLedgerResponse = z.object({
  party_id: z.string().uuid(),
  party_name: z.string(),
  opening_balance_pkr: z.number().default(0),
  entries: z.array(PartyLedgerEntry),
  total_debit_pkr: z.number(),
  total_credit_pkr: z.number(),
  closing_balance_pkr: z.number(),
  /** Unpaid peshgi on this book, and the closing balance plus it (docs/31 A-1). */
  peshgi_outstanding_pkr: z.number().default(0),
  total_owed_pkr: z.number().default(0),
  /** On the party statement that runs to today; null when it ends earlier. */
  hisab: PartyHisab.nullable().optional(),
});
export type PartyLedgerResponseType = z.infer<typeof PartyLedgerResponse>;
