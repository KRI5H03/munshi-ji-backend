-- Receipt numbers carry the year, like bills: R-1 -> R-1/2026-27.
-- Safe to run once on any database: rows already in the new form are skipped.
UPDATE "payments"
SET "receipt_no" = 'R-' || "serial" || '/' || "fy"
WHERE "direction" = 'received' AND "receipt_no" NOT LIKE '%/%';
--> statement-breakpoint
-- The ledger keeps the number in reference_no and in its text ("Receipt R-1 (cash)").
UPDATE "ledger_entries" AS l
SET "reference_no" = p."receipt_no",
    "narration" = regexp_replace(l."narration", 'R-' || p."serial" || '(?![0-9/])', p."receipt_no")
FROM "payments" AS p
WHERE l."payment_id" = p."id" AND p."direction" = 'received' AND l."reference_no" IS DISTINCT FROM p."receipt_no";
