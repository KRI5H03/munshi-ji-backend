import type { Request, Response } from "express";
import { createBank, deleteBank, listBanks, updateBank } from "../services/bank.service.js";
import { AppError } from "../utils/AppError.js";

function firm(req: Request): string {
  if (!req.businessId) throw new Error("bank.controller: requireTenant must run first.");
  return req.businessId;
}
function ownerFirm(req: Request): string {
  if (req.role !== "owner") throw new AppError(403, "FORBIDDEN", "Only the owner can change the firm's banks.");
  return firm(req);
}

// Staff too: they pick a bank when they record a payment.
export async function listBanksController(req: Request, res: Response): Promise<void> {
  res.status(200).json({ banks: await listBanks(firm(req)) });
}
export async function createBankController(req: Request, res: Response): Promise<void> {
  res.status(201).json({ bank: await createBank(ownerFirm(req), req.body) });
}
export async function updateBankController(req: Request, res: Response): Promise<void> {
  res.status(200).json({ bank: await updateBank(ownerFirm(req), String(req.params.id), req.body) });
}
export async function deleteBankController(req: Request, res: Response): Promise<void> {
  await deleteBank(ownerFirm(req), String(req.params.id));
  res.status(204).end();
}
