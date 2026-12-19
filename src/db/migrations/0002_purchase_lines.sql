CREATE TABLE "purchase_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid,
	"description" text NOT NULL,
	"hsn_code" varchar(8) NOT NULL,
	"design_no" text,
	"unit" text NOT NULL,
	"qty_milli" bigint NOT NULL,
	"rate" bigint NOT NULL,
	"gross" bigint NOT NULL,
	"discount_alloc" bigint DEFAULT 0 NOT NULL,
	"taxable" bigint NOT NULL,
	"gst_rate_bp" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_lines_line_uq" UNIQUE("invoice_id","line_no"),
	CONSTRAINT "purchase_lines_qty_pos" CHECK ("purchase_lines"."qty_milli">0),
	CONSTRAINT "purchase_lines_item_whole_qty" CHECK ("purchase_lines"."item_id" is null or "purchase_lines"."qty_milli" % 1000 = 0),
	CONSTRAINT "purchase_lines_rate_non_neg" CHECK ("purchase_lines"."rate">=0),
	CONSTRAINT "purchase_lines_gross_math" CHECK ("purchase_lines"."gross"=("purchase_lines"."qty_milli"*"purchase_lines"."rate"+500)/1000),
	CONSTRAINT "purchase_lines_taxable_math" CHECK ("purchase_lines"."taxable"="purchase_lines"."gross"-"purchase_lines"."discount_alloc"),
	CONSTRAINT "purchase_lines_disc_non_neg" CHECK ("purchase_lines"."discount_alloc">=0),
	CONSTRAINT "purchase_lines_gst_rate" CHECK ("purchase_lines"."gst_rate_bp" in (0,500,1200,1800,2800,4000))
);
--> statement-breakpoint
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_lines_invoice_idx" ON "purchase_lines" USING btree ("business_id","invoice_id");--> statement-breakpoint
CREATE INDEX "purchase_lines_item_idx" ON "purchase_lines" USING btree ("business_id","item_id");--> statement-breakpoint
-- Move existing purchase lines out of invoice_lines (qty pieces -> qty_milli).
INSERT INTO "purchase_lines" ("id","business_id","invoice_id","line_no","item_id","description","hsn_code","design_no","unit","qty_milli","rate","gross","discount_alloc","taxable","gst_rate_bp","created_at")
SELECT l."id", l."business_id", l."invoice_id", l."line_no", l."item_id", l."description", l."hsn_code", l."design_no", l."unit", l."qty"::bigint * 1000, l."rate", l."gross", l."discount_alloc", l."taxable", l."gst_rate_bp", l."created_at"
FROM "invoice_lines" l
JOIN "invoices" i ON i."id" = l."invoice_id"
WHERE i."doc_type" = 'purchase';--> statement-breakpoint
DELETE FROM "invoice_lines" l
USING "invoices" i
WHERE i."id" = l."invoice_id" AND i."doc_type" = 'purchase';
