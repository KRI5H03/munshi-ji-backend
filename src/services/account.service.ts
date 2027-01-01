// The party page: what a customer owes us / what we owe a supplier, their
// bills with paid status, and a Busy-style statement. All calculated live.
import { and, asc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { firmBanks, invoiceLines, invoices, ledgerEntries, openingBalances, payments, purchaseLines } from "../db/schema/index.js";
import { db } from "../db/connection.js";
import { getContact } from "./contact.service.js";
import { slicePage, type Page, type Paging } from "../core/paging.js";
import { cutRange, financialYearRange, type Range, type RangeTotals } from "../core/statement.js";
import {
  allocateFifo,
  isOverdue,
  openingState,
  purchaseState,
  todayInIndia,
  type BillState,
  type DueBill,
  type Opening,
  type OpeningState,
} from "../core/payments.js";

type Side = "customer" | "supplier";

export type AccountBill = {
  id: string;
  date: string;
  billNo: string;
  total: number;
  paid: number;
  due: number;
  state: BillState;
  paymentId: string | null; // suppliers: the payment that paid it
};

export type AccountPayment = {
  id: string;
  date: string;
  receiptNo: string | null;
  invoiceId: string | null;
  billNo: string | null;
  amount: number;
  kasar: number;
  mode: string;
  bankName: string | null; // UPI, bank, cheque
  note: string | null;
  status: "active" | "cancelled";
  cancelReason: string | null;
};

export type StatementType = "opening" | "sale" | "purchase" | "receipt" | "payment" | "kasar" | "cancel";

export type StatementRow = {
  date: string;
  type: StatementType;
  billNo: string | null; // our bill no., the supplier's bill no., or the receipt no.
  details: string; // items of a bill (filled in for the page sent), or how it was paid
  particulars: string;
  debit: number;
  credit: number;
  balance: number; // running debit - credit
  invoiceId: string | null;
  paymentId: string | null;
};

export type AccountSide = {
  opening: OpeningState | null;
  owed: number;
  surplus: number;
  oldestUnpaidDate: string | null;
  overdue: boolean; // customers only
  lastPayment: { date: string; amount: number; receiptNo: string | null } | null;
  bills: AccountBill[];
  payments: AccountPayment[];
  statement: StatementRow[];
};

export type Order = "newest" | "oldest";

async function billsOf(businessId: string, contactIds: string[], side: Side) {
  return db
    .select({
      id: invoices.id,
      contactId: invoices.billedToContactId,
      date: invoices.date,
      serial: invoices.serial,
      invoiceNo: invoices.invoiceNo,
      supplierInvoiceNo: invoices.supplierInvoiceNo,
      grandTotal: invoices.grandTotal,
      status: invoices.status,
      createdAt: invoices.createdAt,
    })
    .from(invoices)
    .where(
      and(
        eq(invoices.businessId, businessId),
        inArray(invoices.billedToContactId, contactIds),
        eq(invoices.docType, side === "customer" ? "sale" : "purchase"),
      ),
    )
    .orderBy(asc(invoices.date), asc(invoices.createdAt));
}

async function paymentsOf(businessId: string, contactIds: string[], side: Side) {
  return db
    .select({ ...getTableColumns(payments), bankName: firmBanks.name })
    .from(payments)
    .leftJoin(firmBanks, eq(firmBanks.id, payments.bankId))
    .where(
      and(
        eq(payments.businessId, businessId),
        inArray(payments.contactId, contactIds),
        eq(payments.direction, side === "customer" ? "received" : "paid"),
      ),
    )
    .orderBy(asc(payments.date), asc(payments.createdAt));
}

async function openingsOf(businessId: string, contactIds: string[]) {
  return db
    .select()
    .from(openingBalances)
    .where(and(eq(openingBalances.businessId, businessId), inArray(openingBalances.contactId, contactIds)));
}

type BillRow = Awaited<ReturnType<typeof billsOf>>[number];
type PaymentRow = Awaited<ReturnType<typeof paymentsOf>>[number];

const seq = (b: BillRow) => b.serial ?? b.createdAt.getTime();

function toDueBill(b: BillRow): DueBill {
  return { id: b.id, date: b.date, seq: seq(b), total: b.grandTotal, cancelled: b.status === "cancelled" };
}

/** Owed, oldest unpaid and per-bill state for one side of one party. */
export function sideDues(side: Side, bills: BillRow[], pays: PaymentRow[], today: string, open: Opening | null = null) {
  if (side === "customer") {
    const dues = allocateFifo(
      bills.map(toDueBill),
      pays.map((p) => ({ amount: p.amount, kasar: p.kasar, cancelled: p.status === "cancelled" })),
      open,
    );
    return {
      opening: dues.opening,
      owed: dues.owed,
      surplus: dues.surplus,
      oldestUnpaidDate: dues.oldestUnpaidDate,
      overdue: isOverdue(dues.oldestUnpaidDate, today),
      perBill: new Map(dues.bills.map((b) => [b.id, { paid: b.paid, due: b.due, state: b.state, paymentId: null as string | null }])),
    };
  }
  const active = pays.filter((p) => p.status === "active");
  const payOf = new Map(active.filter((p) => p.invoiceId).map((p) => [p.invoiceId!, p.id]));
  // Payments without a purchase pay the opening balance, in parts.
  const opening = open && openingState(open, active.filter((p) => !p.invoiceId).reduce((s, p) => s + p.amount, 0));
  const perBill = new Map<string, { paid: number; due: number; state: BillState; paymentId: string | null }>();
  let owed = opening?.due ?? 0;
  let oldestUnpaidDate: string | null = owed > 0 ? open!.asOn : null;
  for (const b of [...bills].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : seq(x) - seq(y)))) {
    const paymentId = payOf.get(b.id) ?? null;
    const state = purchaseState(b.status === "cancelled", b.grandTotal, paymentId !== null);
    const due = state === "unpaid" ? b.grandTotal : 0;
    const paid = state === "paid" ? b.grandTotal : 0;
    owed += due;
    if (due > 0 && oldestUnpaidDate === null) oldestUnpaidDate = b.date;
    perBill.set(b.id, { paid, due, state, paymentId });
  }
  return { opening, owed, surplus: 0, oldestUnpaidDate, overdue: false, perBill };
}

function lastPaymentOf(pays: PaymentRow[]) {
  const active = pays.filter((p) => p.status === "active");
  const last = active.at(-1); // already oldest -> newest
  return last ? { date: last.date, amount: last.amount, receiptNo: last.receiptNo } : null;
}

const TYPE_OF: Record<string, StatementType> = {
  sale: "sale",
  purchase: "purchase",
  payment_received: "receipt",
  payment_paid: "payment",
  kasar: "kasar",
  cancel: "cancel",
};
const MODE_TEXT = { cash: "Cash", upi: "UPI", bank: "Bank", cheque: "Cheque" };

async function statementOf(businessId: string, contactId: string, side: Side, open: Opening | null): Promise<StatementRow[]> {
  // Which side a ledger row belongs to: by its payment's direction, else its bill's type.
  const rows = await db
    .select({
      date: ledgerEntries.date,
      narration: ledgerEntries.narration,
      entryType: ledgerEntries.entryType,
      billNo: sql<string | null>`coalesce(${invoices.invoiceNo}, ${invoices.supplierInvoiceNo}, ${payments.receiptNo})`,
      mode: payments.mode,
      note: payments.note,
      bankName: firmBanks.name,
      payCancelReason: payments.cancelReason,
      billCancelReason: invoices.cancelReason,
      debit: ledgerEntries.debit,
      credit: ledgerEntries.credit,
      invoiceId: ledgerEntries.invoiceId,
      paymentId: ledgerEntries.paymentId,
      side: sql<Side | null>`case
        when ${payments.direction} = 'received' then 'customer'
        when ${payments.direction} = 'paid' then 'supplier'
        when ${invoices.docType} = 'sale' then 'customer'
        when ${invoices.docType} = 'purchase' then 'supplier'
      end`,
    })
    .from(ledgerEntries)
    .leftJoin(payments, eq(payments.id, ledgerEntries.paymentId))
    .leftJoin(invoices, eq(invoices.id, ledgerEntries.invoiceId))
    .leftJoin(firmBanks, eq(firmBanks.id, payments.bankId))
    .where(and(eq(ledgerEntries.businessId, businessId), eq(ledgerEntries.contactId, contactId)))
    // Same moment (a receipt and its kasar): the money line first, then kasar.
    .orderBy(
      asc(ledgerEntries.date),
      asc(ledgerEntries.createdAt),
      sql`${ledgerEntries.entryType} = 'kasar'`,
      asc(ledgerEntries.id),
    );
  const detailsOf = (r: (typeof rows)[number]): string => {
    if (r.entryType === "cancel") {
      return `${r.paymentId ? (side === "customer" ? "Receipt" : "Payment") : "Bill"} cancelled: ${(r.paymentId ? r.payCancelReason : r.billCancelReason) ?? ""}`;
    }
    if (r.entryType === "kasar") return "Written off";
    if (!r.paymentId) return "";
    const how = [r.mode && MODE_TEXT[r.mode], r.bankName, r.note];
    if (r.entryType === "payment_paid" && !r.invoiceId) how.unshift("Towards opening balance");
    return how.filter(Boolean).join(", ");
  };
  const out: StatementRow[] = rows
    .filter((r) => r.side === side)
    .map((r) => ({
      date: r.date,
      type: TYPE_OF[r.entryType] ?? "sale",
      billNo: r.billNo,
      details: detailsOf(r),
      particulars: r.narration ?? "",
      debit: r.debit,
      credit: r.credit,
      balance: 0,
      invoiceId: r.invoiceId,
      paymentId: r.paymentId,
    }));
  if (open) {
    // Owed before that day starts: above everything dated on it.
    const at = out.findIndex((r) => r.date >= open.asOn);
    out.splice(at < 0 ? out.length : at, 0, {
      date: open.asOn,
      type: "opening",
      billNo: null,
      details: "Owed before this day",
      particulars: "Opening balance",
      debit: side === "customer" ? open.amount : 0,
      credit: side === "supplier" ? open.amount : 0,
      balance: 0,
      invoiceId: null,
      paymentId: null,
    });
  }
  let balance = 0;
  for (const r of out) r.balance = balance += r.debit - r.credit;
  return out;
}

/** Adds each bill's items ("KURTA, SHIRT") to the rows about to be sent. */
async function addBillItems(businessId: string, rows: StatementRow[]): Promise<StatementRow[]> {
  const ids = [...new Set(rows.filter((r) => r.type === "sale" || r.type === "purchase").flatMap((r) => r.invoiceId ?? []))];
  if (ids.length === 0) return rows;
  const from = (t: typeof invoiceLines | typeof purchaseLines) =>
    db
      .select({ invoiceId: t.invoiceId, description: t.description })
      .from(t)
      .where(and(eq(t.businessId, businessId), inArray(t.invoiceId, ids)))
      .orderBy(asc(t.invoiceId), asc(t.lineNo));
  const names = new Map<string, Set<string>>();
  for (const l of (await Promise.all([from(invoiceLines), from(purchaseLines)])).flat()) {
    names.set(l.invoiceId, (names.get(l.invoiceId) ?? new Set()).add(l.description));
  }
  return rows.map((r) => ((r.type === "sale" || r.type === "purchase") && r.invoiceId ? { ...r, details: [...(names.get(r.invoiceId) ?? [])].join(", ") } : r));
}

async function sideOf(businessId: string, contactId: string, side: Side, order: Order, today: string): Promise<AccountSide> {
  const open = (await openingsOf(businessId, [contactId])).find((o) => o.side === side) ?? null;
  const [bills, pays, statement] = await Promise.all([
    billsOf(businessId, [contactId], side),
    paymentsOf(businessId, [contactId], side),
    statementOf(businessId, contactId, side, open),
  ]);
  const d = sideDues(side, bills, pays, today, open);
  const billNo = new Map(bills.map((b) => [b.id, side === "customer" ? b.invoiceNo : b.supplierInvoiceNo]));
  const list: AccountBill[] = bills.map((b) => {
    const s = d.perBill.get(b.id)!;
    return { id: b.id, date: b.date, billNo: billNo.get(b.id) ?? "", total: b.grandTotal, ...s };
  });
  if (order === "newest") list.reverse();
  return {
    opening: d.opening,
    owed: d.owed,
    surplus: d.surplus,
    oldestUnpaidDate: d.oldestUnpaidDate,
    overdue: d.overdue,
    lastPayment: lastPaymentOf(pays),
    bills: list,
    payments: pays
      .map((p) => ({
        id: p.id,
        date: p.date,
        receiptNo: p.receiptNo,
        invoiceId: p.invoiceId,
        billNo: p.invoiceId ? (billNo.get(p.invoiceId) ?? null) : null,
        amount: p.amount,
        kasar: p.kasar,
        mode: p.mode,
        bankName: p.bankName,
        note: p.note,
        status: p.status,
        cancelReason: p.cancelReason,
      }))
      .reverse(), // newest first
    statement,
  };
}

/** GET /contacts/:id/account. A "both" party gets two separate sections. */
export async function getAccount(businessId: string, contactId: string, order: Order = "newest") {
  const contact = await getContact(businessId, contactId);
  const today = todayInIndia();
  const t = contact.contactType;
  const [asCustomer, asSupplier] = await Promise.all([
    t === "supplier" ? null : sideOf(businessId, contactId, "customer", order, today),
    t === "customer" ? null : sideOf(businessId, contactId, "supplier", order, today),
  ]);
  return { contact, today, asCustomer, asSupplier };
}

export type DuesSummary = {
  owed: number;
  surplus: number;
  oldestUnpaidDate: string | null;
  overdue: boolean;
  supplierOwed: number;
};

/** For the Customers list: owed per party (both sides), calculated in bulk. */
export async function duesFor(businessId: string, contactIds: string[]): Promise<Map<string, DuesSummary>> {
  const out = new Map<string, DuesSummary>();
  if (contactIds.length === 0) return out;
  const today = todayInIndia();
  const [sales, receipts, purchases, paid, openings] = await Promise.all([
    billsOf(businessId, contactIds, "customer"),
    paymentsOf(businessId, contactIds, "customer"),
    billsOf(businessId, contactIds, "supplier"),
    paymentsOf(businessId, contactIds, "supplier"),
    openingsOf(businessId, contactIds),
  ]);
  const group = <T extends { contactId: string }>(rows: T[], id: string) => rows.filter((r) => r.contactId === id);
  for (const id of contactIds) {
    const open = (side: Side) => openings.find((o) => o.contactId === id && o.side === side);
    const c = sideDues("customer", group(sales, id), group(receipts, id), today, open("customer"));
    const s = sideDues("supplier", group(purchases, id), group(paid, id), today, open("supplier"));
    out.set(id, { owed: c.owed, surplus: c.surplus, oldestUnpaidDate: c.oldestUnpaidDate, overdue: c.overdue, supplierOwed: s.owed });
  }
  return out;
}


// ---------------------------------------------------------------------------
// The party page, paged: GET /contacts/:id/account?tab=&side=&sort=&page=&pageSize=
// Dues and the running balance are worked out over EVERY bill and ledger line;
// only the list that comes back is one page.

export type AccountTab = "sales" | "purchases" | "statement";

export type AccountQuery = {
  tab?: AccountTab | undefined;
  side?: Side | undefined; // which ledger the Statement tab shows; only matters for a "both" party
  order: Order;
  paging: Paging;
  range?: Range | undefined; // Statement: which dates; default this financial year
  all?: boolean; // Print and Excel: the whole range, not one page
};

export type SideSummary = {
  opening: OpeningState | null;
  owed: number;
  surplus: number;
  oldestUnpaidDate: string | null;
  overdue: boolean;
  lastPayment: AccountSide["lastPayment"];
  billCount: number;
  unpaidBills: AccountBill[]; // oldest first; what Receive payment clears
};

function summaryOf(s: AccountSide, order: Order): SideSummary {
  const oldestFirst = order === "oldest" ? s.bills : [...s.bills].reverse();
  return {
    opening: s.opening,
    owed: s.owed,
    surplus: s.surplus,
    oldestUnpaidDate: s.oldestUnpaidDate,
    overdue: s.overdue,
    lastPayment: s.lastPayment,
    billCount: s.bills.length,
    unpaidBills: oldestFirst.filter((b) => b.due > 0),
  };
}

export async function getAccountPage(businessId: string, contactId: string, q: AccountQuery) {
  const full = await getAccount(businessId, contactId, q.order);
  const { contact, today, asCustomer, asSupplier } = full;

  // A tab the party does not have falls back to the first one it has.
  const tabs: AccountTab[] = [...(asCustomer ? ["sales" as const] : []), ...(asSupplier ? ["purchases" as const] : []), "statement"];
  const tab: AccountTab = q.tab && tabs.includes(q.tab) ? q.tab : tabs[0]!;
  const side: Side = q.side === "supplier" && asSupplier ? "supplier" : asCustomer ? "customer" : "supplier";

  let list: Page<AccountBill | StatementRow>;
  let payments: AccountPayment[] = [];
  let totals: RangeTotals | null = null;
  const range = q.range ?? financialYearRange(today);
  if (tab === "statement") {
    const s = (side === "customer" ? asCustomer : asSupplier)!;
    const cut = cutRange(s.statement, range);
    const rows = q.order === "newest" ? [...cut.rows].reverse() : cut.rows;
    const page = q.all ? { rows, page: 1, pageSize: rows.length, total: rows.length } : slicePage(rows, q.paging);
    list = { ...page, rows: await addBillItems(businessId, page.rows) };
    const shown = new Set(page.rows.map((r) => r.paymentId).filter(Boolean));
    payments = s.payments.filter((p) => shown.has(p.id));
    totals = cut.totals;
  } else {
    list = slicePage((tab === "sales" ? asCustomer : asSupplier)!.bills, q.paging);
  }

  return {
    contact,
    today,
    asCustomer: asCustomer && summaryOf(asCustomer, q.order),
    asSupplier: asSupplier && summaryOf(asSupplier, q.order),
    tab,
    side,
    order: q.order,
    range,
    list,
    payments,
    totals,
  };
}
