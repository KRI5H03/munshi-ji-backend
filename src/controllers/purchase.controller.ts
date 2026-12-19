import type { Request, Response } from "express";
import {
  cancelPurchase,
  createPurchase,
  getPurchase,
  listPurchases,
} from "../services/purchase.service.js";
import { AppError } from "../utils/AppError.js";
import { parseListQuery } from "../core/paging.js";

export async function createPurchaseController(
  req: Request,
  res: Response,
): Promise<void> {
  if (!req.businessId) {
    throw new Error("createPurchaseController: requireTenant must run first.");
  }
  if (!req.userId) {
    throw new Error("createPurchaseController: requireAuth must run first.");
  }
  const invoice = await createPurchase(req.businessId, req.userId, req.body);
  res.status(201).json({ invoice });
}

export async function getPurchaseController(
  req: Request,
  res: Response,
): Promise<void> {
  if (!req.businessId)
    throw new Error("getPurchaseController: requireTenant must run first.");
  const invoiceId =
    typeof req.params.id === "string" ? req.params.id : undefined;
  if (!invoiceId) throw new Error("getPurchaseController: route needs :id.");
  res.status(200).json(await getPurchase(req.businessId, invoiceId));
}

export async function listPurchasesController(
  req: Request,
  res: Response,
): Promise<void> {
  if (!req.businessId)
    throw new Error("listPurchasesController: requireTenant must run first.");
  const p = await listPurchases(req.businessId, parseListQuery(req.query));
  res.status(200).json({ purchases: p.rows, page: p.page, pageSize: p.pageSize, total: p.total });
}

export async function cancelPurchaseController(
  req: Request,
  res: Response,
): Promise<void> {
  if (!req.businessId) {
    throw new Error("cancelPurchaseController: requireTenant must run first.");
  }
  if (!req.userId) {
    throw new Error("cancelPurchaseController: requireAuth must run first.");
  }
  if (req.role !== "owner") {
    throw new AppError(403, "FORBIDDEN", "Only the owner can cancel a bill.");
  }
  const invoiceId =
    typeof req.params.id === "string" ? req.params.id : undefined;
  if (!invoiceId) throw new Error("cancelPurchaseController: route needs :id.");
  const invoice = await cancelPurchase(
    req.businessId,
    req.userId,
    invoiceId,
    req.body,
  );
  res.status(200).json({ invoice });
}
