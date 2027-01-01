import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import app from "../../src/app.js";
import { db } from "../../src/db/connection.js";
import { userBusinesses, users } from "../../src/db/schema/index.js";
import { signToken } from "../../src/utils/jwt.js";

/** The app on a free port, called as a given user of a given firm. */
export async function startHttp() {
  const server: Server = app.listen(0);
  await new Promise((ok) => server.once("listening", ok));
  const { port } = server.address() as AddressInfo;
  return {
    stop: () => new Promise((ok) => server.close(ok)),
    async call(who: { userId: string; businessId: string } | null, method: string, path: string, body?: unknown) {
      const res = await fetch(`http://localhost:${port}/api${path}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(who ? { Authorization: `Bearer ${signToken(who.userId, 0)}`, "X-Business-Id": who.businessId } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : null };
    },
  };
}

/** Links a user to a firm; with no user given, makes a new one. */
export async function join(businessId: string, role: "owner" | "staff", userId?: string) {
  if (!userId) {
    const [u] = await db.insert(users).values({ name: "Test", email: `${crypto.randomUUID()}@http.local`, passwordHash: "x" }).returning();
    userId = u!.id;
  }
  await db.delete(userBusinesses).where(eq(userBusinesses.userId, userId));
  await db.insert(userBusinesses).values({ userId, businessId, role });
  return { userId, businessId };
}
