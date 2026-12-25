import type { Request, Response } from "express";
import { cancelPayment, markPurchasePaid, payOpening, receivePayment } from "../services/payment.service.js";
import { AppError } from "../utils/AppError.js";

function who(req: Request, name: string): { businessId: string; userId: string } {
  if (!req.businessId) throw new Error(`${name}: requireTenant must run first.`);
  if (!req.userId) throw new Error(`${name}: requireAuth must run first.`);
  return { businessId: req.businessId, userId: req.userId };
}

function idParam(req: Request, name: string): string {
  const id = typeof req.params.id === "string" ? req.params.id : undefined;
  if (!id) throw new Error(`${name}: route needs :id.`);
  return id;
}

// Staff and owner may record payments.
export async function receivePaymentController(req: Request, res: Response): Promise<void> {
  const { businessId, userId } = who(req, "receivePaymentController");
  res.status(201).json({ payment: await receivePayment(businessId, userId, req.body) });
}

export async function markPurchasePaidController(req: Request, res: Response): Promise<void> {
  const { businessId, userId } = who(req, "markPurchasePaidController");
  const id = idParam(req, "markPurchasePaidController");
  res.status(201).json({ payment: await markPurchasePaid(businessId, userId, id, req.body) });
}

export async function payOpeningController(req: Request, res: Response): Promise<void> {
  const { businessId, userId } = who(req, "payOpeningController");
  res.status(201).json({ payment: await payOpening(businessId, userId, req.body) });
}

// Owner only.
export async function cancelPaymentController(req: Request, res: Response): Promise<void> {
  const { businessId, userId } = who(req, "cancelPaymentController");
  if (req.role !== "owner") {
    throw new AppError(403, "FORBIDDEN", "Only the owner can cancel a payment.");
  }
  const id = idParam(req, "cancelPaymentController");
  res.status(200).json({ payment: await cancelPayment(businessId, userId, id, req.body) });
}
