import { z } from "zod";

export const GSTIN_PATTERN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** The one rule for a new password: register and Change password. bcrypt reads only the first 72 bytes. */
const newPassword = z
  .string()
  .min(8, "At least 8 characters")
  .max(72, "At most 72 characters")
  .refine((p) => Buffer.byteLength(p, "utf8") <= 72, "This password is too long");

export const registerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.email(),
  password: newPassword,
  businessName: z.string().trim().min(1).max(200),
  gstin: z.string().trim().toUpperCase().regex(GSTIN_PATTERN, "Invalid GSTIN"),
  address: z.string().trim().min(1).max(500),
});

export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(72),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Enter your current password").max(72, "At most 72 characters"),
  newPassword,
});

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export type LoginInput = z.infer<typeof loginSchema>;
