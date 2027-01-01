import { z } from "zod";
import { isRealDate } from "../core/fy.js";

const paise = z.number().int().min(0).max(1_000_000_000_000);

// GST credit the firm already had on the 1st of `month`.
export const setGstOpeningSchema = z.object({
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/, "Month must be YYYY-MM")
    .refine((m) => m >= "2000-01" && isRealDate(`${m}-01`), { message: "Not a real month." }),
  cgst: paise,
  sgst: paise,
  igst: paise,
});
export type SetGstOpeningInput = z.infer<typeof setGstOpeningSchema>;
