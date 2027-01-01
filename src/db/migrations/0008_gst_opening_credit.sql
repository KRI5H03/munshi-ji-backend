CREATE TABLE "gst_opening_credits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"month" date NOT NULL,
	"cgst" bigint NOT NULL,
	"sgst" bigint NOT NULL,
	"igst" bigint NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gst_opening_credits_first_of_month" CHECK (extract(day from "gst_opening_credits"."month") = 1),
	CONSTRAINT "gst_opening_credits_not_negative" CHECK ("gst_opening_credits"."cgst" >= 0 and "gst_opening_credits"."sgst" >= 0 and "gst_opening_credits"."igst" >= 0)
);
--> statement-breakpoint
ALTER TABLE "gst_opening_credits" ADD CONSTRAINT "gst_opening_credits_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gst_opening_credits" ADD CONSTRAINT "gst_opening_credits_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "gst_opening_credits_firm_uq" ON "gst_opening_credits" USING btree ("business_id");