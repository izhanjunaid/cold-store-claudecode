-- 0036 — The inward/outward document IS the gate pass.
--
-- Until now the gate pass was a separate security log that lots and outbound never
-- created or read. The lot's parchi becomes the Inward Gate Pass and the dispatch
-- note becomes the Outward Gate Pass, so the driver details the guard used to log
-- separately now live on the lot / outbound itself, and the guard's exit check is
-- recorded on the outbound.
--
-- Expand-only: every column is nullable or defaulted. The gate_passes table and its
-- routes stay for one release; nothing here drops or rewrites them.

ALTER TABLE "lots"
  ADD COLUMN "driver_name"  VARCHAR(100),
  ADD COLUMN "driver_phone" VARCHAR(20),
  ADD COLUMN "bilty_number" VARCHAR(50);

ALTER TABLE "outbound_events"
  ADD COLUMN "driver_name"           VARCHAR(100),
  ADD COLUMN "driver_phone"          VARCHAR(20),
  ADD COLUMN "bilty_number"          VARCHAR(50),
  -- A MANAGER+ lets the goods leave before the bill is settled.
  ADD COLUMN "credit_authorized_by"  UUID,
  ADD COLUMN "credit_authorized_at"  TIMESTAMPTZ,
  -- The guard's exit check: when, who, what they physically counted, and whether
  -- the count differs from the bags this pass authorises.
  ADD COLUMN "gate_exited_at"        TIMESTAMPTZ,
  ADD COLUMN "gate_exited_by"        UUID,
  ADD COLUMN "gate_count"            INTEGER,
  ADD COLUMN "gate_mismatch_flag"    BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "outbound_events"
  ADD CONSTRAINT "outbound_events_credit_authorized_by_fkey"
    FOREIGN KEY ("credit_authorized_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID,
  ADD CONSTRAINT "outbound_events_gate_exited_by_fkey"
    FOREIGN KEY ("gate_exited_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

-- All the new columns are NULL on every existing row, so validating cannot fail.
ALTER TABLE "outbound_events" VALIDATE CONSTRAINT "outbound_events_credit_authorized_by_fkey";
ALTER TABLE "outbound_events" VALIDATE CONSTRAINT "outbound_events_gate_exited_by_fkey";

-- "Today's passes" and the exit lookup.
CREATE INDEX "outbound_events_facility_id_gate_exited_at_idx" ON "outbound_events"("facility_id", "gate_exited_at");
