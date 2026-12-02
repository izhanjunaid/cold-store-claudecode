-- 0056 — Count corrections, and who collected a withdrawal (docs/32 Stage 8; docs/31 Q-1, X-2, W-1).
--
-- Expand-only: one new table with its audit trigger, and two nullable columns. The previous image
-- ignores all of it.
--
-- lot_count_corrections: units taken off a lot because they were found short, rotted, were
-- miscounted at arrival, or were left unclaimed and disposed of. Until now a lot's count changed
-- only by withdrawal and change of owner, so the book count and the room count drifted apart with
-- no honest way to correct them.
--
--   borne_by         who bears the loss, as recorded. Nothing is posted to the books for it in
--                    this stage: whether stores ever compensate a client is not yet known
--                    (questionnaire question 24).
--   rent_invoice_id  the DRAFT bill for the rent the removed units owed up to the correction date,
--                    when it was billed. Without it that rent would be billed to nobody (as the
--                    partial change of owner was, docs/31 T-1).
--   rent_waived_reason  why that rent was not billed, when it was not.
--   undone_*         a correction is never deleted. Undoing it puts the units back and voids its
--                    bill while that bill is still a draft.

CREATE TABLE IF NOT EXISTS "lot_count_corrections" (
  "id"                 UUID         NOT NULL DEFAULT gen_random_uuid(),
  "facility_id"        UUID         NOT NULL REFERENCES "facilities"("id"),
  "lot_id"             UUID         NOT NULL REFERENCES "lots"("id"),
  "correction_date"    DATE         NOT NULL,
  "bags"               INTEGER      NOT NULL CHECK ("bags" > 0),
  "reason"             VARCHAR(20)  NOT NULL CHECK ("reason" IN ('SHORTAGE', 'ROT', 'RECOUNT', 'UNCLAIMED')),
  "borne_by"           VARCHAR(10)  NOT NULL CHECK ("borne_by" IN ('CLIENT', 'STORE')),
  "note"               TEXT,
  "rent_invoice_id"    UUID         REFERENCES "invoices"("id"),
  "rent_waived_reason" TEXT,
  "created_by"         UUID         NOT NULL REFERENCES "users"("id"),
  "created_at"         TIMESTAMPTZ  NOT NULL DEFAULT now(),
  "undone_at"          TIMESTAMPTZ,
  "undone_by"          UUID,
  "undo_reason"        TEXT,
  CONSTRAINT "lot_count_corrections_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "lot_count_corrections_lot_idx"
  ON "lot_count_corrections" ("lot_id", "correction_date");

CREATE OR REPLACE TRIGGER audit_lot_count_corrections
  AFTER INSERT OR UPDATE OR DELETE ON "lot_count_corrections"
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_fn();

-- Who actually took the goods away (docs/31 W-1): a name and, when the store asks for it, a CNIC.
-- The receiving party, when named, is still a party record; this is the person at the desk.
ALTER TABLE "outbound_events" ADD COLUMN IF NOT EXISTS "collected_by_name" VARCHAR(100);
ALTER TABLE "outbound_events" ADD COLUMN IF NOT EXISTS "collected_by_cnic" VARCHAR(15);
