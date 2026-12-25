CREATE TYPE "public"."account_side" AS ENUM('customer', 'supplier');--> statement-breakpoint
CREATE TABLE "firm_banks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"name" text NOT NULL,
	"branch" text,
	"account_no" text,
	"ifsc" char(11),
	"print_on_bills" boolean DEFAULT false NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "opening_balances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"side" "account_side" NOT NULL,
	"amount" bigint NOT NULL,
	"as_on" date NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opening_balances_amount_positive" CHECK ("opening_balances"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_direction_shape";--> statement-breakpoint
ALTER TABLE "invoice_lines" ALTER COLUMN "design_no" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ALTER COLUMN "design_no" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "track_stock" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "bank_id" uuid;--> statement-breakpoint
ALTER TABLE "firm_banks" ADD CONSTRAINT "firm_banks_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_balances" ADD CONSTRAINT "opening_balances_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_balances" ADD CONSTRAINT "opening_balances_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_balances" ADD CONSTRAINT "opening_balances_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "firm_banks_business_idx" ON "firm_banks" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "firm_banks_one_printed_uq" ON "firm_banks" USING btree ("business_id") WHERE "firm_banks"."print_on_bills" and "firm_banks"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "opening_balances_party_side_uq" ON "opening_balances" USING btree ("business_id","contact_id","side");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_bank_id_firm_banks_id_fk" FOREIGN KEY ("bank_id") REFERENCES "public"."firm_banks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_cash_has_no_bank" CHECK (mode <> 'cash' or bank_id is null);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_direction_shape" CHECK ((direction = 'received' and serial is not null and serial >= 1 and receipt_no is not null and invoice_id is null)
       or (direction = 'paid' and serial is null and receipt_no is null and kasar = 0));--> statement-breakpoint
-- The one bank each firm has today becomes the first in its list, and keeps printing on bills.
INSERT INTO "firm_banks" ("business_id", "name", "branch", "account_no", "ifsc", "print_on_bills")
SELECT "id", coalesce(nullif(trim("bank_name"), ''), 'Bank'), nullif(trim("bank_branch"), ''), nullif(trim("bank_account_no"), ''), nullif(trim("ifsc"), ''), true
FROM "businesses"
WHERE nullif(trim("bank_name"), '') IS NOT NULL OR nullif(trim("bank_account_no"), '') IS NOT NULL;
