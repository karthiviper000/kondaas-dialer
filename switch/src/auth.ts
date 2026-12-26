/** Usernames, passwords and session tokens for the dashboard and the Android app. */
import { randomBytes } from "node:crypto";
import { db, type Staff } from "./db";

export const hashPassword = (p: string) => Bun.password.hash(p);
export const verifyPassword = (p: string, h: string) => Bun.password.verify(p, h).catch(() => false);

const DAYS = { dashboard: 1, app: 180 } as const;
export type Kind = keyof typeof DAYS;

export function createSession(staffId: number, kind: Kind): string {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + DAYS[kind] * 86_400_000).toISOString();
  db.query("INSERT INTO sessions(token, staff_id, kind, expires_at) VALUES (?,?,?,?)").run(token, staffId, kind, expires);
  db.query("DELETE FROM sessions WHERE expires_at < ?").run(new Date().toISOString());
  return token;
}

export function sessionUser(req: Request): (Staff & { kind: Kind }) | null {
  const h = req.headers.get("authorization") ?? "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : new URL(req.url).searchParams.get("token");
  if (!token) return null;
  const row = db
    .query("SELECT s.*, x.kind FROM sessions x JOIN staff s ON s.id = x.staff_id WHERE x.token = ? AND x.expires_at > ? AND s.active = 1")
    .get(token, new Date().toISOString()) as (Staff & { kind: Kind }) | null;
  // A phone in use stays signed in: push the end date out, at most once a month.
  if (row?.kind === "app") {
    const now = Date.now();
    db.query("UPDATE sessions SET expires_at = ? WHERE token = ? AND expires_at < ?").run(new Date(now + DAYS.app * 86_400_000).toISOString(), token, new Date(now + (DAYS.app - 30) * 86_400_000).toISOString());
  }
  return row;
}

export function dropSession(req: Request) {
  const h = req.headers.get("authorization") ?? "";
  if (h.startsWith("Bearer ")) db.query("DELETE FROM sessions WHERE token = ?").run(h.slice(7));
}

export const publicStaff = (s: Staff) => {
  const { password_hash: _ignored, ...rest } = s;
  return rest;
};
