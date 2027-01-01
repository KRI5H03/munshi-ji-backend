import { z } from "zod";
import { GSTIN_PATTERN } from "./auth.validator.js";

export const updateBusinessSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    address: z.string().trim().min(1).max(500),
    phone: z.string().regex(/^\d{10}$/, "Phone must be 10 digits"),
    pan: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{5}\d{4}[A-Z]$/, "Invalid PAN"),
    msmeUdhyamNo: z.string().trim().toUpperCase().max(30),
    branchAddress: z.string().trim().max(500),
    jurisdiction: z.string().trim().max(100),
    // Banks have their own list: /businesses/banks.
    termsText: z.string().trim().max(2000),
    trackStock: z.boolean(),
  })
  .partial()
  .refine((d) => Object.keys(d).length > 0, { message: "Nothing to update." });

export type UpdateBusinessInput = z.infer<typeof updateBusinessSchema>;

export const createBusinessSchema = z.object({
  name: z.string().trim().min(1).max(200),
  gstin: z.string().trim().toUpperCase().regex(GSTIN_PATTERN, "Invalid GSTIN"),
  address: z.string().trim().min(1).max(500),
});

export type CreateBusinessInput = z.infer<typeof createBusinessSchema>;
