// Shared paging for every list endpoint: ?page=2&pageSize=20.
// page starts at 1. pageSize defaults to 20 and is capped at 100.
import { AppError } from "../utils/AppError.js";

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export type Order = "newest" | "oldest";

export type ListQuery = { search: string | undefined; order: Order; paging: Paging };

export type Paging = { page: number; pageSize: number; offset: number };

export type Page<T> = { rows: T[]; page: number; pageSize: number; total: number };

function wholeNumber(raw: unknown, name: string): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (typeof raw !== "string" || !/^\d{1,9}$/.test(raw)) {
    throw new AppError(400, "INVALID_PAGING", `${name} must be a whole number.`);
  }
  return Number(raw);
}

/** Reads page and pageSize from a query string. Bad values are a 400; a big pageSize is capped. */
export function parsePaging(query: { page?: unknown; pageSize?: unknown }): Paging {
  const page = wholeNumber(query.page, "page") ?? 1;
  const size = wholeNumber(query.pageSize, "pageSize") ?? DEFAULT_PAGE_SIZE;
  if (page < 1) throw new AppError(400, "INVALID_PAGING", "page starts at 1.");
  if (size < 1) throw new AppError(400, "INVALID_PAGING", "pageSize must be at least 1.");
  const pageSize = Math.min(size, MAX_PAGE_SIZE);
  return { page, pageSize, offset: (page - 1) * pageSize };
}

/** One page of a list that is already in memory (the party page works out dues on every bill first). */
export function slicePage<T>(all: T[], p: Paging): Page<T> {
  return { rows: all.slice(p.offset, p.offset + p.pageSize), page: p.page, pageSize: p.pageSize, total: all.length };
}

/** "newest" (default) or "oldest"; anything else is a 400. */
export function parseOrder(raw: unknown): "newest" | "oldest" {
  if (raw === undefined || raw === "" || raw === "newest") return "newest";
  if (raw === "oldest") return "oldest";
  throw new AppError(400, "INVALID_SORT", "sort must be newest or oldest.");
}

/** The Customers list: A to Z (default), most bills this month, owes us most, we owe most. */
export type ContactSort = "name" | "bills" | "owes_us" | "we_owe";

export function parseContactSort(raw: unknown): ContactSort {
  if (raw === undefined || raw === "" || raw === "name") return "name";
  if (raw === "bills" || raw === "owes_us" || raw === "we_owe") return raw;
  throw new AppError(400, "INVALID_SORT", "sort must be name, bills, owes_us or we_owe.");
}

/** The search box: trimmed, at most 100 characters. */
export function parseSearch(raw: unknown): string | undefined {
  const term = typeof raw === "string" ? raw.trim() : "";
  if (term.length > 100) throw new AppError(400, "SEARCH_TOO_LONG", "Search is too long.");
  return term || undefined;
}

/** For ILIKE: % and _ typed by the user match themselves, not "anything". */
export function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** ?q= (or the older ?search=), ?sort=newest|oldest, ?page=, ?pageSize= in one go. */
export function parseListQuery(query: Record<string, unknown>): ListQuery {
  return {
    search: parseSearch(query.q ?? query.search),
    order: parseOrder(query.sort),
    paging: parsePaging(query),
  };
}
