import { integer, uuid, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  // Every login token carries this number. Changing the password adds 1, so older tokens stop working.
  tokenVersion: integer("token_version").notNull().default(0),
  // Wrong tries of "current password" on Change password (see auth.service).
  passwordTries: integer("password_tries").notNull().default(0),
  passwordTriedAt: timestamp("password_tried_at", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
