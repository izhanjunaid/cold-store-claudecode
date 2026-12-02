-- 0054 — Tax as named, dated rules (docs/32 section 2.8, Stage 5).
--
-- Expand-only: one nullable column, and one data fix that keeps a store's present rate.
--
-- invoices.tax_label: the rule a bill was taxed under ("PRA sales tax"), kept on the bill so a
-- later change of rules cannot reword it. NULL on every bill made before, which print "GST".
--
-- The rate a tax-registered store never typed used to default to 18% in code, a rate no province
-- charges on this service. That default is removed. A store that is registered and never saved a
-- rate is charging 18% today, so the 18 is written into its settings here: its bills do not change.

ALTER TABLE "invoices" ADD COLUMN IF NOT EXISTS "tax_label" VARCHAR(100);

UPDATE "facilities"
   SET "settings" = "settings" || '{"gst_default_rate": 18}'::jsonb
 WHERE ("settings" ->> 'gst_registered')::boolean IS TRUE
   AND NOT ("settings" ? 'gst_default_rate');
