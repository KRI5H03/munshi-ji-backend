import { z } from "zod";
import { dateField } from "./date.js";

// What was owed before the "as on" day starts. Amount 0 removes it.
export const setOpeningSchema = z.object({
  side: z.enum(["customer", "supplier"], { message: "side must be customer or supplier" }),
  amount: z.number().int().min(0).max(1_000_000_000_000), // paise
  asOn: dateField,
});
export type SetOpeningInput = z.infer<typeof setOpeningSchema>;
