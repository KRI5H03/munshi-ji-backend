import { duesFor, getAccountPage } from "../services/account.service.js";
import type { Request, Response } from "express";
import { parseContactSort, parseOrder, parsePaging, parseSearch } from "../core/paging.js";
import { setOpening } from "../services/opening.service.js";
import { parseRange } from "../core/statement.js";
import { todayInIndia } from "../core/payments.js";
import { AppError } from "../utils/AppError.js";
import { contactUsage, deleteContactIfUnused } from "../services/contact-usage.service.js";
import {
  createContact,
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

// GET /contacts?q=&type=all|customers|suppliers&sort=name|bills|owes_us|we_owe&page=&pageSize=&withDues=1
export async function listContactsController(
  req: Request,
  res: Response,
): Promise<void> {
  if (!req.businessId) {
    throw new Error("listContactsController: requireTenant must run first.");
  }
  const type = req.query.type ?? "all";
  if (type !== "all" && type !== "customers" && type !== "suppliers") {
    throw new AppError(400, "INVALID_FILTER", "type must be all, customers or suppliers.");
  }
  const p = await listContacts(req.businessId, parseSearch(req.query.q ?? req.query.search), parsePaging(req.query), type, parseContactSort(req.query.sort));
  const meta = { page: p.page, pageSize: p.pageSize, total: p.total };

  // ?withDues=1 (Customers list): add what each party on this page owes, calculated now
  if (req.query.withDues === "1") {
    const dues = await duesFor(req.businessId, p.rows.map((r) => r.id));
    res.status(200).json({ contacts: p.rows.map((r) => ({ ...r, dues: dues.get(r.id) })), ...meta });
    return;
  }
  res.status(200).json({ contacts: p.rows, ...meta });
}

// GET /contacts/:id/account?tab=sales|purchases|statement&side=customer|supplier&sort=newest|oldest&from=&to=&page=&pageSize=&all=1
// The party page: summary cards plus one page of the chosen tab. from/to: the statement's dates (default this financial year); all=1 (Print, Excel) sends that whole range.
export async function getAccountController(req: Request, res: Response): Promise<void> {
  if (!req.businessId) throw new Error("getAccountController: requireTenant must run first.");
  const id = typeof req.params.id === "string" ? req.params.id : undefined;
  if (!id) throw new Error("getAccountController: route needs :id.");
  const tab = req.query.tab;
  if (tab !== undefined && tab !== "sales" && tab !== "purchases" && tab !== "statement") {
    throw new AppError(400, "INVALID_TAB", "tab must be sales, purchases or statement.");
  }
  const side = req.query.side;
  if (side !== undefined && side !== "customer" && side !== "supplier") {
    throw new AppError(400, "INVALID_SIDE", "side must be customer or supplier.");
  }
  res.status(200).json(
    await getAccountPage(req.businessId, id, {
      tab,
      side,
      order: parseOrder(req.query.sort ?? req.query.order),
      paging: parsePaging(req.query),
      range: parseRange(req.query, todayInIndia()),
      all: req.query.all === "1",
    }),
  );
}

// Owner only.
export async function setOpeningController(req: Request, res: Response): Promise<void> {
  if (!req.businessId) throw new Error("setOpeningController: requireTenant must run first.");
  if (!req.userId) throw new Error("setOpeningController: requireAuth must run first.");
  if (req.role !== "owner") throw new AppError(403, "FORBIDDEN", "Only the owner can set an opening balance.");
  res.status(200).json({ opening: await setOpening(req.businessId, req.userId, String(req.params.id), req.body) });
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

  const [row, usage] = await Promise.all([getContact(req.businessId, contactId), contactUsage(req.businessId, contactId)]);
  // usage: active bills / payments and dues, so Edit can hide Delete for a party in use.
  res.status(200).json({ contact: row, usage });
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
  await deleteContactIfUnused(req.businessId, contactId);
  res.status(204).end();
}
