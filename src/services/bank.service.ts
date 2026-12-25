// The firm's own banks. One prints on bills; it is copied to businesses.bank_* so bills keep
// reading the firm's profile. Those columns are written only here.
import { and, asc, desc, eq, isNull, ne } from "drizzle-orm";
import { businesses, firmBanks } from "../db/schema/index.js";
import { db } from "../db/connection.js";
import type { Tx } from "./counter.service.js";
import { AppError } from "../utils/AppError.js";
import { UUID_PATTERN } from "../utils/jwt.js";
import type { CreateBankInput, UpdateBankInput } from "../validators/bank.validator.js";

type Bank = typeof firmBanks.$inferSelect;

const active = (businessId: string) => and(eq(firmBanks.businessId, businessId), isNull(firmBanks.deletedAt));

/** The one that prints on bills first, then in the order they were added. */
export async function listBanks(businessId: string): Promise<Bank[]> {
  return db.select().from(firmBanks).where(active(businessId)).orderBy(desc(firmBanks.printOnBills), asc(firmBanks.createdAt), asc(firmBanks.id));
}

/** Changes to a firm's banks go one at a time. */
async function lockFirm(tx: Tx, businessId: string) {
  await tx.select({ id: businesses.id }).from(businesses).where(eq(businesses.id, businessId)).for("update");
}

async function findBank(tx: Tx, businessId: string, id: string): Promise<Bank> {
  if (!UUID_PATTERN.test(id)) throw new AppError(400, "INVALID_ID", "Invalid bank id.");
  const [bank] = await tx.select().from(firmBanks).where(and(active(businessId), eq(firmBanks.id, id)));
  if (!bank) throw new AppError(404, "BANK_NOT_FOUND", "Bank not found.");
  return bank;
}

/** Copies the printed bank (or nothing) to the firm's profile, which bills read. */
async function copyToProfile(tx: Tx, businessId: string) {
  const [b] = await tx.select().from(firmBanks).where(and(active(businessId), eq(firmBanks.printOnBills, true)));
  await tx
    .update(businesses)
    .set({ bankName: b?.name ?? null, bankBranch: b?.branch ?? null, bankAccountNo: b?.accountNo ?? null, ifsc: b?.ifsc ?? null, updatedAt: new Date() })
    .where(eq(businesses.id, businessId));
}

const stopPrintingOthers = (tx: Tx, businessId: string, keepId?: string) =>
  tx
    .update(firmBanks)
    .set({ printOnBills: false, updatedAt: new Date() })
    .where(and(active(businessId), eq(firmBanks.printOnBills, true), keepId ? ne(firmBanks.id, keepId) : undefined));

export async function createBank(businessId: string, input: CreateBankInput): Promise<Bank> {
  return db.transaction(async (tx) => {
    await lockFirm(tx, businessId);
    const [any] = await tx.select({ id: firmBanks.id }).from(firmBanks).where(active(businessId)).limit(1);
    const print = input.printOnBills === true || !any; // the first bank prints by itself
    if (print) await stopPrintingOthers(tx, businessId);
    const [bank] = await tx
      .insert(firmBanks)
      .values({ businessId, name: input.name, branch: input.branch ?? null, accountNo: input.accountNo ?? null, ifsc: input.ifsc ?? null, printOnBills: print })
      .returning();
    if (!bank) throw new Error("createBank: insert returned no row.");
    await copyToProfile(tx, businessId);
    return bank;
  });
}

export async function updateBank(businessId: string, id: string, input: UpdateBankInput): Promise<Bank> {
  return db.transaction(async (tx) => {
    await lockFirm(tx, businessId);
    const old = await findBank(tx, businessId, id);
    if (input.printOnBills) await stopPrintingOthers(tx, businessId, id);
    const [bank] = await tx
      .update(firmBanks)
      .set({
        name: input.name ?? old.name,
        branch: input.branch === undefined ? old.branch : input.branch,
        accountNo: input.accountNo === undefined ? old.accountNo : input.accountNo,
        ifsc: input.ifsc === undefined ? old.ifsc : input.ifsc,
        printOnBills: input.printOnBills ?? old.printOnBills,
        updatedAt: new Date(),
      })
      .where(eq(firmBanks.id, id))
      .returning();
    if (!bank) throw new Error("updateBank: update returned no row.");
    await copyToProfile(tx, businessId);
    return bank;
  });
}

/** Hides the bank. Old payments keep its name. */
export async function deleteBank(businessId: string, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockFirm(tx, businessId);
    const bank = await findBank(tx, businessId, id);
    const [other] = await tx.select({ id: firmBanks.id }).from(firmBanks).where(and(active(businessId), ne(firmBanks.id, id))).limit(1);
    if (bank.printOnBills && other) {
      throw new AppError(409, "BANK_PRINTS_ON_BILLS", `${bank.name} prints on your bills. Choose another bank to print first.`);
    }
    await tx.update(firmBanks).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(firmBanks.id, id));
    await copyToProfile(tx, businessId);
  });
}

/** The bank to save on a payment: none for cash; UPI, bank and cheque need one once the firm has any. */
export async function bankForPayment(tx: Tx, businessId: string, mode: string, bankId: string | undefined): Promise<string | null> {
  if (mode === "cash") return null;
  if (bankId) return (await findBank(tx, businessId, bankId)).id;
  const [any] = await tx.select({ id: firmBanks.id }).from(firmBanks).where(active(businessId)).limit(1);
  if (any) throw new AppError(400, "BANK_REQUIRED", "Choose which bank.");
  return null;
}
