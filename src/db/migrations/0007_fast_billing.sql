ALTER TABLE "invoices" ADD COLUMN "save_key" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "token_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "password_tries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "password_tried_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_save_key_uq" ON "invoices" USING btree ("business_id","save_key") WHERE "invoices"."save_key" is not null;