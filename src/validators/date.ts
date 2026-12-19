import { z } from "zod";
import { dateRules, isRealDate } from "../core/fy.js";

/** The one date rule for every date field (sales, purchases, payments): YYYY-MM-DD and a real day. */
export const dateField = z
  .string()
  .regex(dateRules, "Date must be YYYY-MM-DD")
  .refine(isRealDate, { message: "Not a real date. Check the day and month." });
