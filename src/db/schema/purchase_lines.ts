import { sql } from "drizzle-orm";
import {
  uuid,
  pgTable,
  text,
  varchar,
  integer,
  bigint,
  timestamp,
  unique,
  index,
  check,
} from "drizzle-orm/pg-core";
import { businesses } from "./businesses.js";
import { invoices } from "./invoices.js";
import { items } from "./items.js";

// Lines of a PURCHASE bill. Sale lines stay in invoice_lines.
// Two kinds:
//   item line: item_id set, whole pieces (qty_milli multiple of 1000), stock moves.
//   free line: item_id null (raw material), qty to 3 decimals, no stock.
export const purchaseLines = pgTable(
  "purchase_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id),
    lineNo: integer("line_no").notNull(),
    itemId: uuid("item_id").references(() => items.id),
    description: text("description").notNull(),
    hsnCode: varchar("hsn_code", { length: 8 }).notNull(),
    designNo: text("design_no"), // item lines only
    unit: text("unit").notNull(),
    qtyMilli: bigint("qty_milli", { mode: "number" }).notNull(), // 45.5 = 45500
    rate: bigint("rate", { mode: "number" }).notNull(), // paise per unit
    gross: bigint("gross", { mode: "number" }).notNull(),
    discountAlloc: bigint("discount_alloc", { mode: "number" })
      .notNull()
      .default(0),
    taxable: bigint("taxable", { mode: "number" }).notNull(),
    gstRateBp: integer("gst_rate_bp").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("purchase_lines_line_uq").on(table.invoiceId, table.lineNo),

    check("purchase_lines_qty_pos", sql`${table.qtyMilli}>0`),
    check(
      "purchase_lines_item_whole_qty",
      sql`${table.itemId} is null or ${table.qtyMilli} % 1000 = 0`,
    ),
    check("purchase_lines_rate_non_neg", sql`${table.rate}>=0`),
    // gross = round half-up(qty_milli x rate / 1000)
    check(
      "purchase_lines_gross_math",
      sql`${table.gross}=(${table.qtyMilli}*${table.rate}+500)/1000`,
    ),
    check(
      "purchase_lines_taxable_math",
      sql`${table.taxable}=${table.gross}-${table.discountAlloc}`,
    ),
    check("purchase_lines_disc_non_neg", sql`${table.discountAlloc}>=0`),
    check(
      "purchase_lines_gst_rate",
      sql`${table.gstRateBp} in (0,500,1200,1800,2800,4000)`,
    ),

    index("purchase_lines_invoice_idx").on(table.businessId, table.invoiceId),
    index("purchase_lines_item_idx").on(table.businessId, table.itemId),
  ],
);
