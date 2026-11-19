-- 0057 — Stock brought over from a store's old records (docs/32 Stage 9).
--
-- Expand-only: one nullable column and a partial unique index. The previous image ignores both.
--
-- legacy_receipt_number: the number on the store's own paper receipt for goods already in the
-- rooms when the store starts on this system. An import keys on it, so running the same file
-- twice adds nothing. Lots entered at the desk have none.

ALTER TABLE "lots" ADD COLUMN IF NOT EXISTS "legacy_receipt_number" VARCHAR(40);
CREATE UNIQUE INDEX IF NOT EXISTS "lots_legacy_receipt_uniq"
  ON "lots" ("facility_id", "legacy_receipt_number") WHERE "legacy_receipt_number" IS NOT NULL;
