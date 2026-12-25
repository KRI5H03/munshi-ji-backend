import { and, count, eq, ilike, inArray, isNull, ne, or, asc } from "drizzle-orm";
import { likePattern, type Page, type Paging } from "../core/paging.js";
import { isValidStateCode } from "../config/states.js";
import { db } from "../db/connection.js";
import { contacts, openingBalances } from "../db/schema/index.js";
import { AppError } from "../utils/AppError.js";
import type {
  CreateContactInput,
  UpdateContactInput,
} from "../validators/contact.validator.js";
import { UUID_PATTERN } from "../utils/jwt.js";

export async function createContact(
  businessId: string,
  input: CreateContactInput,
): Promise<typeof contacts.$inferSelect> {
  if (
    !(
      !input.gstin ||
      !input.stateCode ||
      input.stateCode === input.gstin.slice(0, 2)
    )
  ) {
    throw new AppError(
      400,
      "STATE_MISMATCH",
      "State code doesn't match the GSTIN.",
    );
  }

  const stateCode = input.gstin ? input.gstin.slice(0, 2) : input.stateCode;

  if (!stateCode || !isValidStateCode(stateCode))
    throw new AppError(400, "INVALID_STATE", "Invalid state code.");

  const [row] = await db
    .insert(contacts)
    .values({
      businessId: businessId,
      name: input.name,
      contactType: input.contactType,
      city: input.city,
      stateCode: stateCode,
      address: input.address ?? null,
      gstin: input.gstin ?? null,
      pan: input.pan ?? null,
      phone: input.phone ?? null,
      aadhaarEncrypted: input.aadhaar ?? null,
    })
    .returning();
  if (!row) throw new Error("createContact: insert returned no row.");
  return row;
}

export type ContactFilter = "all" | "customers" | "suppliers";

/**
 * Customers list, A to Z. Search (name or city) and the type filter run over every party;
 * one page comes back. "Both" parties show under Customers and under Suppliers.
 */
export async function listContacts(
  businessId: string,
  search: string | undefined,
  paging: Paging,
  filter: ContactFilter = "all",
): Promise<Page<typeof contacts.$inferSelect>> {
  const where = and(
    eq(contacts.businessId, businessId),
    isNull(contacts.deletedAt),
    search ? or(ilike(contacts.name, likePattern(search)), ilike(contacts.city, likePattern(search))) : undefined,
    filter === "customers"
      ? inArray(contacts.contactType, ["customer", "both"])
      : filter === "suppliers"
        ? inArray(contacts.contactType, ["supplier", "both"])
        : undefined,
  );
  const [rows, [counted]] = await Promise.all([
    db
      .select()
      .from(contacts)
      .where(where)
      .orderBy(asc(contacts.name), asc(contacts.id))
      .limit(paging.pageSize)
      .offset(paging.offset),
    db.select({ n: count() }).from(contacts).where(where),
  ]);
  return { rows, page: paging.page, pageSize: paging.pageSize, total: counted?.n ?? 0 };
}

export async function getContact(
  businessId: string,
  contactId: string,
): Promise<typeof contacts.$inferSelect> {
  if (!UUID_PATTERN.test(contactId)) {
    throw new AppError(400, "INVALID_ID", "Invalid contact id.");
  }

  const [row] = await db
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.id, contactId),
        eq(contacts.businessId, businessId),
        isNull(contacts.deletedAt),
      ),
    )
    .limit(1);

  if (!row) {
    throw new AppError(404, "CONTACT_NOT_FOUND", "Contact not found.");
  }

  return row;
}

export async function updateContact(
  businessId: string,
  contactId: string,
  input: UpdateContactInput,
): Promise<typeof contacts.$inferSelect> {
  const existing = await getContact(businessId, contactId);
  const gstin = input.gstin ?? existing.gstin;
  const stateCode = gstin
    ? gstin.slice(0, 2)
    : (input.stateCode ?? existing.stateCode);
  if (!(!gstin || !input.stateCode || input.stateCode === stateCode)) {
    throw new AppError(
      400,
      "STATE_MISMATCH",
      "State code does not match GSTIN.",
    );
  }
  if (!isValidStateCode(stateCode)) {
    throw new AppError(400, "INVALID_STATE", "Invalid state code.");
  }
  // Changing the type hides that side of the account, so its opening balance would vanish.
  const type = input.contactType ?? existing.contactType;
  if (type !== "both" && type !== existing.contactType) {
    const [open] = await db
      .select({ side: openingBalances.side })
      .from(openingBalances)
      .where(and(eq(openingBalances.businessId, businessId), eq(openingBalances.contactId, contactId), ne(openingBalances.side, type)));
    if (open) {
      throw new AppError(409, "HAS_OPENING", `${existing.name} has an opening balance as a ${open.side}. Remove it first.`);
    }
  }
  const [row] = await db
    .update(contacts)
    .set({
      name: input.name ?? existing.name,
      contactType: input.contactType ?? existing.contactType,
      city: input.city ?? existing.city,
      address: input.address ?? existing.address,
      pan: input.pan ?? existing.pan,
      phone: input.phone ?? existing.phone,
      aadhaarEncrypted: input.aadhaar ?? existing.aadhaarEncrypted,
      stateCode: stateCode,
      gstin: gstin,
      updatedAt: new Date(),
    })
    .where(and(eq(contacts.id, contactId), eq(contacts.businessId, businessId)))
    .returning();
  if (!row) {
    throw new Error("updateContact: update returned no row.");
  }
  return row;
}

export async function deleteContact(
  businessId: string,
  contactId: string,
): Promise<void> {
  await getContact(businessId, contactId);
  await db
    .update(contacts)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(
      and(eq(contacts.id, contactId), eq(contacts.businessId, businessId)),
    );
}
