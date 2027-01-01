import type { Request, Response } from "express";
import { getExport, getPeriod, getYear, listYears, type BillKind } from "../services/summary.service.js";
import { parseFy, parsePeriod, type Period } from "../core/summary.js";
import { parseOrder, parsePaging } from "../core/paging.js";
import { AppError } from "../utils/AppError.js";

function ownerFirm(req: Request): string {
  if (!req.businessId) throw new Error("summary.controller: requireTenant must run first.");
  if (req.role !== "owner") throw new AppError(403, "FORBIDDEN", "Only the owner can see the summary.");
  return req.businessId;
}
const periodOf = (req: Request): Period => parsePeriod(parseFy(req.params.fy), req.params.period);

function parseKind(raw: unknown): BillKind {
  if (raw === undefined || raw === "") return "all";
  if (raw === "all" || raw === "sales" || raw === "purchases") return raw;
  throw new AppError(400, "INVALID_TYPE", "type must be all, sales or purchases.");
}

export async function listYearsController(req: Request, res: Response): Promise<void> {
  res.status(200).json(await listYears(ownerFirm(req)));
}
export async function getYearController(req: Request, res: Response): Promise<void> {
  const firm = ownerFirm(req);
  res.status(200).json(await getYear(firm, parseFy(req.params.fy)));
}
export async function getPeriodController(req: Request, res: Response): Promise<void> {
  const firm = ownerFirm(req);
  const q = { kind: parseKind(req.query.type), order: parseOrder(req.query.sort), paging: parsePaging(req.query), all: req.query.all === "1" };
  res.status(200).json(await getPeriod(firm, periodOf(req), q));
}
export async function exportPeriodController(req: Request, res: Response): Promise<void> {
  const firm = ownerFirm(req);
  res.status(200).json(await getExport(firm, periodOf(req)));
}
