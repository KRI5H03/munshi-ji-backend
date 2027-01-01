import { sql } from "drizzle-orm";
import {
  uuid,
  pgTable,
  text,
  bigint,
  char,
  integer,
  date,
  timestamp,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";
import { businesses } from "./businesses.js";
import { contacts } from "./contacts.js";
import { invoices } from "./invoices.js";
import { firmBanks } from "./firm_banks.js";
import { users } from "./users.js";
import { invoiceStatus, paymentDirection, paymentMode } from "./enum.js";

// One row per payment. Which bills a receipt clears is NOT stored:
// it is worked out live, oldest bill first (src/core/payments.ts).
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id),
    direction: paymentDirection("direction").notNull(),
    // Receipts only: R-<serial>/<fy> (R-1/2026-27), gap-free per firm per financial year.
    fy: char("fy", { length: 7 }).notNull(),
    serial: integer("serial"),
    receiptNo: text("receipt_no"),
    // Paid only: the purchase bill this pays in full. Empty = it pays part of the opening balance.
    invoiceId: uuid("invoice_id").references(() => invoices.id),
    date: date("date", { mode: "string" }).notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(), // paise
    kasar: bigint("kasar", { mode: "number" }).notNull().default(0), // paise written off
    mode: paymentMode("mode").notNull(),
    // UPI, bank and cheque: which of the firm's banks. Older payments have none.
    bankId: uuid("bank_id").references(() => firmBanks.id),
    note: text("note"),
    status: invoiceStatus("status").notNull().default("active"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledBy: uuid("cancelled_by").references(() => users.id),
    cancelReason: text("cancel_reason"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("payments_amount_positive", sql`amount > 0`),
    check("payments_kasar_not_negative", sql`kasar >= 0`),
    check(
      "payments_direction_shape",
      sql`(direction = 'received' and serial is not null and serial >= 1 and receipt_no is not null and invoice_id is null)
       or (direction = 'paid' and serial is null and receipt_no is null and kasar = 0)`,
    ),
    check("payments_cash_has_no_bank", sql`mode <> 'cash' or bank_id is null`),
    check(
      "payments_cancel_shape",
      sql`(status = 'active' and cancelled_at is null and cancelled_by is null and cancel_reason is null)
       or (status = 'cancelled' and cancelled_at is not null and cancelled_by is not null and length(trim(cancel_reason)) > 0)`,
    ),
    uniqueIndex("payments_receipt_serial_uq")
      .on(table.businessId, table.fy, table.serial)
      .where(sql`direction = 'received'`),
    // A purchase can have only one active payment.
    uniqueIndex("payments_one_active_per_purchase_uq")
      .on(table.invoiceId)
      .where(sql`direction = 'paid' and status = 'active'`),
    index("payments_contact_idx").on(table.businessId, table.contactId, table.date),
  ],
);

// Gap-free receipt numbers: one row per firm per financial year.
export const receiptCounters = pgTable(
  "receipt_counters",
  {
    businessId: uuid("business_id")
      .notNull()
      .references(() => businesses.id),
    fy: char("fy", { length: 7 }).notNull(),
    lastSerial: integer("last_serial").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex("receipt_counters_uq").on(table.businessId, table.fy)],
);
