-- 0058 — Peshgi brought over from a store's old records (docs/32 Stage 9).
--
-- Expand-only: one nullable column and a partial unique index. The previous image ignores both.
--
-- legacy_reference: the store's own reference for a peshgi still owed when it starts on this
-- system. The import keys on it, so the same file run twice adds nothing. Such a loan is a full
-- peshgi document: its issue entry debits Peshgi Loans and credits Opening Balance Equity, not
-- cash, because the cash went out under the old records.

ALTER TABLE "party_loans" ADD COLUMN IF NOT EXISTS "legacy_reference" VARCHAR(40);
CREATE UNIQUE INDEX IF NOT EXISTS "party_loans_legacy_reference_uniq"
  ON "party_loans" ("facility_id", "legacy_reference") WHERE "legacy_reference" IS NOT NULL;
