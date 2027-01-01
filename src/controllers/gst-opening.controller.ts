import type { Request, Response } from "express";
import { getGstOpening, setGstOpening } from "../services/gst-opening.service.js";
import { AppError } from "../utils/AppError.js";

function owner(req: Request): { businessId: string; userId: string } {
  if (!req.businessId || !req.userId) throw new Error("gst-opening.controller: requireTenant must run first.");
  if (req.role !== "owner") throw new AppError(403, "FORBIDDEN", "Only the owner can see or change the opening GST credit.");
  return { businessId: req.businessId, userId: req.userId };
}

export async function getGstOpeningController(req: Request, res: Response): Promise<void> {
  res.status(200).json({ opening: await getGstOpening(owner(req).businessId) });
}
export async function setGstOpeningController(req: Request, res: Response): Promise<void> {
  const o = owner(req);
  res.status(200).json({ opening: await setGstOpening(o.businessId, o.userId, req.body) });
}
export async function removeGstOpeningController(req: Request, res: Response): Promise<void> {
  const o = owner(req);
  await setGstOpening(o.businessId, o.userId, null);
  res.status(204).end();
}
