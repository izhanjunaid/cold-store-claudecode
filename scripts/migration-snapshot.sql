-- What a client update must not change (docs/32 Stage 10, "migration proof").
-- Run before and after an update against the same database and compare the output:
--   psql -At -f scripts/migration-snapshot.sql <url> > before.txt   (then after.txt; diff them)
-- Each line is a named fingerprint of one set of figures; equal lines mean equal figures.

\pset footer off

-- Stock: every lot's count, balance, status, owner, billing party, plan, room and goods.
-- concat_ws keeps a row whose optional column is empty (|| would drop the whole row).
SELECT 'lots', COUNT(*), md5(string_agg(concat_ws(':', id, quantity_bags, current_balance_bags, status, owner_party_id,
         COALESCE(billing_party_id::text, '-'), rate_plan_id, chamber_id, commodity_id), ',' ORDER BY id))
FROM lots;

-- What each client owes on the receivable accounts, per book.
SELECT 'receivables', COUNT(*), md5(string_agg(party_id || ':' || book_type || ':' || owed, ',' ORDER BY party_id, book_type))
FROM (
  SELECT l.party_id, je.book_type, SUM(l.debit_amount - l.credit_amount) AS owed
  FROM journal_entry_lines l JOIN journal_entries je ON je.id = l.journal_entry_id
  WHERE je.posting_status = 'POSTED' AND l.account_code IN ('1110', '1120', '1130', '1150') AND l.party_id IS NOT NULL
  GROUP BY l.party_id, je.book_type
) x;

-- Peshgi owed per client, per book.
SELECT 'peshgi', COUNT(*), COALESCE(md5(string_agg(party_id || ':' || book_type || ':' || owed, ',' ORDER BY party_id, book_type)), 'none')
FROM (
  SELECT l.party_id, je.book_type, SUM(l.debit_amount - l.credit_amount) AS owed
  FROM journal_entry_lines l JOIN journal_entries je ON je.id = l.journal_entry_id
  WHERE je.posting_status = 'POSTED' AND l.account_code = '1140' AND l.party_id IS NOT NULL
  GROUP BY l.party_id, je.book_type
) x;

-- The trial balance: debits and credits per account, per book.
SELECT 'trial_balance', COUNT(*), md5(string_agg(account_code || ':' || book_type || ':' || dr || ':' || cr, ',' ORDER BY account_code, book_type))
FROM (
  SELECT l.account_code, je.book_type, SUM(l.debit_amount) AS dr, SUM(l.credit_amount) AS cr
  FROM journal_entry_lines l JOIN journal_entries je ON je.id = l.journal_entry_id
  WHERE je.posting_status = 'POSTED'
  GROUP BY l.account_code, je.book_type
) x;
SELECT 'books_balance', book_type, SUM(l.debit_amount) - SUM(l.credit_amount)
FROM journal_entry_lines l JOIN journal_entries je ON je.id = l.journal_entry_id
WHERE je.posting_status = 'POSTED' GROUP BY book_type ORDER BY book_type;

-- Documents: how many, and their totals.
SELECT 'invoices', COUNT(*), SUM(total_pkr), md5(string_agg(concat_ws(':', id, status, total_pkr, COALESCE(invoice_number, '-'), billing_party_id, COALESCE(lot_id::text, '-')), ',' ORDER BY id)) FROM invoices;
SELECT 'invoice_lines', COUNT(*), SUM(amount_pkr) FROM invoice_line_items;
SELECT 'payments', COUNT(*), SUM(amount_pkr) FROM payments;
SELECT 'allocations', COUNT(*), SUM(allocated_amount_pkr) FROM payment_allocations;
SELECT 'journal_entries', COUNT(*), md5(string_agg(concat_ws(':', id, posting_status, COALESCE(entry_number, '-'), book_type), ',' ORDER BY id)) FROM journal_entries;
SELECT 'withdrawals', COUNT(*), SUM(quantity_withdrawn_bags), md5(string_agg(id || ':' || status, ',' ORDER BY id)) FROM outbound_events;
SELECT 'ownership_history', COUNT(*) FROM ownership_history;
SELECT 'parties', COUNT(*), md5(string_agg(concat_ws(':', id, name, COALESCE(control_account_code, '-'), COALESCE(parent_arhti_id::text, '-')), ',' ORDER BY id)) FROM parties;
SELECT 'party_loans', COUNT(*), COALESCE(SUM(balance_outstanding_pkr), 0) FROM party_loans;
SELECT 'rate_plans', COUNT(*), md5(string_agg(concat_ws(':', id, rate_type, COALESCE(rate_amount_pkr::text, '-'), min_billing_days), ',' ORDER BY id)) FROM rate_plans;
