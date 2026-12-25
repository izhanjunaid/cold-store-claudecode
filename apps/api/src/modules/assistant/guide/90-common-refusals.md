---
id: common-refusals
title: Common refusals and how to fix them
routes: []
keywords: [error, ghalti, غلطی, refused, mana, منع, problem, masla, مسئلہ, why, kyun, کیوں, nahi ho raha, not working]
---
LOT_BALANCE_INSUFFICIENT ("Cannot withdraw N bags. Lot balance is M bags."): the lot does not have that many bags left; open bookings already hold some. Check the lot's balance and its open withdrawals.

PERIOD_LOCKED ("Accounting period is closed; cannot post entries"): the date falls in a closed month. Use a date in an open period, or ask the owner whether the period should be reopened.

BACKDATING_LIMIT_EXCEEDED: the date is further in the past than the store allows; a manager (or whoever holds the backdating permission) can enter it. DATE_IN_FUTURE: only a manager may enter a date after today.

GATE_OUTWARD_NOT_DISPATCHED ("… has not been dispatched — it cannot leave yet"): a withdrawal on this truck has not been checked out at the Dispatch Desk. The munshi must finish the checkout, or cancel the booking.

GATE_OUTWARD_COUNT_LOCKED ("The bag count did not match 3 times — a manager must release this truck"): only a manager can release it now.

OUTBOUND_WEIGHT_REQUIRED: a charge on this bill is priced per ton, so the weight must be recorded before checkout.

OUTBOUND_DISPUTED: this withdrawal is marked disputed; cancel it, or ask a manager to settle it first.

DISPATCH_TOTAL_CHANGED: the bill changed since it was shown; review the new total before collecting money.

ALLOW_NOT_ASKED: a manager can allow only what the munshi asked for with "Call a manager".

FORBIDDEN ("Insufficient permissions"): this role may not do that. A manager can do it, or the owner can change permissions in Settings → Permissions.

VALIDATION_ERROR: a field is missing or wrong; the form marks which one.
