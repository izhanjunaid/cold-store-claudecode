-- 0053 — A peshgi names the lots that secure it (docs/32 section 2.7, Stage 4).
--
-- Expand-only: one new table. A store lends peshgi (a cash advance) against goods in its rooms.
-- Until now the loan had no link to any goods, so a client could take all his goods out with
-- the peshgi unpaid and nothing said so. A loan with no rows here is secured by all the
-- client's goods, which is how every existing loan is read.

CREATE TABLE IF NOT EXISTS "party_loan_lots" (
  "loan_id" UUID NOT NULL REFERENCES "party_loans"("id") ON DELETE CASCADE,
  "lot_id"  UUID NOT NULL REFERENCES "lots"("id"),
  CONSTRAINT "party_loan_lots_pkey" PRIMARY KEY ("loan_id", "lot_id")
);
CREATE INDEX IF NOT EXISTS "party_loan_lots_lot_idx" ON "party_loan_lots" ("lot_id");
