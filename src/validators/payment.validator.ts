import { z } from "zod";
import { UUID_PATTERN } from "../utils/jwt.js";
import { dateField } from "./date.js";

const date = dateField;
const mode = z.enum(["cash", "upi", "bank", "cheque"], { message: "Choose cash, UPI, bank or cheque" });
const note = z.string().trim().max(200).optional();
// UPI, bank, cheque: one of the firm's banks (required once the firm has any). Ignored for cash.
const bankId = z.string().regex(UUID_PATTERN, "Invalid bank id").optional();
const MAX_PAISE = 1_000_000_000_000; // ₹1,000 crore

// Money received from a customer. Clears their oldest bills first.
export const receivePaymentSchema = z.object({
  contactId: z.string().regex(UUID_PATTERN, "Invalid contact id"),
  date,
  amount: z.number().int().min(1, "Amount must be more than ₹0").max(MAX_PAISE), // paise
  kasar: z.number().int().min(0).max(MAX_PAISE).default(0), // paise written off
  mode,
  bankId,
  note,
});
export type ReceivePaymentInput = z.infer<typeof receivePaymentSchema>;

// Part (or all) of what we owed a supplier before the opening date.
export const payOpeningSchema = z.object({
  contactId: z.string().regex(UUID_PATTERN, "Invalid contact id"),
  date,
  amount: z.number().int().min(1, "Amount must be more than ₹0").max(MAX_PAISE), // paise
  mode,
  bankId,
  note,
});
export type PayOpeningInput = z.infer<typeof payOpeningSchema>;

// A purchase paid in full.
export const markPaidSchema = z.object({ date, mode, bankId, note });
export type MarkPaidInput = z.infer<typeof markPaidSchema>;

export const cancelPaymentSchema = z.object({
  reason: z.string().trim().min(1, "Give a reason").max(200),
});
export type CancelPaymentInput = z.infer<typeof cancelPaymentSchema>;

export { mode as paymentModeSchema };
