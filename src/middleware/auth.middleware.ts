import type { NextFunction, Request, Response } from "express";
import { eq } from "drizzle-orm";
import { db } from "../db/connection.js";
import { users } from "../db/schema/index.js";
import { AppError } from "../utils/AppError.js";
import { verifyToken } from "../utils/jwt.js";

export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!(header && header.startsWith("Bearer "))) {
    throw new AppError(401, "UNAUTHENTICATED", "Login required.");
  }
  const token = header.slice(7);
  let claims: ReturnType<typeof verifyToken>;
  try {
    claims = verifyToken(token);
  } catch {
    throw new AppError(401, "UNAUTHENTICATED", "Invalid or expired token.");
  }
  // A token from before the last password change is no longer good, on any device.
  const [user] = await db
    .select({ tokenVersion: users.tokenVersion, deletedAt: users.deletedAt })
    .from(users)
    .where(eq(users.id, claims.userId))
    .limit(1);
  if (!user || user.deletedAt || user.tokenVersion !== claims.version) {
    throw new AppError(401, "UNAUTHENTICATED", "Please log in again.");
  }
  req.userId = claims.userId;

  next();
}
