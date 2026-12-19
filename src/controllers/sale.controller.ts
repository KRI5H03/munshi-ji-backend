import type { Request, Response } from "express";
import {
  cancelSale,
  createSale,
  getSale,
  listSales,
  salesOnDay,
} from "../services/sale.service.js";
import { parseListQuery } from "../core/paging.js";
import { isRealDate } from "../core/fy.js";
import { AppError } from "../utils/AppError.js";

export async function createSaleController(
  req: Request,
  res: Response,
): Promise<void> {
  if (!req.businessId) {
    throw new Error("createSaleController: requireTenant must run first.");
  }
  if (!req.userId) {
    throw new Error("createSaleController: requireAuth must run first.");
  }
  const invoice = await createSale(req.businessId, req.userId, req.body);
  res.status(201).json({ invoice });
}

export async function getSaleController(
  req: Request,
  res: Response,
): Promise<void> {
  if (!req.businessId)
    throw new Error("getSaleController: requireTenant must run first.");
  const invoiceId =
    typeof req.params.id === "string" ? req.params.id : undefined;
  if (!invoiceId) throw new Error("getSaleController: route needs :id.");
  const sale = await getSale(req.businessId, invoiceId);
  res.status(200).json(sale);
}

// GET /sales?q=&sort=newest|oldest&page=&pageSize= — one page, with the total over every match.
export async function listSalesController(
  req: Request,
  res: Response,
): Promise<void> {
  if (!req.businessId)
    throw new Error("listSalesController: requireTenant must run first.");
  const p = await listSales(req.businessId, parseListQuery(req.query));
  res.status(200).json({ sales: p.rows, page: p.page, pageSize: p.pageSize, total: p.total });
}

// GET /sales/day?date=YYYY-MM-DD — count and total of that day's active bills.
export async function salesOnDayController(req: Request, res: Response): Promise<void> {
  if (!req.businessId) throw new Error("salesOnDayController: requireTenant must run first.");
  const date = typeof req.query.date === "string" ? req.query.date : "";
  if (!isRealDate(date)) {
    throw new AppError(400, "INVALID_DATE", "date must be a real day, YYYY-MM-DD.");
  }
  res.status(200).json(await salesOnDay(req.businessId, date));
}

export async function cancelSaleController(
  req: Request,
  res: Response,
): Promise<void> {
  if (!req.businessId) {
    throw new Error("cancelSaleController: requireTenant must run first.");
  }
  if (!req.userId) {
    throw new Error("cancelSaleController: requireAuth must run first.");
  }
  if (req.role !== "owner") {
    throw new AppError(403, "FORBIDDEN", "Only the owner can cancel a bill.");
  }
  const invoiceId =
    typeof req.params.id === "string" ? req.params.id : undefined;
  if (!invoiceId) throw new Error("cancelSaleController: route needs :id.");
  const invoice = await cancelSale(
    req.businessId,
    req.userId,
    invoiceId,
    req.body,
  );
  res.status(200).json({ invoice });
}
