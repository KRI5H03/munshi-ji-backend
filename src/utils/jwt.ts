import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

const TOKEN_TTL = "7d";
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `version` is the user's token_version: after a password change, tokens with an older one are refused. */
export function signToken(userId: string, version: number): string {
  if (!UUID_PATTERN.test(userId)) {
    throw new Error(`signToken: invalid userId.`);
  }
  return jwt.sign({ sub: userId, ver: version }, env.JWT_SECRET, {
    expiresIn: TOKEN_TTL,
    algorithm: "HS256",
  });
}

export function verifyToken(token: string): { userId: string; version: number } {
  const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ["HS256"] });
  if (
    !(
      typeof payload === "object" &&
      typeof payload.sub === "string" &&
      UUID_PATTERN.test(payload.sub)
    )
  ) {
    throw new Error(`verifyToken: token payload is invalid.`);
  }
  // Tokens made before this number existed count as version 0, so nobody is logged out by the update.
  const version: unknown = payload.ver ?? 0;
  if (typeof version !== "number") throw new Error(`verifyToken: token payload is invalid.`);
  return { userId: payload.sub, version };
}
