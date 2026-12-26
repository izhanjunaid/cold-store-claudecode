import { GATE_COUNT_TRIES, MANAGER_ASK_TEXT, MANAGER_REASON_TEXT, type ManagerAskCode, type ManagerReasonCode } from '@coldchain/shared';

export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number = 400,
    public readonly field?: string,
    /** Machine-readable extras for the client (e.g. `tries_left`): never a figure the caller may not see. */
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

// Error codes from 10_api_design.md §5
export const Errors = {
  AUTH_INVALID: (msg = 'Invalid or expired token') => new AppError('AUTH_INVALID', msg, 401),
  FORBIDDEN: (msg = 'Insufficient permissions') => new AppError('FORBIDDEN', msg, 403),
  PARTY_NOT_FOUND: () => new AppError('PARTY_NOT_FOUND', 'Party does not exist', 404),
  PARTNER_NOT_FOUND: () => new AppError('PARTNER_NOT_FOUND', 'Owner does not exist', 404),
  LOT_NOT_FOUND: () => new AppError('LOT_NOT_FOUND', 'Lot does not exist', 404),
  LOT_CLOSED: () => new AppError('LOT_CLOSED', 'Lot is closed; no operations allowed', 409),
  LOT_BALANCE_INSUFFICIENT: (balance: number, requested: number) =>
    new AppError(
      'LOT_BALANCE_INSUFFICIENT',
      `Cannot withdraw ${requested} bags. Lot balance is ${balance} bags.`,
      422,
      'quantity_withdrawn_bags',
    ),
  WEIGHT_DISPUTE_UNRESOLVED: () =>
    new AppError('WEIGHT_DISPUTE_UNRESOLVED', 'Dispute note required', 422),
  INVOICE_ALREADY_FINALIZED: () =>
    new AppError('INVOICE_ALREADY_FINALIZED', 'Cannot edit finalized invoice', 409),
  INVOICE_NOT_VOIDABLE: (msg = 'Only a finalized invoice with no payments, credit notes or surcharges can be voided') =>
    new AppError('INVOICE_NOT_VOIDABLE', msg, 409),
  CHAMBER_CAPACITY_EXCEEDED: () =>
    new AppError('CHAMBER_CAPACITY_EXCEEDED', 'Chamber at max capacity', 422),
  TRANSFER_SAME_PARTY: () =>
    new AppError('TRANSFER_SAME_PARTY', 'New owner must differ from current', 422),
  JOURNAL_UNBALANCED: () =>
    new AppError('JOURNAL_UNBALANCED', 'Debit total ≠ credit total on journal entry', 422),
  PERIOD_LOCKED: () =>
    new AppError('PERIOD_LOCKED', 'Accounting period is closed; cannot post entries', 409),
  ACCOUNT_NOT_FOUND: () =>
    new AppError('ACCOUNT_NOT_FOUND', 'Account code does not exist in CoA', 404),
  NOT_A_CASH_ACCOUNT: (account: string, field?: string) =>
    new AppError('NOT_A_CASH_ACCOUNT', `${account} is not an active cash, bank or wallet account`, 422, field),
  ACCOUNT_IN_USE: (detail: string) =>
    new AppError('ACCOUNT_IN_USE', `Account cannot be deleted: ${detail}`, 409),
  SYSTEM_ACCOUNT_PROTECTED: () =>
    new AppError('SYSTEM_ACCOUNT_PROTECTED', 'System accounts cannot be deleted, recoded or renamed', 409),
  ACCOUNT_HAS_BALANCE: () =>
    new AppError(
      'ACCOUNT_HAS_BALANCE',
      'Account has a non-zero ledger balance; post an adjustment to zero it before deactivating',
      409,
    ),
  CREDIT_NOTE_EXCEEDS_INVOICE: () =>
    new AppError('CREDIT_NOTE_EXCEEDS_INVOICE', 'Credit note total exceeds original invoice', 422),
  INVALID_PARENT_ACCOUNT: (msg: string) =>
    new AppError('INVALID_PARENT_ACCOUNT', msg, 422),
  JOURNAL_ENTRY_NOT_DRAFT: () =>
    new AppError('JOURNAL_ENTRY_NOT_DRAFT', 'Only AUTO_DRAFT journal entries can be posted', 409),
  JOURNAL_ENTRY_NOT_POSTED: () =>
    new AppError('JOURNAL_ENTRY_NOT_POSTED', 'Only POSTED journal entries can be reversed', 409),
  JOURNAL_ENTRY_ALREADY_REVERSED: () =>
    new AppError('JOURNAL_ENTRY_ALREADY_REVERSED', 'Journal entry has already been reversed', 409),
  JOURNAL_ENTRY_NOT_REVERSIBLE: () =>
    new AppError(
      'JOURNAL_ENTRY_NOT_REVERSIBLE',
      'Only manual and opening-balance journal entries can be reversed here; system entries are corrected through their source document (credit note, dishonour, write-off)',
      409,
    ),
  OPENING_BALANCES_ALREADY_ENTERED: () =>
    new AppError(
      'OPENING_BALANCES_ALREADY_ENTERED',
      'Opening balances have already been entered; reverse the existing opening entry to redo them',
      409,
    ),
  // Names the entry that blocks it, the way ACCOUNT_IN_USE names what holds an
  // account: the opening entry is immutable once posted, so an operator who
  // picks the wrong date can only undo it by reversing, and needs to know which
  // posting to look at before they choose again.
  OPENING_BALANCES_AFTER_ACTIVITY: (detail: string) =>
    new AppError(
      'OPENING_BALANCES_AFTER_ACTIVITY',
      `Opening balances must be dated on or before the first posting: ${detail}`,
      409,
    ),
  VALIDATION_ERROR: (msg: string, field?: string) =>
    new AppError('VALIDATION_ERROR', msg, 400, field),
  INTERNAL_ERROR: (msg = 'Unexpected server error') =>
    new AppError('INTERNAL_ERROR', msg, 500),
  ACCOUNT_LOCKED: () =>
    new AppError('ACCOUNT_LOCKED', 'Account is temporarily locked due to failed login attempts', 423),
  OUTBOUND_NOT_FOUND: () =>
    new AppError('OUTBOUND_NOT_FOUND', 'Outbound event does not exist', 404),
  OUTBOUND_ALREADY_FINALIZED: (message = 'Outbound event is already dispatched') =>
    new AppError('OUTBOUND_ALREADY_FINALIZED', message, 409),
  // Weight is optional (docs/27): only a charge priced per ton needs one, and the message names it.
  OUTBOUND_WEIGHT_REQUIRED: (message = 'Record the weight first') =>
    new AppError('OUTBOUND_WEIGHT_REQUIRED', message, 422),
  // A legacy status nothing sets any more; such a withdrawal is held until someone acts on it.
  OUTBOUND_DISPUTED: () =>
    new AppError('OUTBOUND_DISPUTED', 'This withdrawal is marked disputed: cancel it, or ask a manager to settle it first', 409),
  OUTBOUND_OWNER_MISMATCH: () =>
    new AppError(
      'OUTBOUND_OWNER_MISMATCH',
      'Receiving party is not the lot owner — record an ownership transfer first, or mark this as a third-party release',
      422,
    ),
  OUTBOUND_THIRD_PARTY_REQUIRES_MANAGER: () =>
    new AppError(
      'OUTBOUND_THIRD_PARTY_REQUIRES_MANAGER',
      'A third-party release (receiver is not the current owner) requires MANAGER authorization',
      403,
    ),
  LOT_NOT_ACTIVE: () =>
    new AppError('LOT_NOT_ACTIVE', 'Lot must be ACTIVE to create a withdrawal', 409),
  // Bags already booked on open (not yet dispatched) withdrawals of the lot.
  LOT_BALANCE_RESERVED: (available: number, dispatchNotes: string[], field = 'quantity_withdrawn_bags') =>
    new AppError(
      'LOT_BALANCE_RESERVED',
      `Only ${available} bag(s) of this lot are free — the rest are booked on open withdrawal(s) ${dispatchNotes.join(', ')}. Dispatch or cancel those first.`,
      409,
      field,
    ),
  DATE_IN_FUTURE: (field: string) =>
    new AppError('DATE_IN_FUTURE', 'This date is after today; only a MANAGER or higher may enter a future date', 422, field),
  OUTBOUND_CANCELLED: () =>
    new AppError('OUTBOUND_CANCELLED', 'This withdrawal was cancelled', 409),
  // `dispatchNote` names the line on a truck of several; a one-withdrawal checkout leaves it out.
  DISPATCH_TOTAL_CHANGED: (expected: number, actual: number, dispatchNote?: string) =>
    new AppError(
      'DISPATCH_TOTAL_CHANGED',
      `${dispatchNote ? `${dispatchNote}: the bill` : 'The bill'} is now Rs ${actual.toFixed(2)}, not the Rs ${expected.toFixed(2)} shown — review it again before collecting`,
      409,
      'expected_total_pkr',
    ),
  ADVANCE_CHANGED: () =>
    new AppError(
      'ADVANCE_CHANGED',
      'The advance held for this client is no longer enough for the amount shown. Review the bill again.',
      409,
      'advance_pkr',
    ),
  RENT_BILLS_CHANGED: (expected: number, actual: number) =>
    new AppError(
      'RENT_BILLS_CHANGED',
      `These bills now come to Rs ${actual.toFixed(2)}, not the Rs ${expected.toFixed(2)} shown. Review them again.`,
      409,
      'expected_total_pkr',
    ),
  // Whole-truck checkout (C2).
  TRUCK_NOT_READY: (dispatchNotes: string[]) =>
    new AppError(
      'TRUCK_NOT_READY',
      `Something on this truck is marked disputed: ${dispatchNotes.join(', ')} — cancel it first`,
      409,
    ),
  TRUCK_LOAD_CHANGED: (missing: string[], extra: string[]) =>
    new AppError(
      'TRUCK_LOAD_CHANGED',
      `The truck's load changed since it was reviewed${missing.length ? ` — not in the review: ${missing.join(', ')}` : ''}${
        extra.length ? ` — no longer on this truck: ${extra.join(', ')}` : ''
      } — review it again`,
      409,
    ),
  TRUCK_TOO_MANY_LINES: (max: number) =>
    new AppError('TRUCK_TOO_MANY_LINES', `One truck checkout takes at most ${max} lines`, 422, 'lines'),
  TRUCK_PAYMENTS_MISMATCH: (detail: string) =>
    new AppError('TRUCK_PAYMENTS_MISMATCH', `One payment row is needed for each party and book on the truck: ${detail}`, 422, 'payments'),
  // Solo dispatch (C1b): the checkout is a manager's job unless the owner has let the munshi finish a clean truck alone.
  // The reason travels as a code too (docs/28 D6): the munshi's sheet offers the matching call to a manager.
  DISPATCH_NEEDS_MANAGER: (code: ManagerReasonCode, reason: string = MANAGER_REASON_TEXT[code]) =>
    new AppError('DISPATCH_NEEDS_MANAGER', `A manager must finish this truck: ${reason}`, 403, undefined, { reason_code: code }),
  // A manager tried to allow something on a withdrawal that fails a solo rule (docs/28 O8): the rule is the code, never a figure.
  ALLOW_DOES_NOT_HELP: (code: ManagerReasonCode) =>
    new AppError(
      'ALLOW_DOES_NOT_HELP',
      `Allowing this does not help: ${MANAGER_REASON_TEXT[code]}. A manager checks it out`,
      409,
      undefined,
      { reason_code: code },
    ),
  // A manager tried to allow more than the munshi asked for (docs/28 O8). `ask_code` is the munshi's own call, null if there was none.
  ALLOW_NOT_ASKED: (ask: ManagerAskCode | null) =>
    new AppError(
      'ALLOW_NOT_ASKED',
      ask === null
        ? 'The munshi has not called a manager on this withdrawal: there is nothing to allow'
        : `The munshi asked for ${MANAGER_ASK_TEXT[ask]}: allow that, not more`,
      409,
      undefined,
      { ask_code: ask },
    ),
  // A call to a manager, or an allowance, on withdrawals none of which is still booked or weighed in this facility.
  OUTBOUND_NOT_WAITING: () =>
    new AppError('OUTBOUND_NOT_WAITING', 'Nothing here is waiting for a manager: it was dispatched or cancelled', 409),
  OUTBOUND_ALREADY_LEFT: () =>
    new AppError(
      'OUTBOUND_ALREADY_LEFT',
      'This withdrawal already left the store on a truck — it cannot be cancelled, only dispatched',
      409,
    ),
  OUTBOUND_QUANTITY_STALE: (balance: number, quantity: number) =>
    new AppError(
      'OUTBOUND_QUANTITY_STALE',
      `This FULL withdrawal is for ${quantity} bag(s) but the lot now holds ${balance}. Cancel it and book a new one.`,
      409,
    ),
  // Cash handovers (Phase C1c)
  CASH_TRACKING_OFF: () =>
    new AppError('CASH_TRACKING_OFF', 'Cash tracking is not switched on — the owner turns it on in Settings', 409),
  HANDOVER_NOTHING_PENDING: () =>
    new AppError('HANDOVER_NOTHING_PENDING', 'This collector has no cash waiting to be handed over', 409),
  HANDOVER_EXPECTED_CHANGED: (expected: number, actual: number) =>
    new AppError(
      'HANDOVER_EXPECTED_CHANGED',
      `The cash waiting from this collector is now Rs ${actual.toFixed(2)}, not the Rs ${expected.toFixed(2)} shown — count it again`,
      409,
      'expected_cash_pkr',
    ),
  HANDOVER_SELF_CONFIRM: () =>
    new AppError('HANDOVER_SELF_CONFIRM', 'You cannot count your own cash — another manager must', 403),
  HANDOVER_SELF_VOID: () =>
    new AppError('HANDOVER_SELF_VOID', 'You cannot void the count of your own cash — another manager must', 403),
  HANDOVER_NOT_FOUND: () => new AppError('HANDOVER_NOT_FOUND', 'Cash handover does not exist', 404),
  HANDOVER_ALREADY_VOIDED: () =>
    new AppError('HANDOVER_ALREADY_VOIDED', 'This handover has already been voided', 409),
  INVOICE_NOT_FOUND: () => new AppError('INVOICE_NOT_FOUND', 'Invoice does not exist', 404),
  INVOICE_LINE_NOT_FOUND: () =>
    new AppError('INVOICE_LINE_NOT_FOUND', 'Invoice line does not exist', 404),
  INVOICE_LINE_IMMUTABLE: () =>
    new AppError(
      'INVOICE_LINE_IMMUTABLE',
      'STORAGE and ADVANCE_APPLIED lines cannot be edited',
      422,
    ),
  PAYMENT_NOT_FOUND: () => new AppError('PAYMENT_NOT_FOUND', 'Payment does not exist', 404),
  PAYMENT_OVER_ALLOCATED: () =>
    new AppError('PAYMENT_OVER_ALLOCATED', 'Total allocations exceed payment amount', 422),
  PAYMENT_EXCEEDS_INVOICE_BALANCE: () =>
    new AppError('PAYMENT_EXCEEDS_INVOICE_BALANCE', 'Allocation exceeds invoice balance due', 422),
  PAYMENT_PARTY_MISMATCH: () =>
    new AppError('PAYMENT_PARTY_MISMATCH', 'Invoice billing party does not match payment party', 422),
  PAYMENT_ALREADY_DISHONOURED: () =>
    new AppError('PAYMENT_ALREADY_DISHONOURED', 'Payment has already been dishonoured', 409),
  PAYMENT_NOT_CHEQUE: () =>
    new AppError('PAYMENT_NOT_CHEQUE', 'Only cheque payments carry a clearance/dishonour lifecycle', 409),
  PAYMENT_NOT_PENDING_CLEARANCE: () =>
    new AppError('PAYMENT_NOT_PENDING_CLEARANCE', 'Payment is not awaiting clearance', 409),
  CREDIT_NOTE_NOT_FOUND: () =>
    new AppError('CREDIT_NOTE_NOT_FOUND', 'Credit note does not exist', 404),
  INVOICE_NOT_FINALIZED: () =>
    new AppError(
      'INVOICE_NOT_FINALIZED',
      'Operation requires a FINALIZED invoice',
      409,
    ),
  ACCOUNT_INACTIVE: () =>
    new AppError('ACCOUNT_INACTIVE', 'Account is inactive and cannot accept postings', 409),
  HEADER_ACCOUNT_NOT_POSTABLE: () =>
    new AppError(
      'HEADER_ACCOUNT_NOT_POSTABLE',
      'Cannot post journal entry lines to a HEADER account',
      422,
    ),
  PERIOD_ALREADY_LOCKED: () =>
    new AppError('PERIOD_ALREADY_LOCKED', 'Period is already locked', 409),
  PERIOD_NOT_LOCKED: () =>
    new AppError('PERIOD_NOT_LOCKED', 'Period is not currently locked', 409),
  // Phase 8B
  FIXED_ASSET_NOT_FOUND: () =>
    new AppError('FIXED_ASSET_NOT_FOUND', 'Fixed asset does not exist', 404),
  FIXED_ASSET_INVALID_STATUS: (msg: string) =>
    new AppError('FIXED_ASSET_INVALID_STATUS', msg, 409),
  DEPRECIATION_NOTHING_TO_RUN: () =>
    new AppError('DEPRECIATION_NOTHING_TO_RUN', 'No assets eligible for depreciation in this period', 422),
  EMPLOYEE_NOT_FOUND: () => new AppError('EMPLOYEE_NOT_FOUND', 'Employee does not exist', 404),
  PAYROLL_RUN_NOT_FOUND: () => new AppError('PAYROLL_RUN_NOT_FOUND', 'Payroll run does not exist', 404),
  PAYROLL_RUN_INVALID_STATUS: (msg: string) =>
    new AppError('PAYROLL_RUN_INVALID_STATUS', msg, 409),
  PAYROLL_LINE_NOT_FOUND: () =>
    new AppError('PAYROLL_LINE_NOT_FOUND', 'Payroll line item does not exist', 404),
  PAYROLL_RUN_DUPLICATE_PERIOD: () =>
    new AppError('PAYROLL_RUN_DUPLICATE_PERIOD', 'A payroll run already exists for this period and type', 409),
  PAYROLL_RUN_NOT_REVERSIBLE: (msg: string) =>
    new AppError('PAYROLL_RUN_NOT_REVERSIBLE', msg, 409),
  ASSET_NOT_REVERSIBLE: (msg: string) => new AppError('ASSET_NOT_REVERSIBLE', msg, 409),
  EXPENSE_VOUCHER_NOT_FOUND: () =>
    new AppError('EXPENSE_VOUCHER_NOT_FOUND', 'Expense voucher does not exist', 404),
  EXPENSE_VOUCHER_INVALID_STATUS: (msg: string) =>
    new AppError('EXPENSE_VOUCHER_INVALID_STATUS', msg, 409),
  EXPENSE_VOUCHER_SELF_APPROVAL: () =>
    new AppError(
      'EXPENSE_VOUCHER_SELF_APPROVAL',
      'The voucher creator cannot approve their own voucher',
      422,
    ),
  // No amount in the words: the munshi who meets this may not see what a client owes.
  PESHGI_NEEDS_MANAGER: () =>
    new AppError('PESHGI_NEEDS_MANAGER', 'These goods secure an unpaid peshgi. A manager must book this withdrawal.', 403),
  PESHGI_NOT_FOUND: () => new AppError('PESHGI_NOT_FOUND', 'Peshgi loan does not exist', 404),
  PESHGI_OVER_REPAYMENT: () =>
    new AppError('PESHGI_OVER_REPAYMENT', 'Repayment amount exceeds outstanding loan balance', 422),
  PESHGI_INACTIVE: () =>
    new AppError('PESHGI_INACTIVE', 'Loan is fully recovered or written off; cannot record repayment', 409),
  PESHGI_ALREADY_CLOSED: () =>
    new AppError('PESHGI_ALREADY_CLOSED', 'Loan is not ACTIVE; cannot write off', 409),
  PESHGI_REPAYMENT_REQUIRES_SETTLEMENT: () =>
    new AppError(
      'PESHGI_REPAYMENT_REQUIRES_SETTLEMENT',
      'Produce-deduction recoveries must be recorded through a payment with a LOAN allocation, not as a standalone repayment',
      422,
    ),
  // Phase 21 — Employee Advances
  EMPLOYEE_ADVANCE_NOT_FOUND: () =>
    new AppError('EMPLOYEE_ADVANCE_NOT_FOUND', 'Employee advance does not exist', 404),
  EMPLOYEE_ADVANCE_ALREADY_ACTIVE: () =>
    new AppError(
      'EMPLOYEE_ADVANCE_ALREADY_ACTIVE',
      'This employee already has an outstanding advance; it must be recovered, written off or voided first',
      409,
    ),
  EMPLOYEE_ADVANCE_EXCEEDS_CAP: (msg: string) =>
    new AppError('EMPLOYEE_ADVANCE_EXCEEDS_CAP', msg, 409),
  EMPLOYEE_ADVANCE_ALREADY_CLOSED: (action: string) =>
    new AppError('EMPLOYEE_ADVANCE_ALREADY_CLOSED', `Advance is not ACTIVE; cannot ${action}`, 409),
  EMPLOYEE_ADVANCE_HAS_RECOVERIES: () =>
    new AppError(
      'EMPLOYEE_ADVANCE_HAS_RECOVERIES',
      'Part of this advance has been recovered; reverse those payroll runs or void those repayments before voiding it',
      409,
    ),
  EMPLOYEE_ADVANCE_RECOVERY_NOT_FOUND: () =>
    new AppError('EMPLOYEE_ADVANCE_RECOVERY_NOT_FOUND', 'This advance has no such recovery', 404),
  EMPLOYEE_ADVANCE_RECOVERY_NOT_VOIDABLE: (msg: string) =>
    new AppError('EMPLOYEE_ADVANCE_RECOVERY_NOT_VOIDABLE', msg, 409),
  EMPLOYEE_ADVANCE_OVER_RECOVERY: () =>
    new AppError(
      'EMPLOYEE_ADVANCE_OVER_RECOVERY',
      'Recovery amount exceeds the advance\'s outstanding balance',
      422,
    ),
  // Phase 9 — Gate Pass
  GATE_PASS_NOT_FOUND: () =>
    new AppError('GATE_PASS_NOT_FOUND', 'Gate pass does not exist', 404),
  GATE_PASS_INVALID_STATE: (msg: string) =>
    new AppError('GATE_PASS_INVALID_STATE', msg, 409),
  GATE_PASS_LOT_MISMATCH: () =>
    new AppError('GATE_PASS_LOT_MISMATCH', 'Lot does not belong to this facility', 422),
  GATE_OUTWARD_BLOCKED: (msg = 'Payment Pending — invoice not yet settled') =>
    new AppError('GATE_OUTWARD_BLOCKED', msg, 422),
  GATE_OUTWARD_NO_OUTBOUND: () =>
    new AppError(
      'GATE_OUTWARD_NO_OUTBOUND',
      'Cannot clear outward pass — no matching outbound dispatch found',
      422,
    ),
  GATE_CREDIT_AUTH_REQUIRES_MANAGER: () =>
    new AppError(
      'GATE_CREDIT_AUTH_REQUIRES_MANAGER',
      'Credit authorization can only be granted by MANAGER or higher',
      403,
    ),
  GATE_OUTWARD_NOT_DISPATCHED: (dns: string[]) =>
    new AppError(
      'GATE_OUTWARD_NOT_DISPATCHED',
      dns.length === 1
        ? `Withdrawal ${dns[0]} has not been dispatched — it cannot leave yet`
        : `Withdrawals ${dns.join(', ')} have not been dispatched — they cannot leave yet`,
      422,
    ),
  GATE_OUTWARD_ALREADY_USED: (dns: string[]) =>
    new AppError(
      'GATE_OUTWARD_ALREADY_USED',
      dns.length === 1 ? `Withdrawal ${dns[0]} already left on another truck` : `Withdrawals ${dns.join(', ')} already left on another truck`,
      409,
    ),
  // A manager named one withdrawal of a truck that carries several: only the whole truck, by its plate, is
  // counted and checked for payment, so the named line cannot go alone (docs/28 O12).
  GATE_NAMED_LINE_ON_FULL_TRUCK: (lots: number) =>
    new AppError(
      'GATE_NAMED_LINE_ON_FULL_TRUCK',
      `This truck carries ${lots} lots: clear the dispatch-note box and release it by its plate`,
      409,
    ),
  GATE_OUTWARD_PLATE_MISMATCH: (dn: string) =>
    new AppError(
      'GATE_OUTWARD_PLATE_MISMATCH',
      `This truck's number does not match the vehicle booked on withdrawal ${dn} — a MANAGER must give a reason to release it`,
      422,
    ),
  GATE_OUTWARD_INVOICE_NOT_FINAL: (dn: string) =>
    new AppError(
      'GATE_OUTWARD_INVOICE_NOT_FINAL',
      `The bill for withdrawal ${dn} is still a draft — finalize it before the truck leaves`,
      422,
    ),
  GATE_OUTWARD_COUNT_REQUIRED: () =>
    new AppError(
      'GATE_OUTWARD_COUNT_REQUIRED',
      'Count the bags on the truck and enter the number before releasing it',
      422,
      'declared_quantity',
    ),
  // Deliberately does not say what the count should have been: the guard's count is blind. It says
  // how many tries are left (docs/28 D4), which is a number of tries, not of bags.
  GATE_OUTWARD_COUNT_MISMATCH: (triesLeft?: number) =>
    new AppError(
      'GATE_OUTWARD_COUNT_MISMATCH',
      // The fact only: what to do next depends on who is asking, and the gate page says it.
      'The bag count does not match the dispatch',
      422,
      'declared_quantity',
      triesLeft == null ? undefined : { tries_left: triesLeft },
    ),
  GATE_OUTWARD_UNMATCHED_LOAD: (triesLeft?: number) =>
    new AppError(
      'GATE_OUTWARD_UNMATCHED_LOAD',
      'No dispatched withdrawal matches this loaded truck — check the vehicle number with the munshi, or call a manager',
      422,
      undefined,
      triesLeft == null ? undefined : { tries_left: triesLeft },
    ),
  // The guard has used up the tries: only a manager releases this truck, whatever number is typed now.
  GATE_OUTWARD_COUNT_LOCKED: () =>
    new AppError(
      'GATE_OUTWARD_COUNT_LOCKED',
      `The bag count did not match ${GATE_COUNT_TRIES} times — a manager must release this truck`,
      403,
    ),
  // Documents whose bag counts sit inside text or a PDF cannot be redacted field by field, so the guard does not get them.
  BLIND_ROLE_FORBIDDEN: () =>
    new AppError('BLIND_ROLE_FORBIDDEN', 'This document shows stock quantities, which the gate role does not see', 403),
  GATE_OVERRIDE_REQUIRES_MANAGER: () =>
    new AppError('GATE_OVERRIDE_REQUIRES_MANAGER', 'Only a MANAGER or higher can override a gate check', 403),
  GATE_SELF_RELEASE: () =>
    new AppError(
      'GATE_SELF_RELEASE',
      'You booked or dispatched a withdrawal on this truck — someone else must release it',
      403,
    ),
  // Phase 11 — User management
  USER_NOT_FOUND: () => new AppError('USER_NOT_FOUND', 'User does not exist', 404),
  USER_EMAIL_TAKEN: () =>
    new AppError('USER_EMAIL_TAKEN', 'A user with this email already exists', 409, 'email'),
  USER_WRONG_PASSWORD: () =>
    new AppError('USER_WRONG_PASSWORD', 'Current password is incorrect', 422, 'current_password'),
  // Phase 12 — Configurability
  INVOICE_DISCOUNT_EXCEEDS_SUBTOTAL: () =>
    new AppError(
      'INVOICE_DISCOUNT_EXCEEDS_SUBTOTAL',
      'Discount cannot exceed the invoice subtotal',
      422,
    ),
  BACKDATING_LIMIT_EXCEEDED: (maxDays: number) =>
    new AppError(
      'BACKDATING_LIMIT_EXCEEDED',
      `Date is more than ${maxDays} day(s) in the past — requires MANAGER or higher`,
      422,
    ),
  // C3 D2 — the owner's "Book only trucks inside the gate" switch is on and the plate is no truck at the gate.
  OUTBOUND_TRUCK_NOT_INSIDE: () =>
    new AppError(
      'OUTBOUND_TRUCK_NOT_INSIDE',
      "No truck with this plate is inside the gate. Pick a truck that's inside, or ask a manager.",
      422,
      'vehicle_number',
    ),
  // Phase 19 — late-payment surcharge
  SURCHARGE_RULE_DISABLED: () =>
    new AppError('SURCHARGE_RULE_DISABLED', 'Late payment surcharge rule is disabled in facility settings', 422),
  SURCHARGE_ALREADY_APPLIED: () =>
    new AppError('SURCHARGE_ALREADY_APPLIED', 'Surcharge already applied for all elapsed periods on this invoice', 409),
  SURCHARGE_NOT_ELIGIBLE: () =>
    new AppError(
      'SURCHARGE_NOT_ELIGIBLE',
      'Invoice is not eligible for a surcharge (not overdue beyond grace, or nothing outstanding)',
      422,
    ),
} as const;
