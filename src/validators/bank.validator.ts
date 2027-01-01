import { z } from "zod";

const blankToNull = (v: string | null | undefined) => (v === undefined ? undefined : v || null);

const bankFields = z.object({
  name: z.string().trim().min(1, "Enter the bank name").max(100),
  branch: z.string().trim().max(100).nullable().optional().transform(blankToNull),
  accountNo: z
    .string()
    .trim()
    .regex(/^(\d{9,18})?$/, "Account number must be 9-18 digits")
    .nullable()
    .optional()
    .transform(blankToNull),
  ifsc: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^([A-Z]{4}0[A-Z0-9]{6})?$/, "Invalid IFSC")
    .nullable()
    .optional()
    .transform(blankToNull),
  // true: this bank prints on bills instead of the one that does now. It cannot be switched off by itself.
  printOnBills: z.literal(true).optional(),
});

export const createBankSchema = bankFields;
export const updateBankSchema = bankFields
  .partial()
  .refine((d) => Object.keys(d).length > 0, { message: "Nothing to update." });

export type CreateBankInput = z.infer<typeof createBankSchema>;
export type UpdateBankInput = z.infer<typeof updateBankSchema>;
