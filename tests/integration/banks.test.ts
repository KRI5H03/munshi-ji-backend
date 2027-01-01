// The firm's banks. Opt-in, see payments.test.ts for how to run.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "../../src/db/connection.js";
import { createBank, deleteBank, listBanks, updateBank } from "../../src/services/bank.service.js";
import { getBusiness } from "../../src/services/business.service.js";
import { getAccount } from "../../src/services/account.service.js";
import { receivePayment } from "../../src/services/payment.service.js";
import { createPurchase, getPurchase } from "../../src/services/purchase.service.js";
import { createBankSchema, updateBankSchema } from "../../src/validators/bank.validator.js";
import { createPurchaseSchema } from "../../src/validators/invoice.validator.js";
import { receivePaymentSchema } from "../../src/validators/payment.validator.js";
import { codeOf, makeFirm } from "./helpers.js";

describe.skipIf(process.env.INTEGRATION !== "1")("firm banks (Postgres)", () => {
  let f: Awaited<ReturnType<typeof makeFirm>>;
  let other: Awaited<ReturnType<typeof makeFirm>>;
  const add = (name: string, more = {}, firm = f) => createBank(firm.businessId, createBankSchema.parse({ name, ...more }));
  const receive = (mode: string, bankId?: string) =>
    receivePayment(f.businessId, f.userId, receivePaymentSchema.parse({ contactId: f.customerId, date: "2026-11-20", amount: 100, mode, bankId }));
  const printed = async () => (await listBanks(f.businessId)).filter((b) => b.printOnBills).map((b) => b.name);
  let hdfc = "";
  let sbi = "";
  beforeAll(async () => {
    f = await makeFirm(10);
    other = await makeFirm();
  });
  afterAll(async () => {
    await db.$client.end();
  });

  it("no banks yet: UPI saves without one", async () => {
    expect((await receive("upi")).bankId).toBeNull();
  });
  it("the first bank prints on bills, and the bill's bank details follow it", async () => {
    hdfc = (await add("HDFC BANK", { accountNo: "123456789012", ifsc: "hdfc0001234", branch: "Agra" })).id;
    sbi = (await add("SBI")).id;
    expect(await printed()).toEqual(["HDFC BANK"]);
    expect(await getBusiness(f.businessId)).toMatchObject({ bankName: "HDFC BANK", bankAccountNo: "123456789012", ifsc: "HDFC0001234", bankBranch: "Agra" });
    await updateBank(f.businessId, sbi, updateBankSchema.parse({ printOnBills: true }));
    expect(await printed()).toEqual(["SBI"]);
    expect(await getBusiness(f.businessId)).toMatchObject({ bankName: "SBI", bankAccountNo: null, ifsc: null });
  });
  it("with banks: UPI, bank and cheque need one; cash never keeps one", async () => {
    for (const mode of ["upi", "bank", "cheque"]) expect(await codeOf(receive(mode))).toBe("BANK_REQUIRED");
    expect((await receive("cheque", hdfc)).bankId).toBe(hdfc);
    expect((await receive("cash", hdfc)).bankId).toBeNull();
  });
  it("another firm's bank is refused", async () => {
    const theirs = await add("AXIS", {}, other);
    expect(await codeOf(receive("upi", theirs.id))).toBe("BANK_NOT_FOUND");
    expect(await codeOf(updateBank(f.businessId, theirs.id, { name: "X" }))).toBe("BANK_NOT_FOUND");
  });
  it("a purchase paid on the form keeps its bank", async () => {
    const p = await createPurchase(
      f.businessId,
      f.userId,
      createPurchaseSchema.parse({ date: "2026-11-05", supplierContactId: f.supplierId, supplierInvoiceNo: "B-1", lines: [{ kind: "item", itemId: f.itemId, qtyMilli: 1000, rate: 100 }], paid: { mode: "bank", bankId: hdfc } }),
    );
    expect((await getPurchase(f.businessId, p.id)).payment).toMatchObject({ mode: "bank", bankName: "HDFC BANK" });
  });
  it("delete: the printing bank is refused while others exist; a deleted one keeps its name on old payments", async () => {
    expect(await codeOf(deleteBank(f.businessId, sbi))).toBe("BANK_PRINTS_ON_BILLS");
    await deleteBank(f.businessId, hdfc);
    expect(await codeOf(receive("upi", hdfc))).toBe("BANK_NOT_FOUND");
    expect((await getAccount(f.businessId, f.customerId)).asCustomer!.payments.map((p) => p.bankName)).toContain("HDFC BANK");
    await deleteBank(f.businessId, sbi); // the last one may go
    expect((await getBusiness(f.businessId)).bankName).toBeNull();
  });
});
