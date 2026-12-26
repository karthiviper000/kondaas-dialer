/** SQLite database (one file in the data folder). */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { config } from "./config";
import { isSealed, keyFile, keyIsNew, open, seal } from "./secret";

mkdirSync(config.dataDir, { recursive: true });
export const db = new Database(path.join(config.dataDir, "switch.db"), { create: true });
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;");

// Staff mobile numbers are stored encrypted. Everything read from the staff table comes back readable here,
// so the rest of the switch works with normal numbers. Writing must go through seal().
const rawQuery = db.query.bind(db) as (sql: string) => any;
const clear = (row: any) => {
  if (row) for (const k in row) if (isSealed(row[k])) row[k] = open(row[k]);
  return row;
};
(db as any).query = (sql: string) => {
  const q = rawQuery(sql);
  if (!/\bstaff\b/i.test(sql)) return q;
  return { get: (...a: any[]) => clear(q.get(...a)), all: (...a: any[]) => q.all(...a).map(clear), run: (...a: any[]) => q.run(...a) };
};

db.exec(`
CREATE TABLE IF NOT EXISTS staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff',            -- admin | lead | staff
  team TEXT,
  extension TEXT,                                -- Vonage extension, e.g. 464
  vonage_number TEXT,                            -- their virtual number (caller ID), E.164
  mobile TEXT UNIQUE,                            -- personal SIM the calls go to, E.164
  status TEXT NOT NULL DEFAULT 'available',      -- available | busy | on_leave | offline
  leave_until TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                            -- dashboard | app
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  match_number TEXT NOT NULL UNIQUE,             -- company virtual number (or extension) whose calls we switch
  strategy TEXT NOT NULL DEFAULT 'in_turn',      -- in_turn | least_busy | sticky_then_in_turn | owner_first
  team TEXT,                                     -- only staff in this team (empty = everyone)
  owner_staff_id INTEGER REFERENCES staff(id),   -- for owner_first: the number's own staff member
  ring_seconds INTEGER NOT NULL DEFAULT 20,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  fallback_type TEXT NOT NULL DEFAULT 'none',    -- none | extension | pstn
  fallback_target TEXT,
  office_hours TEXT,                             -- JSON {"mon":["09:30","18:30"],...}; empty = always
  enabled INTEGER NOT NULL DEFAULT 1,
  rr_pointer INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vonage_call_id TEXT NOT NULL UNIQUE,
  direction TEXT NOT NULL,                       -- inbound | outbound
  company_number TEXT,
  customer_number TEXT,
  staff_id INTEGER REFERENCES staff(id),
  rule_id INTEGER REFERENCES rules(id),
  started_at TEXT NOT NULL,
  answered_at TEXT,
  ended_at TEXT,
  duration_s INTEGER,
  result TEXT,                                   -- answered | missed | failed | in_progress
  source TEXT NOT NULL,                          -- switch | callback | dial_through | recording
  attempts TEXT,                                 -- JSON list of staff ids tried
  returned_at TEXT
);
CREATE INDEX IF NOT EXISTS calls_started ON calls(started_at);
CREATE INDEX IF NOT EXISTS calls_customer ON calls(customer_number, started_at);
CREATE TABLE IF NOT EXISTS recordings (
  id TEXT PRIMARY KEY,                           -- Vonage recording id
  vonage_call_id TEXT,
  direction TEXT,
  caller TEXT,
  dialled TEXT,
  extension TEXT,
  started_at TEXT,
  duration_s INTEGER,
  size_bytes INTEGER,
  sharepoint_url TEXT,
  sharepoint_item_id TEXT,
  zoho_record_id TEXT,
  sync_attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  synced_at TEXT
);
CREATE INDEX IF NOT EXISTS rec_started ON recordings(started_at);
CREATE TABLE IF NOT EXISTS customers (
  phone TEXT PRIMARY KEY,                        -- E.164
  name TEXT,
  zoho_module TEXT,
  zoho_id TEXT,
  last_staff_id INTEGER REFERENCES staff(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  level TEXT NOT NULL,                           -- info | warn | error | switch | audit
  actor TEXT,
  message TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS log_at ON log(at);
CREATE TABLE IF NOT EXISTS rollout (
  extension TEXT PRIMARY KEY,                    -- Vonage extension, e.g. 464
  name TEXT,                                     -- Vonage user on that extension
  login TEXT,
  number TEXT,                                   -- company number (DID) on the extension, E.164
  staff_id INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  stage TEXT NOT NULL DEFAULT 'not_started',     -- not_started | sim_added | app_ready | outbound_ok | inbound_ok | live | paused
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'vonage',         -- vonage | manual
  updated_at TEXT,
  updated_by TEXT
);
`);

export function addLog(level: string, message: string, detail?: unknown, actor?: string | null) {
  db.query("INSERT INTO log(level, actor, message, detail) VALUES (?,?,?,?)").run(
    level,
    actor ?? null,
    message,
    detail === undefined ? null : JSON.stringify(detail),
  );
  if (level !== "audit") console.log(`[${new Date().toLocaleTimeString()}] ${level.toUpperCase()} ${message}`);
}

/** Encrypt numbers saved by earlier versions, and clear the readable copies out of the file. */
function sealOldNumbers() {
  const rows = rawQuery("SELECT id, name, mobile FROM staff WHERE mobile IS NOT NULL").all() as { id: number; name: string; mobile: string }[];
  const lost = rows.filter((r) => open(r.mobile) === null);
  if (lost.length) addLog("error", `${lost.length} staff mobile number(s) can't be read${keyIsNew ? `: ${keyFile} was missing and a new key was made. Put the old file back` : ` with ${keyFile}`}, or have them register again: ${lost.map((r) => r.name).join(", ")}`);
  const plain = rows.filter((r) => !isSealed(r.mobile));
  if (!plain.length) return;
  const up = rawQuery("UPDATE staff SET mobile = ? WHERE id = ?");
  db.transaction(() => plain.forEach((r) => up.run(seal(r.mobile), r.id)))();
  db.exec("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);");
  addLog("audit", `Encrypted ${plain.length} staff mobile number(s) in the database`);
}
/** For going back to a version older than 4.4: dialer-switch.exe --unlock-numbers */
export function unlockNumbers(): number {
  const rows = (rawQuery("SELECT id, mobile FROM staff WHERE mobile IS NOT NULL").all() as { id: number; mobile: string }[]).filter((r) => isSealed(r.mobile) && open(r.mobile));
  for (const r of rows) rawQuery("UPDATE staff SET mobile = ? WHERE id = ?").run(open(r.mobile), r.id);
  return rows.length;
}
if (!process.argv.includes("--unlock-numbers")) sealOldNumbers();

export type Staff = {
  id: number;
  name: string;
  username: string;
  password_hash: string;
  role: "admin" | "lead" | "staff";
  team: string | null;
  extension: string | null;
  vonage_number: string | null;
  mobile: string | null;
  status: "available" | "busy" | "on_leave" | "offline";
  leave_until: string | null;
  active: number;
  mobile_from?: string | null;
  mobile_ok_at?: string | null;
  own_history?: number; // may open "My calls" on the web
};

export type Rule = {
  id: number;
  name: string;
  match_number: string;
  strategy: "ordered" | "in_turn" | "least_busy" | "sticky_then_in_turn" | "owner_first";
  team: string | null;
  owner_staff_id: number | null;
  ring_seconds: number;
  max_attempts: number;
  fallback_type: "none" | "extension" | "pstn";
  fallback_target: string | null;
  office_hours: string | null;
  enabled: number;
  rr_pointer: number;
  when_mode?: "desk_first" | "away" | "always";
  desk_seconds?: number;
};

export const nowIso = () => new Date().toISOString();
