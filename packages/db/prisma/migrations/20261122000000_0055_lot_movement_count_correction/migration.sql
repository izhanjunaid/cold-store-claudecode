-- 0055 — A movement type for a count correction (docs/32 Stage 8).
--
-- Alone in its file, as every ALTER TYPE ... ADD VALUE must be. When a correction takes units
-- off a lot, the racks that held them are trimmed and the trim is written to the lot's movement
-- timeline under this type, so it does not read as "picked for dispatch".

ALTER TYPE "LotMovementType" ADD VALUE IF NOT EXISTS 'COUNT_CORRECTION';
