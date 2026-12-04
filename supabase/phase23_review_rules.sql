-- ─────────────────────────────────────────────────────────────────────────────
-- Phase 23 — "Check before posting" rules, saved per finance in the database
--
-- Settings → Interest posting → "Check before posting · per finance" used to be
-- stored only in each browser, so phones and other computers didn't see it.
-- These columns keep each finance's rules on its own Finance_Details row so
-- every device uses the same ones.
--
-- All three are optional: NULL / 0 / false means "no check" for that rule.
--   Review_Max_Outstanding   list customers whose total outstanding ≤ this (₹)
--   Review_Max_Rate_Per_Day  list customers with a loan rate above this (₹ / lakh / day)
--   Review_No_Partner        list customers with an active loan that has no partner
--
-- Paste into Supabase → SQL Editor and Run. Safe to run more than once.
-- Then open Settings in the app and save each finance's rules again.
-- ─────────────────────────────────────────────────────────────────────────────

alter table "Finance_Details"
  add column if not exists "Review_Max_Outstanding" numeric;

alter table "Finance_Details"
  add column if not exists "Review_Max_Rate_Per_Day" numeric;

alter table "Finance_Details"
  add column if not exists "Review_No_Partner" boolean;

-- Check: every finance with its rules (all NULL until saved from Settings).
select "Finance_Name", "Review_Max_Outstanding", "Review_Max_Rate_Per_Day", "Review_No_Partner"
from "Finance_Details"
order by "Finance_Name";
