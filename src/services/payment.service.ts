import { and, eq, sql } from "drizzle-orm";
import {
  auditLogs,
  contacts,
  invoices,
  ledgerEntries,
  payments,
  receiptCounters,
} from "../db/schema/index.js";
import { db } from "../db/connection.js";
import type { Tx } from "./counter.service.js";
import { AppError } from "../utils/AppError.js";
import { UUID_PATTERN } from "../utils/jwt.js";
import { formatPaise } from "../core/money.js";
import { assertNotBeforeOpening, openingOf, paidOfOpening } from "./opening.service.js";
import { bankForPayment } from "./bank.service.js";
import { getFinancialYear } from "../core/fy.js";
import { todayInIndia } from "../core/payments.js";
import type {
  CancelPaymentInput,
  MarkPaidInput,
  PayOpeningInput,
  ReceivePaymentInput,
} from "../validators/payment.validator.js";

type PaymentRow = typeof payments.$inferSelect;
type Mode = PaymentRow["mode"];

const MODE_LABEL: Record<Mode, string> = { cash: "cash", upi: "UPI", bank: "bank", cheque: "cheque" };

export function assertNotFuture(date: string, today = todayInIndia()): void {
  if (date > today) {
    throw new AppError(400, "FUTURE_DATE", "Payment date cannot be in the future.");
  }
}

function assertId(id: string, what: string): void {
  if (!UUID_PATTERN.test(id)) throw new AppError(400, "INVALID_ID", `Invalid ${what} id.`);
}

/** Next R-number for this firm and year. The counter row stays locked until commit: no gaps. */
export async function nextReceiptSerial(tx: Tx, businessId: string, fy: string): Promise<number> {
  const [row] = await tx
    .insert(receiptCounters)
    .values({ businessId, fy, lastSerial: 1 })
    .onConflictDoUpdate({
      target: [receiptCounters.businessId, receiptCounters.fy],
      set: { lastSerial: sql`${receiptCounters.lastSerial} + 1`, updatedAt: new Date() },
    })
    .returning({ lastSerial: receiptCounters.lastSerial });
  if (!row) throw new Error("nextReceiptSerial: counter returned no row.");
  return row.lastSerial;
}

/** "R-1/2026-27": like bill numbers, the year is part of the number. */
export const receiptNo = (serial: number, fy: string) => `R-${serial}/${fy}`;

export async function receivePayment(
  businessId: string,
  userId: string,
  input: ReceivePaymentInput,
): Promise<PaymentRow> {
  assertNotFuture(input.date);
  return db.transaction(async (tx) => {
    // Lock the party: receipts for one customer go one at a time.
    const [contact] = await tx
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, input.contactId), eq(contacts.businessId, businessId), sql`${contacts.deletedAt} is null`))
      .for("update");
    if (!contact) throw new AppError(404, "CONTACT_NOT_FOUND", "Contact not found.");
    if (contact.contactType === "supplier") {
      throw new AppError(400, "NOT_A_CUSTOMER", `${contact.name} is a supplier, not a customer.`);
    }
    await assertNotBeforeOpening(tx, { businessId, contactId: contact.id, side: "customer", date: input.date, what: "Payment" });
    const bankId = await bankForPayment(tx, businessId, input.mode, input.bankId);
    const fy = getFinancialYear(input.date);
    const serial = await nextReceiptSerial(tx, businessId, fy);
    const no = receiptNo(serial, fy);
    const [payment] = await tx
      .insert(payments)
      .values({
        businessId,
        contactId: contact.id,
        direction: "received",
        fy,
        serial,
        receiptNo: no,
        date: input.date,
        amount: input.amount,
        kasar: input.kasar,
        mode: input.mode,
        bankId,
        note: input.note || null,
        createdBy: userId,
      })
      .returning();
    if (!payment) throw new Error("receivePayment: insert returned no row.");
    await tx.insert(ledgerEntries).values({
      businessId,
      contactId: contact.id,
      entryType: "payment_received",
      paymentId: payment.id,
      date: input.date,
      debit: 0,
      credit: input.amount,
      mode: input.mode,
      referenceNo: no,
      narration: `Receipt ${no} (${MODE_LABEL[input.mode]})`,
      createdBy: userId,
    });
    if (input.kasar > 0) {
      await tx.insert(ledgerEntries).values({
        businessId,
        contactId: contact.id,
        entryType: "kasar",
        paymentId: payment.id,
        date: input.date,
        debit: 0,
        credit: input.kasar,
        referenceNo: no,
        narration: `Kasar on receipt ${no}`,
        createdBy: userId,
      });
    }
    await audit(tx, businessId, userId, payment.id, "create", null, {
      receiptNo: no,
      amount: input.amount,
      kasar: input.kasar,
      mode: input.mode,
    });
    return payment;
  });
}

type PurchaseForPayment = {
  id: string;
  billedToContactId: string;
  supplierInvoiceNo: string | null;
  grandTotal: number;
};

/** Pays a purchase in full. Caller holds the purchase row lock. */
export async function insertPurchasePayment(
  tx: Tx,
  businessId: string,
  userId: string,
  invoice: PurchaseForPayment,
  p: { date: string; mode: Mode; bankId?: string | undefined; note?: string | undefined },
): Promise<PaymentRow> {
  assertNotFuture(p.date);
  const bankId = await bankForPayment(tx, businessId, p.mode, p.bankId);
  const [payment] = await tx
    .insert(payments)
    .values({
      businessId,
      contactId: invoice.billedToContactId,
      direction: "paid",
      fy: getFinancialYear(p.date),
      invoiceId: invoice.id,
      date: p.date,
      amount: invoice.grandTotal,
      mode: p.mode,
      bankId,
      note: p.note || null,
      createdBy: userId,
    })
    .returning();
  if (!payment) throw new Error("insertPurchasePayment: insert returned no row.");
  await tx.insert(ledgerEntries).values({
    businessId,
    contactId: invoice.billedToContactId,
    entryType: "payment_paid",
    invoiceId: invoice.id,
    paymentId: payment.id,
    date: p.date,
    debit: invoice.grandTotal,
    credit: 0,
    mode: p.mode,
    referenceNo: invoice.supplierInvoiceNo,
    narration: `Paid for bill ${invoice.supplierInvoiceNo} (${MODE_LABEL[p.mode]})`,
    createdBy: userId,
  });
  await audit(tx, businessId, userId, payment.id, "create", null, {
    invoiceId: invoice.id,
    amount: invoice.grandTotal,
    mode: p.mode,
  });
  return payment;
}

/** Pays a supplier's opening balance, all of it or a part. Never more than is left. */
export async function payOpening(businessId: string, userId: string, input: PayOpeningInput): Promise<PaymentRow> {
  assertNotFuture(input.date);
  return db.transaction(async (tx) => {
    // Lock the party, like setOpening: two payments at once cannot both take the last rupee.
    const [contact] = await tx
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, input.contactId), eq(contacts.businessId, businessId), sql`${contacts.deletedAt} is null`))
      .for("update");
    if (!contact) throw new AppError(404, "CONTACT_NOT_FOUND", "Contact not found.");
    const open = await openingOf(tx, businessId, contact.id, "supplier");
    if (!open) throw new AppError(409, "NO_OPENING", `${contact.name} has no opening balance to pay.`);
    await assertNotBeforeOpening(tx, { businessId, contactId: contact.id, side: "supplier", date: input.date, what: "Payment" });
    const left = open.amount - (await paidOfOpening(tx, businessId, contact.id));
    if (input.amount > left) {
      throw new AppError(
        409,
        "MORE_THAN_LEFT",
        left === 0 ? "The opening balance is already fully paid." : `Only ₹${formatPaise(left)} is left of the opening balance.`,
      );
    }
    const bankId = await bankForPayment(tx, businessId, input.mode, input.bankId);
    const [payment] = await tx
      .insert(payments)
      .values({
        businessId,
        contactId: contact.id,
        direction: "paid",
        fy: getFinancialYear(input.date),
        date: input.date,
        amount: input.amount,
        mode: input.mode,
        bankId,
        note: input.note || null,
        createdBy: userId,
      })
      .returning();
    if (!payment) throw new Error("payOpening: insert returned no row.");
    await tx.insert(ledgerEntries).values({
      businessId,
      contactId: contact.id,
      entryType: "payment_paid",
      paymentId: payment.id,
      date: input.date,
      debit: input.amount,
      credit: 0,
      mode: input.mode,
      narration: `Paid towards opening balance (${MODE_LABEL[input.mode]})`,
      createdBy: userId,
    });
    await audit(tx, businessId, userId, payment.id, "create", null, { opening: true, amount: input.amount, mode: input.mode });
    return payment;
  });
}

/** The active payment of a purchase, if any. */
export async function activePurchasePayment(tx: Tx, businessId: string, invoiceId: string) {
  const [row] = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(
        eq(payments.businessId, businessId),
        eq(payments.invoiceId, invoiceId),
        eq(payments.direction, "paid"),
        eq(payments.status, "active"),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function markPurchasePaid(
  businessId: string,
  userId: string,
  invoiceId: string,
  input: MarkPaidInput,
): Promise<PaymentRow> {
  assertId(invoiceId, "invoice");
  assertNotFuture(input.date);
  return db.transaction(async (tx) => {
    // Same lock as cancel purchase, so "pay" and "cancel" never cross.
    const [invoice] = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.id, invoiceId), eq(invoices.businessId, businessId), eq(invoices.docType, "purchase")))
      .for("update");
    if (!invoice) throw new AppError(404, "INVOICE_NOT_FOUND", "Invoice not found.");
    if (invoice.status === "cancelled") {
      throw new AppError(409, "BILL_CANCELLED", `Bill ${invoice.supplierInvoiceNo} is cancelled.`);
    }
    if (invoice.grandTotal <= 0) {
      throw new AppError(409, "NOTHING_TO_PAY", `Bill ${invoice.supplierInvoiceNo} is ₹0.`);
    }
    if (input.date < invoice.date) {
      throw new AppError(
        400,
        "PAID_BEFORE_BILL",
        `Paid date cannot be before the bill date (${invoice.date}).`,
      );
    }
    if (await activePurchasePayment(tx, businessId, invoiceId)) {
      throw new AppError(409, "ALREADY_PAID", `Bill ${invoice.supplierInvoiceNo} is already paid.`);
    }
    return insertPurchasePayment(tx, businessId, userId, invoice, input);
  });
}

export async function cancelPayment(
  businessId: string,
  userId: string,
  paymentId: string,
  input: CancelPaymentInput,
): Promise<PaymentRow> {
  assertId(paymentId, "payment");
  return db.transaction(async (tx) => {
    const [payment] = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.id, paymentId), eq(payments.businessId, businessId)))
      .for("update");
    if (!payment) throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
    if (payment.status === "cancelled") {
      throw new AppError(409, "ALREADY_CANCELLED", "This payment is already cancelled.");
    }
    const received = payment.direction === "received";
    const total = payment.amount + payment.kasar;
    let what = `receipt ${payment.receiptNo}`;
    if (!received && !payment.invoiceId) {
      what = "payment towards opening balance";
    } else if (!received) {
      const [bill] = await tx
        .select({ no: invoices.supplierInvoiceNo })
        .from(invoices)
        .where(eq(invoices.id, payment.invoiceId!));
      what = `payment for bill ${bill?.no ?? ""}`;
    }
    // The opposite entry; the original stays, like a cancelled bill.
    await tx.insert(ledgerEntries).values({
      businessId,
      contactId: payment.contactId,
      entryType: "cancel",
      invoiceId: payment.invoiceId,
      paymentId: payment.id,
      date: payment.date,
      debit: received ? total : 0,
      credit: received ? 0 : total,
      referenceNo: payment.receiptNo,
      narration: `Cancelled ${what}`,
      createdBy: userId,
    });
    const [row] = await tx
      .update(payments)
      .set({ status: "cancelled", cancelledAt: new Date(), cancelledBy: userId, cancelReason: input.reason })
      .where(and(eq(payments.id, paymentId), eq(payments.businessId, businessId)))
      .returning();
    if (!row) throw new Error("cancelPayment: update returned no row.");
    await audit(tx, businessId, userId, paymentId, "cancel", { status: "active" }, { status: "cancelled", reason: input.reason });
    return row;
  });
}

async function audit(
  tx: Tx,
  businessId: string,
  userId: string,
  recordId: string,
  action: "create" | "cancel",
  oldData: Record<string, unknown> | null,
  newData: Record<string, unknown>,
): Promise<void> {
  await tx.insert(auditLogs).values({ businessId, userId, tableName: "payments", recordId, action, oldData, newData });
}
