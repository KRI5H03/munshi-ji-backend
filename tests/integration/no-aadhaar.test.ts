// Aadhaar is not kept anywhere; PAN stays. Against a real Postgres. Opt-in:
//   INTEGRATION=1 DATABASE_URL=postgresql://krish@localhost:5432/munshiji_test npx vitest run tests/integration/no-aadhaar.test.ts
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "../../src/db/connection.js";
import { createContact } from "../../src/services/contact.service.js";
import { createSale, getSale } from "../../src/services/sale.service.js";
import { createContactSchema } from "../../src/validators/contact.validator.js";
import { createSaleSchema } from "../../src/validators/invoice.validator.js";
import { makeFirm } from "./helpers.js";

describe.skipIf(process.env.INTEGRATION !== "1")("no Aadhaar (Postgres)", () => {
  afterAll(async () => {
    await db.$client.end();
  });

  it("no table has an Aadhaar column", async () => {
    const rows = await db.execute(sql`select table_name from information_schema.columns where table_schema = 'public' and column_name ilike '%aadhaar%'`);
    expect([...rows]).toEqual([]);
  });

  it("an Aadhaar number sent by an old app is dropped; PAN is saved and copied to the bill", async () => {
    const f = await makeFirm(10);
    const input = createContactSchema.parse({ name: "MOHAN", contactType: "customer", city: "Agra", stateCode: "09", pan: "ABCDE1234F", aadhaar: "123412341234" });
    expect(input).not.toHaveProperty("aadhaar");
    const c = await createContact(f.businessId, input);
    const bill = await createSale(f.businessId, f.userId, createSaleSchema.parse({ date: "2026-12-01", billedToContactId: c.id, lines: [{ itemId: f.itemId, qty: 1, rate: 100_000 }] }));
    const doc = await getSale(f.businessId, bill.id);
    expect(doc.invoice.billedToPan).toBe("ABCDE1234F");
    expect(JSON.stringify([c, doc])).not.toMatch(/aadhaar|123412341234/i);
  });
});
