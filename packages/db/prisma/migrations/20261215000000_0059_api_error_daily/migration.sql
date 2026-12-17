-- 0059 — Daily counts of refused requests, for the Help assistant's insights (docs/33).
--
-- Expand-only: a new table; the previous image ignores it.
--
-- One row per facility, business day (Asia/Karachi), route pattern and error code, counted only while
-- the store's owner has Help switched on. Codes and route patterns only, never data. Days before today
-- are sent to the developer's relay once and marked sent_at.

CREATE TABLE IF NOT EXISTS "api_error_daily" (
  "facility_id" UUID         NOT NULL,
  "day"         DATE         NOT NULL,
  "route"       VARCHAR(200) NOT NULL,
  "code"        VARCHAR(80)  NOT NULL,
  "count"       INTEGER      NOT NULL DEFAULT 0,
  "sent_at"     TIMESTAMPTZ,
  CONSTRAINT "api_error_daily_pkey" PRIMARY KEY ("facility_id", "day", "route", "code"),
  CONSTRAINT "api_error_daily_facility_id_fkey" FOREIGN KEY ("facility_id")
    REFERENCES "facilities"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
