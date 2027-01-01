import { and, asc, count, desc, eq, getTableColumns, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { likePattern, type ContactSort, type Page, type Paging } from "../core/paging.js";
import { isValidStateCode } from "../config/states.js";
import { db } from "../db/connection.js";
import { contacts } from "../db/schema/index.js";
import { billsThisMonth, owedOn } from "./contact-sort.js";
import { AppError } from "../utils/AppError.js";
import type {
  CreateContactInput,
  UpdateContactInput,
} from "../validators/contact.validator.js";
import { UUID_PATTERN } from "../utils/jwt.js";
import { assertTypeChangeHidesNothing } from "./party-side.service.js";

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
    })
    .returning();
  if (!row) throw new Error("createContact: insert returned no row.");
  return row;
}

export type ContactFilter = "all" | "customers" | "suppliers";

export type ContactListRow = typeof contacts.$inferSelect & { billsThisMonth?: number };

/**
 * Customers list. Search (name or city), the type filter and the sort run over every party; one
 * page comes back. "Both" parties show under Customers and under Suppliers. Ties go A to Z.
 */
export async function listContacts(
  businessId: string,
  search: string | undefined,
  paging: Paging,
  filter: ContactFilter = "all",
  sort: ContactSort = "name",
): Promise<Page<ContactListRow>> {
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
    sortedPage(businessId, where, paging, filter, sort),
    db.select({ n: count() }).from(contacts).where(where),
  ]);
  return { rows, page: paging.page, pageSize: paging.pageSize, total: counted?.n ?? 0 };
}

async function sortedPage(businessId: string, where: SQL | undefined, paging: Paging, filter: ContactFilter, sort: ContactSort): Promise<ContactListRow[]> {
  const aToZ = [asc(contacts.name), asc(contacts.id)];
  if (sort === "bills") {
    const month = billsThisMonth(businessId, filter);
    const n = sql<number>`coalesce(${month.n}, 0)`.mapWith(Number);
    return db
      .select({ ...getTableColumns(contacts), billsThisMonth: n })
      .from(contacts)
      .leftJoin(month, eq(month.contactId, contacts.id))
      .where(where)
      .orderBy(desc(n), ...aToZ)
      .limit(paging.pageSize)
      .offset(paging.offset);
  }
  const money = sort === "owes_us" ? [desc(owedOn(businessId, "customer"))] : sort === "we_owe" ? [desc(owedOn(businessId, "supplier"))] : [];
  return db.select().from(contacts).where(where).orderBy(...money, ...aToZ).limit(paging.pageSize).offset(paging.offset);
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
  if (!UUID_PATTERN.test(contactId)) throw new AppError(400, "INVALID_ID", "Invalid contact id.");
  return db.transaction(async (tx) => {
    // Locked: a bill being saved for this party right now finishes first, or waits for this change.
    const [existing] = await tx
      .select()
      .from(contacts)
      .where(and(eq(contacts.id, contactId), eq(contacts.businessId, businessId), isNull(contacts.deletedAt)))
      .for("update");
    if (!existing) throw new AppError(404, "CONTACT_NOT_FOUND", "Contact not found.");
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
    if (input.contactType) await assertTypeChangeHidesNothing(tx, existing, input.contactType);
    const [row] = await tx
      .update(contacts)
      .set({
        name: input.name ?? existing.name,
        contactType: input.contactType ?? existing.contactType,
        city: input.city ?? existing.city,
        address: input.address ?? existing.address,
        pan: input.pan ?? existing.pan,
        phone: input.phone ?? existing.phone,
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
  });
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
