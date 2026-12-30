/**
 * Talking inside the company: private chats, one chat per team, announcements, and the staff list.
 * Works for everybody with an app login, also people who have no company number yet.
 * Messages stay in the switch's own database. Admins can read every chat; the app tells staff so.
 */
import { newPassword } from "./appcode";
import { hashPassword } from "./auth";
import { addLog, db, nowIso, type Staff } from "./db";
import { last10, toE164 } from "./phone";
import { seal } from "./secret";

db.exec(`
CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,          -- news | team:<name> | dm:<low id>:<high id>
  kind TEXT NOT NULL,                -- news | team | dm
  name TEXT, a INTEGER, b INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL, staff_id INTEGER NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL,
  team TEXT,                         -- announcements: only for this team (empty = everyone)
  nonce TEXT, UNIQUE(staff_id, nonce)
);
CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);
CREATE TABLE IF NOT EXISTS chat_reads (chat_id INTEGER NOT NULL, staff_id INTEGER NOT NULL, last_id INTEGER NOT NULL, PRIMARY KEY(chat_id, staff_id));
INSERT OR IGNORE INTO chats(key, kind, name) VALUES ('news', 'news', 'Announcements');
`);

export class ChatError extends Error { constructor(public status: number, message: string) { super(message); } }
type Chat = { id: number; key: string; kind: "news" | "team" | "dm"; name: string | null; a: number | null; b: number | null };
type Msg = { id: number; chat_id: number; staff_id: number; at: string; text: string; team: string | null };
const key = (t: unknown) => String(t ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const boss = (u: Staff) => u.role !== "staff";
const ONLINE_MS = 150_000;

/** Which messages (m) of which chats (c) this person is part of. Admins get their own chats here too, not everybody's. */
const mine = (u: Staff) => ({
  sql: "((c.kind = 'dm' AND ? IN (c.a, c.b)) OR (c.kind = 'team' AND c.key = ?) OR (c.kind = 'news' AND (m.team IS NULL OR m.staff_id = ? OR m.team = ? OR ? = 'admin')))",
  args: [u.id, `team:${key(u.team)}`, u.id, key(u.team), u.role] as (string | number)[],
});
function teamChat(team: string): Chat {
  db.query("INSERT OR IGNORE INTO chats(key, kind, name) VALUES (?, 'team', ?)").run(`team:${key(team)}`, team.trim());
  return db.query("SELECT * FROM chats WHERE key = ?").get(`team:${key(team)}`) as Chat;
}
export function renameTeamChat(was: string, name: string) {
  if (!key(was) || !key(name)) return;
  db.query("UPDATE OR IGNORE chats SET key = ?, name = ? WHERE key = ?").run(`team:${key(name)}`, name.trim(), `team:${key(was)}`);
  db.query("UPDATE messages SET team = ? WHERE team = ?").run(key(name), key(was));
}
export const teamList = () => {
  const out = new Map<string, string>();
  for (const r of db.query("SELECT DISTINCT team FROM staff WHERE active = 1 AND team IS NOT NULL UNION SELECT DISTINCT team FROM rollout WHERE team IS NOT NULL").all() as { team: string }[]) if (key(r.team) && !out.has(key(r.team))) out.set(key(r.team), r.team.trim());
  return [...out.values()].sort((a, b) => a.localeCompare(b));
};

function chatFor(u: Staff, id: number, canRead = false): Chat {
  const c = db.query("SELECT * FROM chats WHERE id = ?").get(id) as Chat | null;
  const own = c && (c.kind === "news" || (c.kind === "dm" ? c.a === u.id || c.b === u.id : c.key === `team:${key(u.team)}`));
  if (!c || !(own || (u.role === "admin" && (canRead || c.kind === "team")))) throw new ChatError(404, "That chat isn't yours");
  return c;
}
const nameOf = (id: number | null) => (db.query("SELECT name FROM staff WHERE id = ?").get(id) as { name: string } | null)?.name ?? "Someone who left";

// ---------- the staff list ----------
/** Everybody with a login. Own mobile numbers are never sent, only whether the person can be called. */
export function colleagues(u: Staff) {
  const seen = new Map((db.query("SELECT staff_id, last_seen FROM app_presence").all() as any[]).map((p) => [p.staff_id, p.last_seen]));
  return (db.query("SELECT * FROM staff WHERE active = 1 AND id != ? ORDER BY name COLLATE NOCASE").all(u.id) as Staff[]).map((s) => ({
    id: s.id, name: s.name, team: s.team, role: s.role, status: s.status, number: s.vonage_number,
    online: Date.now() - new Date(seen.get(s.id) ?? 0).getTime() < ONLINE_MS,
    // With a company number: through the switch. Without: a normal call to the colleague's company number.
    call: u.vonage_number ? (s.mobile || s.vonage_number ? "switch" : null) : s.vonage_number ? "phone" : null,
  }));
}
/** Where a call to a colleague goes: their own SIM if they registered it, else their company number. */
export function colleagueNumber(id: number): { name: string; number: string } {
  const s = db.query("SELECT * FROM staff WHERE id = ? AND active = 1").get(id) as Staff | null;
  if (!s) throw new Error("That person isn't in the staff list");
  const number = s.mobile || s.vonage_number;
  if (!number) throw new Error(`${s.name} has no number yet. Send a chat message instead`);
  return { name: s.name, number };
}
/** Own SIM number -> name, so a colleague's private number is never shown to other staff. */
export function privateNames(): Map<string, string> {
  return new Map((db.query("SELECT name, mobile FROM staff WHERE mobile IS NOT NULL").all() as Staff[]).map((s) => [last10(s.mobile!), s.name]));
}

// ---------- chats ----------
export function listChats(u: Staff) {
  if (key(u.team)) teamChat(u.team!);
  const w = mine(u);
  const last = db.query(`SELECT c.*, MAX(m.id) mid FROM chats c JOIN messages m ON m.chat_id = c.id WHERE ${w.sql} GROUP BY c.id`).all(...w.args) as (Chat & { mid: number })[];
  const have = new Set(last.map((c) => c.id));
  const empty = (db.query("SELECT * FROM chats WHERE key IN ('news', ?)").all(`team:${key(u.team)}`) as Chat[]).filter((c) => !have.has(c.id));
  const n = unreadByChat(u);
  return [...last, ...empty.map((c) => ({ ...c, mid: 0 }))].map((c) => {
    const m = c.mid ? (db.query("SELECT * FROM messages WHERE id = ?").get(c.mid) as Msg) : null;
    const other = c.kind === "dm" ? (c.a === u.id ? c.b : c.a) : null;
    return { id: c.id, kind: c.kind, with: other, name: other != null ? nameOf(other) : c.name, unread: n.get(c.id) ?? 0, last: m && { at: m.at, text: m.text.slice(0, 120), mine: m.staff_id === u.id, from: nameOf(m.staff_id) } };
  }).sort((a, b) => Number(b.kind === "news") - Number(a.kind === "news") || String(b.last?.at ?? "").localeCompare(String(a.last?.at ?? "")));
}
function unreadByChat(u: Staff): Map<number, number> {
  const w = mine(u);
  return new Map((db.query(
    `SELECT c.id, COUNT(*) n FROM messages m JOIN chats c ON c.id = m.chat_id LEFT JOIN chat_reads r ON r.chat_id = c.id AND r.staff_id = ?
     WHERE ${w.sql} AND m.staff_id != ? AND m.id > COALESCE(r.last_id, 0) AND datetime(m.at) >= datetime((SELECT created_at FROM staff WHERE id = ?)) GROUP BY c.id`,
  ).all(u.id, ...w.args, u.id, u.id) as { id: number; n: number }[]).map((r) => [r.id, r.n]));
}

export function openDm(u: Staff, otherId: number): number {
  const o = db.query("SELECT id FROM staff WHERE id = ? AND active = 1").get(otherId) as { id: number } | null;
  if (!o || o.id === u.id) throw new ChatError(404, "That person isn't in the staff list");
  const a = Math.min(u.id, o.id), b = Math.max(u.id, o.id);
  db.query("INSERT OR IGNORE INTO chats(key, kind, a, b) VALUES (?, 'dm', ?, ?)").run(`dm:${a}:${b}`, a, b);
  return (db.query("SELECT id FROM chats WHERE key = ?").get(`dm:${a}:${b}`) as { id: number }).id;
}

/** Messages, oldest first: the newest 60, the 60 before `before`, or everything after `after`. Marks them read for members. */
export function readChat(u: Staff, id: number, q: { before?: number; after?: number }, asAdmin = false) {
  const c = chatFor(u, id, asAdmin), w = mine(u);
  const own = !asAdmin || c.kind === "news" || c.a === u.id || c.b === u.id || c.key === `team:${key(u.team)}`;
  const filter = asAdmin || u.role === "admin" ? { sql: "1", args: [] } : w;
  const rows = (db.query(
    `SELECT m.* FROM messages m JOIN chats c ON c.id = m.chat_id WHERE m.chat_id = ? AND ${filter.sql} AND m.id < ? AND m.id > ? ORDER BY m.id ${q.after ? "ASC LIMIT 300" : "DESC LIMIT 60"}`,
  ).all(id, ...filter.args, q.before || Number.MAX_SAFE_INTEGER, q.after || 0) as Msg[]).sort((x, y) => x.id - y.id);
  const top = rows.at(-1)?.id;
  if (own && top) db.query("INSERT INTO chat_reads(chat_id, staff_id, last_id) VALUES (?,?,?) ON CONFLICT DO UPDATE SET last_id = MAX(last_id, excluded.last_id)").run(id, u.id, top);
  const other = c.kind === "dm" ? (c.a === u.id ? c.b : c.a) : null;
  const names = new Map<number, string>();
  const who = (n: number) => names.get(n) ?? (names.set(n, nameOf(n)), names.get(n)!);
  return {
    id, kind: c.kind, with: other, name: c.kind !== "dm" ? c.name : own ? who(other!) : `${who(c.a!)} and ${who(c.b!)}`,
    canWrite: c.kind === "news" ? boss(u) : c.kind === "team" || own,
    seen: other != null && own ? (db.query("SELECT last_id FROM chat_reads WHERE chat_id = ? AND staff_id = ?").get(id, other) as any)?.last_id ?? 0 : 0,
    messages: rows.map((m) => ({ id: m.id, at: m.at, text: m.text, mine: m.staff_id === u.id, from: who(m.staff_id), team: m.team })),
  };
}

const sent = new Map<number, number[]>();
export function send(u: Staff, id: number, raw: unknown, nonce?: unknown, team?: unknown) {
  const c = chatFor(u, id), text = String(raw ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) throw new ChatError(400, "Write a message first");
  if (text.length > 2000) throw new ChatError(400, "That message is too long. Keep it under 2,000 characters");
  if (c.kind === "news" && !boss(u)) throw new ChatError(403, "Only team leads and IT can post announcements");
  const now = Date.now(), recent = (sent.get(u.id) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 40) throw new ChatError(429, "Too many messages at once. Wait a minute");
  sent.set(u.id, [...recent, now]);
  const n = nonce ? String(nonce).slice(0, 60) : null;
  const old = n ? (db.query("SELECT id FROM messages WHERE staff_id = ? AND nonce = ?").get(u.id, n) as { id: number } | null) : null;
  if (old) return { id: old.id }; // the phone sent it again after a bad connection
  const to = c.kind === "news" && key(team) ? key(team) : null;
  const r = db.query("INSERT INTO messages(chat_id, staff_id, at, text, team, nonce) VALUES (?,?,?,?,?,?)").run(id, u.id, nowIso(), text, to, n);
  if (c.kind === "news") addLog("audit", `Announcement to ${to ? `team ${team}` : "everyone"}`, null, u.username);
  for (const w of [...waiting]) w();
  return { id: Number(r.lastInsertRowid) };
}

// ---------- telling phones about new messages ----------
const waiting = new Set<() => void>();
const newest = (u: Staff, since: number) => {
  const w = mine(u);
  return db.query(`SELECT m.*, c.kind, c.name cname FROM messages m JOIN chats c ON c.id = m.chat_id WHERE ${w.sql} AND m.id > ? ORDER BY m.id DESC LIMIT 20`).all(...w.args, since) as (Msg & { kind: string; cname: string | null })[];
};
/** Answers as soon as there is something newer than `since`, or after `ms`. */
export async function wait(u: Staff, since: number, ms: number) {
  let rows = newest(u, since);
  if (!rows.length && ms > 0 && waiting.size < 2000) {
    const end = Date.now() + ms;
    while (!rows.length && Date.now() < end) {
      const woke = await new Promise<boolean>((done) => {
        const f = () => { clearTimeout(t); waiting.delete(f); done(true); };
        const t = setTimeout(() => { waiting.delete(f); done(false); }, end - Date.now());
        waiting.add(f);
      });
      if (!woke) break;
      rows = newest(u, since);
    }
  }
  const unread = unreadByChat(u);
  return {
    last: Math.max(since, rows[0]?.id ?? 0), unread: [...unread.values()].reduce((a, b) => a + b, 0),
    // For notifications: only what others wrote and this person has not read.
    news: rows.filter((m) => m.staff_id !== u.id && unread.has(m.chat_id)).slice(0, 5).map((m) => ({ chat: m.chat_id, title: m.kind === "dm" ? nameOf(m.staff_id) : `${m.cname}: ${nameOf(m.staff_id)}`, text: m.text.slice(0, 200) })),
  };
}

// ---------- admin ----------
export function allChats() {
  return (db.query("SELECT c.*, MAX(m.id) mid, COUNT(*) n FROM chats c JOIN messages m ON m.chat_id = c.id GROUP BY c.id ORDER BY mid DESC LIMIT 500").all() as (Chat & { mid: number; n: number })[]).map((c) => {
    const m = db.query("SELECT * FROM messages WHERE id = ?").get(c.mid) as Msg;
    return { id: c.id, kind: c.kind, count: c.n, name: c.kind === "dm" ? `${nameOf(c.a)} and ${nameOf(c.b)}` : c.name, last: { at: m.at, text: m.text.slice(0, 120), from: nameOf(m.staff_id) } };
  });
}

/** Add many people at once: one per line, "Name" or "Name, mobile" (pasting two Excel columns works too). */
export async function addPeople(b: { text?: unknown; team?: unknown }, actor: string) {
  const team = String(b.team ?? "").trim().slice(0, 40) || null;
  const lines = String(b.text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new ChatError(400, "Paste at least one name");
  if (lines.length > 300) throw new ChatError(400, "Add at most 300 people at a time");
  const squash = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
  const known = new Map((db.query("SELECT name FROM staff").all() as { name: string }[]).map((s) => [squash(s.name), "is already in the staff list"]));
  for (const r of db.query("SELECT name, extension FROM rollout WHERE name IS NOT NULL").all() as any[]) if (!known.has(squash(r.name))) known.set(squash(r.name), `has company number ext ${r.extension}: use App login on the Rollout page`);
  const names = new Set((db.query("SELECT username FROM staff").all() as { username: string }[]).map((s) => s.username));
  const phones = new Set([...privateNames().keys()]);
  const added: { name: string; username: string; password: string }[] = [], skipped: { line: string; why: string }[] = [];
  const make: { name: string; username: string; password: string; mobile: string | null }[] = [];
  for (const line of lines) {
    const m = /^(.*?)[\s,;\t]*(\+?\d[\d\s-]{8,15})?$/.exec(line), name = (m?.[1] ?? line).replace(/[,;\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
    const mobile = m?.[2] ? toE164(m[2]) : null, id = squash(name);
    if (!id || /^\d+$/.test(id)) { skipped.push({ line, why: "no name on this line" }); continue; }
    if (known.has(id)) { skipped.push({ line: name, why: known.get(id)! }); continue; }
    if (m?.[2] && !/^\+91[6-9]\d{9}$/.test(mobile ?? "")) { skipped.push({ line: name, why: "the mobile number is not valid" }); continue; }
    if (mobile && phones.has(last10(mobile))) { skipped.push({ line: name, why: "that mobile number belongs to someone else" }); continue; }
    const base = (name.toLowerCase().normalize("NFKD").match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 1)[0]?.slice(0, 14) || "staff";
    let username = base, i = 2;
    while (names.has(username)) username = `${base}${i++}`;
    names.add(username); known.set(id, "is on this list twice"); if (mobile) phones.add(last10(mobile));
    make.push({ name, username, password: newPassword(), mobile });
  }
  for (let i = 0; i < make.length; i += 8) {
    const part = make.slice(i, i + 8), hashes = await Promise.all(part.map((p) => hashPassword(p.password)));
    part.forEach((p, j) => {
      try {
        db.query("INSERT INTO staff(name, username, password_hash, role, team, mobile, status) VALUES (?,?,?,'staff',?,?,'available')").run(p.name, p.username, hashes[j]!, team, seal(p.mobile));
        added.push({ name: p.name, username: p.username, password: p.password });
      } catch { skipped.push({ line: p.name, why: "could not be added; try again" }); }
    });
  }
  addLog("audit", `Added ${added.length} people without a company number${team ? ` to team ${team}` : ""}`, null, actor);
  return { added, skipped };
}
