CREATE TYPE "public"."payment_direction" AS ENUM('received', 'paid');--> statement-breakpoint
ALTER TYPE "public"."ledger_entry_type" ADD VALUE 'kasar';--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"direction" "payment_direction" NOT NULL,
	"fy" char(7) NOT NULL,
	"serial" integer,
	"receipt_no" text,
	"invoice_id" uuid,
	"date" date NOT NULL,
	"amount" bigint NOT NULL,
	"kasar" bigint DEFAULT 0 NOT NULL,
	"mode" "payment_mode" NOT NULL,
	"note" text,
	"status" "invoice_status" DEFAULT 'active' NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_reason" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_amount_positive" CHECK (amount > 0),
	CONSTRAINT "payments_kasar_not_negative" CHECK (kasar >= 0),
	CONSTRAINT "payments_direction_shape" CHECK ((direction = 'received' and serial is not null and serial >= 1 and receipt_no is not null and invoice_id is null)
       or (direction = 'paid' and serial is null and receipt_no is null and invoice_id is not null and kasar = 0)),
	CONSTRAINT "payments_cancel_shape" CHECK ((status = 'active' and cancelled_at is null and cancelled_by is null and cancel_reason is null)
       or (status = 'cancelled' and cancelled_at is not null and cancelled_by is not null and length(trim(cancel_reason)) > 0))
);
--> statement-breakpoint
CREATE TABLE "receipt_counters" (
	"business_id" uuid NOT NULL,
	"fy" char(7) NOT NULL,
	"last_serial" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ledger_entries" DROP CONSTRAINT "ledger_entries_has_invoice";--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "payment_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_counters" ADD CONSTRAINT "receipt_counters_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_receipt_serial_uq" ON "payments" USING btree ("business_id","fy","serial") WHERE direction = 'received';--> statement-breakpoint
CREATE UNIQUE INDEX "payments_one_active_per_purchase_uq" ON "payments" USING btree ("invoice_id") WHERE direction = 'paid' and status = 'active';--> statement-breakpoint
CREATE INDEX "payments_contact_idx" ON "payments" USING btree ("business_id","contact_id","date");--> statement-breakpoint
CREATE UNIQUE INDEX "receipt_counters_uq" ON "receipt_counters" USING btree ("business_id","fy");--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ledger_entries_payment_idx" ON "ledger_entries" USING btree ("payment_id");--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payment_has_id" CHECK (entry_type not in ('payment_received','payment_paid') or payment_id is not null);--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_has_invoice" CHECK (entry_type in('opening','payment_received','payment_paid') or invoice_id is not null or payment_id is not null);