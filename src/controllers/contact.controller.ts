import { duesFor, getAccount } from "../services/account.service.js";
import type { Request, Response } from "express";
import {
  createContact,
  deleteContact,
  getContact,
  listContacts,
  updateContact,
} from "../services/contact.service.js";

export async function createContactController(req: Request, res: Response) {
  if (!req.businessId)
    throw new Error("createContactController: requireTenant must run first.");
  const contact = await createContact(req.businessId, req.body);
  res.status(201).json(contact);
}

export async function listContactsController(
  req: Request,
  res: Response,
): Promise<void> {
  // 1. read the search word from the URL
  const search =
    typeof req.query.search === "string" ? req.query.search : undefined;

  // 2. make sure the tenant middleware ran
  if (!req.businessId) {
    throw new Error("createContactController: requireTenant must run first.");
  }

  // 3. call the service
  const rows = await listContacts(req.businessId, search);

  // 4. ?withDues=1 (Customers list): add what each party owes, calculated now
  if (req.query.withDues === "1") {
    const dues = await duesFor(req.businessId, rows.map((r) => r.id));
    res.status(200).json({ contacts: rows.map((r) => ({ ...r, dues: dues.get(r.id) })) });
    return;
  }

  // 5. send the answer
  res.status(200).json({ contacts: rows });
}

// GET /contacts/:id/account?order=newest|oldest — the party page.
export async function getAccountController(req: Request, res: Response): Promise<void> {
  if (!req.businessId) throw new Error("getAccountController: requireTenant must run first.");
  const id = typeof req.params.id === "string" ? req.params.id : undefined;
  if (!id) throw new Error("getAccountController: route needs :id.");
  const order = req.query.order === "oldest" ? "oldest" : "newest";
  res.status(200).json(await getAccount(req.businessId, id, order));
}

export async function getContactController(
  req: Request,
  res: Response,
): Promise<void> {
  if (!req.businessId) {
    throw new Error("createContactController: requireTenant must run first.");
  }

  const contactId =
    typeof req.params.id === "string" ? req.params.id : undefined;
  if (!contactId) {
    throw new Error("getContactController: route needs :id.");
  }

  const row = await getContact(req.businessId, contactId);
  res.status(200).json({ contact: row });
}

export async function updateContactController(
  req: Request,
  res: Response,
): Promise<void> {
  if (!req.businessId) {
    throw new Error("updateContactController: requireTenant must run first.");
  }
  const contactId =
    typeof req.params.id === "string" ? req.params.id : undefined;
  if (!contactId) {
    throw new Error("updateContactController: route needs :id.");
  }
  const row = await updateContact(req.businessId, contactId, req.body);
  res.status(200).json({ contact: row });
}

export async function deleteContactController(
  req: Request,
  res: Response,
): Promise<void> {
  if (!req.businessId) {
    throw new Error("deleteContactController: requireTenant must run first.");
  }
  const contactId =
    typeof req.params.id === "string" ? req.params.id : undefined;
  if (!contactId) {
    throw new Error("deleteContactController: route needs :id.");
  }
  await deleteContact(req.businessId, contactId);
  res.status(204).end();
}
