-- Rows as v0.9.0 left them, added to the generated season before the update (docs/32 Stage 10,
-- "migration proof"). The generated season has no changes of owner and no tax-registered store,
-- so without these two of the update's three data steps would never meet real-shaped data.
--   psql -v ON_ERROR_STOP=1 -f scripts/migration-proof-rows.sql <throwaway copy of the season>
--
-- 0047 marks lots whose season rent a seller was already billed. Expected: only MP-A is marked.
--   MP-A  seasonal plan, FULL transfer, the seller's DRAFT bill standing     -> marked
--   MP-B  seasonal plan, FULL transfer, the seller's bill VOID              -> not marked
--   MP-C  seasonal plan, PARTIAL transfer (v0.9.0 billed the seller nothing) -> parent and part not marked
--   MP-D  monthly plan,  FULL transfer, the seller's DRAFT bill standing     -> not marked (no season fee)
BEGIN;

CREATE TEMP TABLE k AS SELECT
  '00000000-0000-0000-0000-000000000001'::uuid AS fac,
  '00000000-0000-0000-0000-000000000010'::uuid AS usr,
  md5('p1')::uuid AS seller, md5('p2')::uuid AS buyer,
  '00000000-0000-0000-0000-000000000300'::uuid AS room,
  '00000000-0000-0000-0000-000000000100'::uuid AS potato,
  '00000000-0000-0000-0000-000000000550'::uuid AS seasonal,
  '00000000-0000-0000-0000-000000000551'::uuid AS monthly;

-- Lots: A, B, D changed owner in full (now the buyer's); C's parent stays the seller's, its part is the buyer's.
INSERT INTO lots (id, facility_id, lot_number, chamber_id, owner_party_id, billing_party_id, commodity_id,
                  rate_plan_id, quantity_bags, current_balance_bags, accepted_weight_kg, inbound_date, entry_date,
                  status, created_by, parent_lot_id)
SELECT md5('mp'||x.n)::uuid, fac, 'LOT-MP-'||x.n, room, x.owner, x.owner, potato, x.plan, x.qty, x.qty, 0,
       DATE '2026-03-01', DATE '2026-03-01', 'ACTIVE', usr, x.parent
FROM k, (VALUES
  ('A', (SELECT buyer FROM k), (SELECT seasonal FROM k), 100, NULL::uuid),
  ('B', (SELECT buyer FROM k), (SELECT seasonal FROM k), 100, NULL::uuid),
  ('C', (SELECT seller FROM k), (SELECT seasonal FROM k), 60, NULL::uuid),
  ('D', (SELECT buyer FROM k), (SELECT monthly FROM k), 100, NULL::uuid)
) AS x(n, owner, plan, qty, parent);
INSERT INTO lots (id, facility_id, lot_number, chamber_id, owner_party_id, billing_party_id, commodity_id,
                  rate_plan_id, quantity_bags, current_balance_bags, accepted_weight_kg, inbound_date, entry_date,
                  status, created_by, parent_lot_id)
SELECT md5('mpC1')::uuid, fac, 'LOT-MP-C-T1', room, buyer, buyer, potato, seasonal, 40, 40, 0,
       DATE '2026-06-01', DATE '2026-06-01', 'ACTIVE', usr, md5('mpC')::uuid
FROM k;

INSERT INTO ownership_history (id, lot_id, event_type, from_party_id, to_party_id, quantity_bags, effective_date, operator_id)
SELECT md5('mph'||x.n||x.e)::uuid, md5('mp'||x.n)::uuid, x.e::"OwnershipEventType",
       CASE WHEN x.e = 'INITIAL' THEN NULL ELSE seller END,
       CASE WHEN x.e = 'INITIAL' THEN seller ELSE buyer END,
       x.q, CASE WHEN x.e = 'INITIAL' THEN DATE '2026-03-01' ELSE DATE '2026-06-01' END, usr
FROM k, (VALUES
  ('A', 'INITIAL', 100), ('A', 'TRANSFER_OUT', 100), ('A', 'TRANSFER_IN', 100),
  ('B', 'INITIAL', 100), ('B', 'TRANSFER_OUT', 100), ('B', 'TRANSFER_IN', 100),
  ('C', 'INITIAL', 100), ('C', 'TRANSFER_OUT', 40),
  ('D', 'INITIAL', 100), ('D', 'TRANSFER_OUT', 100), ('D', 'TRANSFER_IN', 100)
) AS x(n, e, q);
INSERT INTO ownership_history (id, lot_id, event_type, from_party_id, to_party_id, quantity_bags, effective_date, operator_id)
SELECT md5('mphC1')::uuid, md5('mpC1')::uuid, 'TRANSFER_IN', seller, buyer, 40, DATE '2026-06-01', usr FROM k;

-- The seller's bills at the full transfers: DRAFT as v0.9.0 left them, B's voided.
INSERT INTO invoices (id, facility_id, lot_id, outbound_event_id, billing_party_id, invoice_date, period_start,
                      period_end, sub_total_pkr, total_pkr, amount_paid_pkr, status, created_by)
SELECT md5('mpi'||x.n)::uuid, fac, md5('mp'||x.n)::uuid, NULL, seller, DATE '2026-06-01', DATE '2026-03-01',
       DATE '2026-06-01', x.amt, x.amt, 0, x.st::"InvoiceStatus", usr
FROM k, (VALUES ('A', 5000, 'DRAFT'), ('B', 5000, 'VOID'), ('D', 30000, 'DRAFT')) AS x(n, amt, st);
INSERT INTO invoice_line_items (id, invoice_id, line_type, description, quantity, unit_price_pkr, amount_pkr, rate_plan_id)
SELECT md5('mpil'||x.n)::uuid, md5('mpi'||x.n)::uuid, 'STORAGE', 'Storage before the change of owner', 100, x.unit, x.amt, x.plan
FROM k, (VALUES ('A', 50, 5000, (SELECT seasonal FROM k)), ('B', 50, 5000, (SELECT seasonal FROM k)), ('D', 300, 30000, (SELECT monthly FROM k))) AS x(n, unit, amt, plan);

-- 0054 writes 18% into a tax-registered store that never saved a rate, and nothing else.
--   MP-TAX-1  registered, no rate saved -> gets 18
--   MP-TAX-2  registered, 17 saved      -> keeps 17
--   (the generated store is not registered -> unchanged)
INSERT INTO facilities (id, name, city, settings, updated_at) VALUES
  ('00000000-0000-0000-0000-0000000000f1', 'MP-TAX-1', 'Karachi', '{"gst_registered": true}', now()),
  ('00000000-0000-0000-0000-0000000000f2', 'MP-TAX-2', 'Lahore', '{"gst_registered": true, "gst_default_rate": 17}', now());

COMMIT;
