/**
 * Talking inside the company: private chats, one chat per team, announcements, and the staff list.
 * Works for everybody with an app login, also people who have no company number yet.
 * Messages stay in the switch's own database. Admins can read every chat; the app tells staff so.
 */
import { mkdirSync, existsSync, readdirSync, statfsSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { newPassword } from "./appcode";
import { hashPassword } from "./auth";
import { config } from "./config";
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
CREATE TABLE IF NOT EXISTS chat_delivered (staff_id INTEGER PRIMARY KEY, last_id INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chat_members (             -- groups people make themselves
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, staff_id INTEGER NOT NULL,
  state TEXT NOT NULL,               -- invited | member
  by_id INTEGER, at TEXT NOT NULL, since INTEGER NOT NULL DEFAULT 0, UNIQUE(chat_id, staff_id)
);
CREATE TABLE IF NOT EXISTS reactions (message_id INTEGER NOT NULL, staff_id INTEGER NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY(message_id, staff_id));
-- Photos, videos, voice and files. The file itself is only passed on: it is deleted here once every phone has it.
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY, staff_id INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL,
  size INTEGER NOT NULL, w INTEGER, h INTEGER, secs INTEGER, thumb TEXT, message_id INTEGER, story_id INTEGER, gone INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS media_got (media_id TEXT NOT NULL, staff_id INTEGER NOT NULL, PRIMARY KEY(media_id, staff_id));
CREATE TABLE IF NOT EXISTS stories (id INTEGER PRIMARY KEY AUTOINCREMENT, staff_id INTEGER NOT NULL, at TEXT NOT NULL, text TEXT NOT NULL, bg INTEGER NOT NULL DEFAULT 0, media_id TEXT);
CREATE TABLE IF NOT EXISTS story_seen (story_id INTEGER NOT NULL, staff_id INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY(story_id, staff_id));
INSERT OR IGNORE INTO chats(key, kind, name) VALUES ('news', 'news', 'Announcements');
`);
for (const sql of ["ALTER TABLE messages ADD COLUMN reply_to INTEGER", "ALTER TABLE messages ADD COLUMN media_id TEXT", "ALTER TABLE messages ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE messages ADD COLUMN sys INTEGER NOT NULL DEFAULT 0", "ALTER TABLE chats ADD COLUMN owner INTEGER", "ALTER TABLE staff ADD COLUMN about TEXT", "CREATE INDEX IF NOT EXISTS media_msg ON media(message_id)"]) try { db.exec(sql); } catch { /* already there */ }

export class ChatError extends Error { constructor(public status: number, message: string) { super(message); } }
type Chat = { id: number; key: string; kind: "news" | "team" | "dm" | "group"; name: string | null; a: number | null; b: number | null; owner: number | null };
type Msg = { id: number; chat_id: number; staff_id: number; at: string; text: string; team: string | null; reply_to: number | null; media_id: string | null; deleted: number; sys: number };
const key = (t: unknown) => String(t ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const boss = (u: Staff) => u.role !== "staff";
const ONLINE_MS = 150_000;

/** Which messages (m) of which chats (c) this person is part of. Admins get their own chats here too, not everybody's. */
const mine = (u: Staff) => ({
  sql: "((c.kind = 'dm' AND ? IN (c.a, c.b)) OR (c.kind = 'team' AND c.key = ?) OR (c.kind = 'group' AND EXISTS (SELECT 1 FROM chat_members g WHERE g.chat_id = c.id AND g.staff_id = ? AND g.state = 'member' AND m.id > g.since)) OR (c.kind = 'news' AND (m.team IS NULL OR m.staff_id = ? OR m.team = ? OR ? = 'admin')))",
  args: [u.id, `team:${key(u.team)}`, u.id, u.id, key(u.team), u.role] as (string | number)[],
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

const inGroup = (chat: number, staff: number) => !!db.query("SELECT 1 FROM chat_members WHERE chat_id = ? AND staff_id = ? AND state = 'member'").get(chat, staff);
const isMine = (u: Staff, c: Chat) => c.kind === "news" || (c.kind === "dm" ? c.a === u.id || c.b === u.id : c.kind === "group" ? inGroup(c.id, u.id) : c.key === `team:${key(u.team)}`);
/** Everybody in a chat (for an announcement: whoever it is for). */
function membersOf(c: Chat, team?: string | null): number[] {
  if (c.kind === "dm") return [c.a!, c.b!];
  if (c.kind === "group") return (db.query("SELECT staff_id id FROM chat_members WHERE chat_id = ? AND state = 'member'").all(c.id) as { id: number }[]).map((x) => x.id);
  const all = db.query("SELECT id, team, role FROM staff WHERE active = 1").all() as Staff[];
  return all.filter((s) => (c.kind === "news" ? !team || key(s.team) === team || s.role === "admin" : c.key === `team:${key(s.team)}`)).map((s) => s.id);
}

function chatFor(u: Staff, id: number, canRead = false): Chat {
  const c = db.query("SELECT * FROM chats WHERE id = ?").get(id) as Chat | null;
  const own = c && isMine(u, c);
  if (!c || !(own || (u.role === "admin" && (canRead || c.kind === "team")))) throw new ChatError(404, "That chat isn't yours");
  return c;
}
const nameOf = (id: number | null) => (db.query("SELECT name FROM staff WHERE id = ?").get(id) as { name: string } | null)?.name ?? "Someone who left";

// ---------- the staff list ----------
/** Everybody with a login. Own mobile numbers are never sent, only whether the person can be called. */
export function colleagues(u: Staff) {
  const seen = new Map((db.query("SELECT staff_id, last_seen FROM app_presence").all() as any[]).map((p) => [p.staff_id, p.last_seen]));
  return (db.query("SELECT * FROM staff WHERE active = 1 AND id != ? ORDER BY name COLLATE NOCASE").all(u.id) as Staff[]).map((s) => ({
    id: s.id, name: s.name, team: s.team, role: s.role, status: s.status, number: s.vonage_number, about: (s as any).about ?? null, seen: seen.get(s.id) ?? null,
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
const short = (m: Msg) => (m.deleted ? "Message deleted" : m.text || (m.media_id ? LABEL[(db.query("SELECT kind FROM media WHERE id = ?").get(m.media_id) as any)?.kind] ?? "File" : ""));
const LABEL: Record<string, string> = { image: "📷 Photo", video: "🎬 Video", audio: "🎤 Voice message", file: "📎 File" };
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
    return { id: c.id, kind: c.kind, with: other, name: other != null ? nameOf(other) : c.name, unread: n.get(c.id) ?? 0, last: m && { at: m.at, text: short(m).slice(0, 120), mine: m.staff_id === u.id, sys: !!m.sys, from: nameOf(m.staff_id), state: m.staff_id === u.id && !m.sys ? stateOf(m, c) : null } };
  }).sort((a, b) => Number(b.kind === "news") - Number(a.kind === "news") || String(b.last?.at ?? "").localeCompare(String(a.last?.at ?? "")));
}
/** Groups this person was invited to and hasn't answered. */
export const invites = (u: Staff) => (db.query("SELECT g.id, g.chat_id chat, g.at, g.by_id, c.name FROM chat_members g JOIN chats c ON c.id = g.chat_id WHERE g.staff_id = ? AND g.state = 'invited' ORDER BY g.id DESC").all(u.id) as any[]).map((g) => ({ id: g.id, chat: g.chat, at: g.at, name: g.name, by: nameOf(g.by_id), people: membersOf({ id: g.chat, kind: "group" } as Chat).length }));
function unreadByChat(u: Staff): Map<number, number> {
  const w = mine(u);
  return new Map((db.query(
    `SELECT c.id, COUNT(*) n FROM messages m JOIN chats c ON c.id = m.chat_id LEFT JOIN chat_reads r ON r.chat_id = c.id AND r.staff_id = ?
     WHERE ${w.sql} AND m.staff_id != ? AND m.sys = 0 AND m.deleted = 0 AND m.id > COALESCE(r.last_id, 0) AND datetime(m.at) >= datetime((SELECT created_at FROM staff WHERE id = ?)) GROUP BY c.id`,
  ).all(u.id, ...w.args, u.id, u.id) as { id: number; n: number }[]).map((r) => [r.id, r.n]));
}

/** One tick: on the switch. Two: on their phone. Read: opened by everyone it was for. */
type State = "sent" | "delivered" | "read";
function receipts(c: Chat, team?: string | null) {
  const ids = membersOf(c, team), marks = JSON.stringify(ids);
  const get = (sql: string, ...a: any[]) => new Map((db.query(sql).all(...a) as { staff_id: number; last_id: number }[]).map((x) => [x.staff_id, x.last_id]));
  return { ids, read: get("SELECT staff_id, last_id FROM chat_reads WHERE chat_id = ? AND staff_id IN (SELECT value FROM json_each(?))", c.id, marks), got: get("SELECT staff_id, last_id FROM chat_delivered WHERE staff_id IN (SELECT value FROM json_each(?))", marks) };
}
function stateOf(m: Msg, c: Chat, r = receipts(c, m.team)): State {
  const others = r.ids.filter((x) => x !== m.staff_id);
  if (!others.length) return "sent";
  if (others.every((x) => (r.read.get(x) ?? 0) >= m.id)) return "read";
  return others.every((x) => Math.max(r.read.get(x) ?? 0, r.got.get(x) ?? 0) >= m.id) ? "delivered" : "sent";
}
export function messageInfo(u: Staff, id: number) {
  const m = db.query("SELECT * FROM messages WHERE id = ? AND staff_id = ?").get(id, u.id) as Msg | null;
  if (!m) throw new ChatError(404, "You can only see this for your own messages");
  const c = chatFor(u, m.chat_id), r = receipts(c, m.team);
  return { people: r.ids.filter((x) => x !== u.id).map((x) => ({ name: nameOf(x), state: (r.read.get(x) ?? 0) >= id ? "read" : (r.got.get(x) ?? 0) >= id ? "delivered" : "sent" })).sort((a, b) => a.state === b.state ? a.name.localeCompare(b.name) : ["read", "delivered", "sent"].indexOf(a.state) - ["read", "delivered", "sent"].indexOf(b.state)) };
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
  const own = !asAdmin || isMine(u, c);
  const filter = asAdmin || u.role === "admin" ? { sql: "1", args: [] } : w;
  const rows = (db.query(
    `SELECT m.* FROM messages m JOIN chats c ON c.id = m.chat_id WHERE m.chat_id = ? AND ${filter.sql} AND m.id < ? AND m.id > ? ORDER BY m.id ${q.after ? "ASC LIMIT 300" : "DESC LIMIT 60"}`,
  ).all(id, ...filter.args, q.before || Number.MAX_SAFE_INTEGER, q.after || 0) as Msg[]).sort((x, y) => x.id - y.id);
  const top = rows.at(-1)?.id;
  const before = own && top ? (db.query("SELECT last_id FROM chat_reads WHERE chat_id = ? AND staff_id = ?").get(id, u.id) as any)?.last_id ?? 0 : 0;
  if (own && top) db.query("INSERT INTO chat_reads(chat_id, staff_id, last_id) VALUES (?,?,?) ON CONFLICT DO UPDATE SET last_id = MAX(last_id, excluded.last_id)").run(id, u.id, top);
  const other = c.kind === "dm" ? (c.a === u.id ? c.b : c.a) : null;
  // Whoever wrote what was read just now sees their ticks change.
  if (own && top && top > before) bump(new Set(rows.filter((m) => m.id > before && m.staff_id !== u.id).map((m) => m.staff_id)));
  const names = new Map<number, string>();
  const who = (n: number) => names.get(n) ?? (names.set(n, nameOf(n)), names.get(n)!);
  return {
    id, kind: c.kind, with: other, name: c.kind !== "dm" ? c.name : own ? who(other!) : `${who(c.a!)} and ${who(c.b!)}`,
    canWrite: c.kind === "news" ? boss(u) : c.kind === "team" || own, owner: c.kind === "group" ? c.owner === u.id : false, people: c.kind === "dm" ? 2 : membersOf(c).length,
    messages: shape(u, c, rows, who),
  };
}
function shape(u: Staff, c: Chat, rows: Msg[], who: (n: number) => string) {
  if (!rows.length) return [];
  const ids = JSON.stringify(rows.map((m) => m.id)), rc = new Map<string, ReturnType<typeof receipts>>();
  const react = new Map<number, Map<string, { n: number; mine: boolean }>>();
  for (const x of db.query("SELECT * FROM reactions WHERE message_id IN (SELECT value FROM json_each(?))").all(ids) as any[]) {
    const m = react.get(x.message_id) ?? react.set(x.message_id, new Map()).get(x.message_id)!, e = m.get(x.emoji) ?? { n: 0, mine: false };
    m.set(x.emoji, { n: e.n + 1, mine: e.mine || x.staff_id === u.id });
  }
  return rows.map((m) => {
    const q = m.reply_to ? (db.query("SELECT * FROM messages WHERE id = ? AND chat_id = ?").get(m.reply_to, c.id) as Msg | null) : null, own = m.staff_id === u.id;
    const k = m.team ?? ""; if (own && !rc.has(k)) rc.set(k, receipts(c, m.team));
    return {
      id: m.id, at: m.at, text: m.deleted ? "" : m.text, mine: own, from: who(m.staff_id), team: m.team, sys: !!m.sys, deleted: !!m.deleted,
      state: own ? stateOf(m, c, rc.get(k)) : null, reply: q ? { id: q.id, from: who(q.staff_id), text: short(q).slice(0, 140) } : null,
      media: m.media_id && !m.deleted ? mediaView(m.media_id) : null, reactions: [...(react.get(m.id) ?? new Map())].map(([e, v]: any) => ({ e, ...v })),
    };
  });
}

const sent = new Map<number, number[]>();
export function send(u: Staff, id: number, raw: unknown, nonce?: unknown, team?: unknown, more: { media?: unknown; reply?: unknown } = {}) {
  const c = chatFor(u, id), text = String(raw ?? "").replace(/\r\n/g, "\n").trim();
  const file = more.media ? (db.query("SELECT * FROM media WHERE id = ? AND staff_id = ? AND message_id IS NULL AND story_id IS NULL").get(String(more.media), u.id) as Media | null) : null;
  if (c.kind === "news" && !boss(u)) throw new ChatError(403, "Only team leads and IT can post announcements");
  const now = Date.now(), recent = (sent.get(u.id) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 40) throw new ChatError(429, "Too many messages at once. Wait a minute");
  sent.set(u.id, [...recent, now]);
  const n = nonce ? String(nonce).slice(0, 60) : null;
  const old = n ? (db.query("SELECT id FROM messages WHERE staff_id = ? AND nonce = ?").get(u.id, n) as { id: number } | null) : null;
  if (old) return { id: old.id }; // the phone sent it again after a bad connection
  if (more.media && !file) throw new ChatError(400, "That file didn't arrive. Send it again");
  if (!text && !file) throw new ChatError(400, "Write a message first");
  if (text.length > 4000) throw new ChatError(400, "That message is too long. Keep it under 4,000 characters");
  const reply = more.reply ? (db.query("SELECT id FROM messages WHERE id = ? AND chat_id = ?").get(Number(more.reply), id) as { id: number } | null)?.id ?? null : null;
  const to = c.kind === "news" && key(team) ? key(team) : null;
  const r = db.query("INSERT INTO messages(chat_id, staff_id, at, text, team, nonce, reply_to, media_id) VALUES (?,?,?,?,?,?,?,?)").run(id, u.id, nowIso(), text, to, n, reply, file?.id ?? null);
  if (file) db.query("UPDATE media SET message_id = ? WHERE id = ?").run(Number(r.lastInsertRowid), file.id);
  if (c.kind === "news") addLog("audit", `Announcement to ${to ? `team ${team}` : "everyone"}`, null, u.username);
  bump(membersOf(c, to));
  return { id: Number(r.lastInsertRowid) };
}

/** A grey line in a chat, such as "Ravi joined". */
function note(c: number, by: number, text: string) {
  db.query("INSERT INTO messages(chat_id, staff_id, at, text, sys) VALUES (?,?,?,?,1)").run(c, by, nowIso(), text);
}
const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\p{Regional_Indicator}){1,12}$/u;
function visible(u: Staff, id: number): { m: Msg; c: Chat } {
  const w = mine(u), m = db.query(`SELECT m.* FROM messages m JOIN chats c ON c.id = m.chat_id WHERE m.id = ? AND ${w.sql}`).get(id, ...w.args) as Msg | null;
  if (!m) throw new ChatError(404, "That message isn't in your chats");
  return { m, c: chatFor(u, m.chat_id) };
}
export function react(u: Staff, id: number, emoji: unknown) {
  const { m, c } = visible(u, id), e = String(emoji ?? "").trim();
  if (e && (!EMOJI.test(e) || /^[\d#*]+$/.test(e))) throw new ChatError(400, "Choose an emoji");
  if (!e) db.query("DELETE FROM reactions WHERE message_id = ? AND staff_id = ?").run(id, u.id);
  else db.query("INSERT INTO reactions(message_id, staff_id, emoji) VALUES (?,?,?) ON CONFLICT DO UPDATE SET emoji = excluded.emoji").run(id, u.id, e);
  bump(membersOf(c, m.team));
  return { ok: true };
}
export function removeMessage(u: Staff, id: number) {
  const { m, c } = visible(u, id);
  if (m.staff_id !== u.id || m.sys) throw new ChatError(403, "You can only delete your own messages");
  db.query("UPDATE messages SET deleted = 1, text = '' WHERE id = ?").run(id);
  db.query("DELETE FROM reactions WHERE message_id = ?").run(id);
  if (m.media_id) drop(m.media_id, true);
  bump(membersOf(c, m.team));
  return { ok: true };
}

// ---------- groups ----------
const people = (ids: unknown, not: number) => [...new Set((Array.isArray(ids) ? ids : []).map(Number))].filter((x) => x && x !== not && db.query("SELECT 1 FROM staff WHERE id = ? AND active = 1").get(x)).slice(0, 250);
export function makeGroup(u: Staff, b: { name?: unknown; ids?: unknown }) {
  const name = String(b.name ?? "").trim().replace(/\s+/g, " ").slice(0, 50), ids = people(b.ids, u.id);
  if (!name) throw new ChatError(400, "Give the group a name");
  if (!ids.length) throw new ChatError(400, "Choose at least one person");
  const id = Number(db.query("INSERT INTO chats(key, kind, name, owner) VALUES (?, 'group', ?, ?)").run(`group:${crypto.randomUUID()}`, name, u.id).lastInsertRowid);
  db.query("INSERT INTO chat_members(chat_id, staff_id, state, by_id, at) VALUES (?,?,'member',?,?)").run(id, u.id, u.id, nowIso());
  note(id, u.id, `${u.name} created the group`);
  invite(u, id, ids);
  return { id };
}
function groupFor(u: Staff, id: number, owner = false): Chat {
  const c = chatFor(u, id);
  if (c.kind !== "group") throw new ChatError(400, "That isn't a group");
  if (owner && c.owner !== u.id) throw new ChatError(403, "Only the person who runs the group can do that");
  return c;
}
export function invite(u: Staff, id: number, ids: unknown) {
  const c = groupFor(u, id), list = people(ids, u.id).filter((x) => !db.query("SELECT 1 FROM chat_members WHERE chat_id = ? AND staff_id = ?").get(id, x));
  for (const x of list) db.query("INSERT INTO chat_members(chat_id, staff_id, state, by_id, at) VALUES (?,?,'invited',?,?)").run(id, x, u.id, nowIso());
  if (list.length) note(id, u.id, `${u.name} invited ${list.length > 3 ? `${list.length} people` : list.map(nameOf).join(", ")}`);
  bump([...list, ...membersOf(c)]);
  return { invited: list.length };
}
export function answerInvite(u: Staff, id: number, yes: boolean) {
  const g = db.query("SELECT * FROM chat_members WHERE chat_id = ? AND staff_id = ? AND state = 'invited'").get(id, u.id) as any;
  if (!g) throw new ChatError(404, "That invitation is no longer open");
  if (!yes) db.query("DELETE FROM chat_members WHERE id = ?").run(g.id);
  else {
    const top = (db.query("SELECT MAX(id) n FROM messages").get() as { n: number | null }).n ?? 0; // earlier messages stay with the earlier members
    db.query("UPDATE chat_members SET state = 'member', since = ? WHERE id = ?").run(top, g.id);
    note(id, u.id, `${u.name} joined`);
  }
  bump([u.id, ...membersOf({ id, kind: "group" } as Chat)]);
  return { ok: true };
}
export function groupInfo(u: Staff, id: number) {
  const c = groupFor(u, id);
  return { id, name: c.name, owner: c.owner === u.id, people: (db.query("SELECT * FROM chat_members WHERE chat_id = ?").all(id) as any[]).map((g) => ({ id: g.staff_id, name: nameOf(g.staff_id), state: g.state, owner: g.staff_id === c.owner, me: g.staff_id === u.id })).sort((a, b) => Number(b.owner) - Number(a.owner) || a.state.localeCompare(b.state) * -1 || a.name.localeCompare(b.name)) };
}
export function leaveGroup(u: Staff, id: number, other?: number) {
  const c = groupFor(u, id, !!other && other !== u.id), who = other || u.id, was = membersOf(c);
  if (!db.query("SELECT 1 FROM chat_members WHERE chat_id = ? AND staff_id = ?").get(id, who)) throw new ChatError(404, "That person isn't in the group");
  db.query("DELETE FROM chat_members WHERE chat_id = ? AND staff_id = ?").run(id, who);
  note(id, u.id, who === u.id ? `${u.name} left` : `${u.name} removed ${nameOf(who)}`);
  if (who === c.owner) { // the longest member runs it from now on
    const next = db.query("SELECT staff_id FROM chat_members WHERE chat_id = ? AND state = 'member' ORDER BY id LIMIT 1").get(id) as { staff_id: number } | null;
    db.query("UPDATE chats SET owner = ? WHERE id = ?").run(next?.staff_id ?? null, id);
    if (!next) db.query("DELETE FROM chat_members WHERE chat_id = ?").run(id);
  }
  bump([...was, who]);
  return { ok: true };
}
export function renameGroup(u: Staff, id: number, raw: unknown) {
  const c = groupFor(u, id, true), name = String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, 50);
  if (!name) throw new ChatError(400, "Give the group a name");
  db.query("UPDATE chats SET name = ? WHERE id = ?").run(name, id);
  note(id, u.id, `${u.name} named the group ${name}`); bump(membersOf(c));
  return { ok: true };
}
export function setAbout(u: Staff, raw: unknown) {
  const t = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  db.query("UPDATE staff SET about = ? WHERE id = ?").run(t || null, u.id);
  return { about: t || null };
}

// ---------- photos, videos, voice messages and files: passed on, not kept ----------
type Media = { id: string; staff_id: number; at: string; kind: string; name: string; mime: string; size: number; w: number | null; h: number | null; secs: number | null; thumb: string | null; message_id: number | null; story_id: number | null; gone: number };
const DIR = path.join(config.dataDir, "chat-media");
mkdirSync(DIR, { recursive: true });
export const MAX_FILE = 25 * 1024 * 1024;
const MAX_ALL = 1024 ** 3, KEEP_MS = 7 * 86_400_000, STORY_MS = 86_400_000;
const fileOf = (id: string) => path.join(DIR, id);
const INLINE: Record<string, string> = { "image/jpeg": "image", "image/png": "image", "image/webp": "image", "image/gif": "image", "video/mp4": "video", "video/3gpp": "video", "video/webm": "video", "audio/mp4": "audio", "audio/mpeg": "audio", "audio/aac": "audio", "audio/ogg": "audio", "audio/webm": "audio", "audio/3gpp": "audio" };
const RISKY = /\.(exe|bat|cmd|com|scr|msi|ps1|vbs|vbe|js|jse|wsf|hta|jar|apk|lnk|reg|dll)$/i;
function drop(id: string, all = false) {
  try { if (existsSync(fileOf(id))) unlinkSync(fileOf(id)); } catch { return; }
  db.query(`UPDATE media SET gone = 1${all ? ", thumb = NULL" : ""} WHERE id = ?`).run(id);
}
const mediaView = (id: string) => {
  const m = db.query("SELECT * FROM media WHERE id = ?").get(id) as Media | null;
  return m && { id: m.id, kind: m.kind, name: m.name, mime: m.mime, size: m.size, w: m.w, h: m.h, secs: m.secs, thumb: m.thumb, here: !m.gone };
};
export async function upload(u: Staff, req: Request, q: URLSearchParams) {
  const name = (q.get("name") ?? "file").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(-120) || "file", mime = (q.get("mime") ?? "").toLowerCase().split(";")[0]!.trim();
  if (RISKY.test(name)) throw new ChatError(400, "Programs and scripts can't be sent in chat");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_FILE) throw new ChatError(413, "That file is too big. The limit is 25 MB");
  const used = (db.query("SELECT COALESCE(SUM(size), 0) n FROM media WHERE gone = 0").get() as { n: number }).n;
  let free = Infinity; try { const f = statfsSync(DIR); free = f.bavail * f.bsize; } catch { /* unknown */ }
  if (used > MAX_ALL || free < 1024 ** 3) { addLog("warn", "Chat media refused: the switch PC is low on disk space"); throw new ChatError(507, "The office PC is out of space for media. Tell IT"); }
  const data = new Uint8Array(await req.arrayBuffer());
  if (!data.length) throw new ChatError(400, "The file is empty");
  if (data.length > MAX_FILE) throw new ChatError(413, "That file is too big. The limit is 25 MB");
  const id = crypto.randomUUID(), int = (k: string) => Math.min(100000, Math.max(0, Math.round(Number(q.get(k)) || 0))) || null;
  await Bun.write(fileOf(id), data);
  db.query("INSERT INTO media(id, staff_id, at, kind, name, mime, size, w, h, secs) VALUES (?,?,?,?,?,?,?,?,?,?)").run(id, u.id, nowIso(), INLINE[mime] ?? "file", name, INLINE[mime] ? mime : "application/octet-stream", data.length, int("w"), int("h"), int("secs"));
  return { id };
}
/** A tiny preview, kept with the message so the chat still makes sense after the file is gone. */
export function setThumb(u: Staff, id: string, raw: unknown) {
  const t = String(raw ?? "");
  if (t.length > 24_000 || !/^[A-Za-z0-9+/=]*$/.test(t)) throw new ChatError(400, "Preview is not valid");
  db.query("UPDATE media SET thumb = ? WHERE id = ? AND staff_id = ? AND message_id IS NULL AND story_id IS NULL").run(t || null, id, u.id);
  return { ok: true };
}
function mediaFor(u: Staff, id: string): Media {
  const m = db.query("SELECT * FROM media WHERE id = ?").get(id) as Media | null;
  if (!m) throw new ChatError(404, "That file isn't in your chats");
  if (m.staff_id !== u.id && u.role !== "admin") {
    if (m.message_id) visible(u, m.message_id);
    else if (!m.story_id || !db.query("SELECT 1 FROM stories WHERE id = ? AND at > ?").get(m.story_id, new Date(Date.now() - STORY_MS).toISOString())) throw new ChatError(404, "That file isn't in your chats");
  }
  return m;
}
export function download(u: Staff, id: string): Response {
  const m = mediaFor(u, id);
  if (m.gone || !existsSync(fileOf(id))) throw new ChatError(410, "This is no longer on the switch. Ask the sender to send it again");
  return new Response(Bun.file(fileOf(id)), { headers: { "Content-Type": m.mime, "Content-Disposition": `${m.kind === "file" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(m.name)}`, "Cache-Control": "no-store", "Content-Security-Policy": "sandbox; default-src 'none'" } });
}
/** A phone saved the file. When everyone it was for has it, it is removed from the switch. */
export function gotMedia(u: Staff, id: string) {
  const m = mediaFor(u, id);
  db.query("INSERT OR IGNORE INTO media_got(media_id, staff_id) VALUES (?,?)").run(id, u.id);
  if (m.message_id && !m.gone) {
    const x = db.query("SELECT * FROM messages WHERE id = ?").get(m.message_id) as Msg, c = db.query("SELECT * FROM chats WHERE id = ?").get(x.chat_id) as Chat;
    const got = new Set((db.query("SELECT staff_id FROM media_got WHERE media_id = ?").all(id) as { staff_id: number }[]).map((g) => g.staff_id));
    if (membersOf(c, x.team).every((p) => p === m.staff_id || got.has(p))) drop(id);
  }
  return { ok: true };
}
export function tidyMedia(now = Date.now()) {
  const iso = (ms: number) => new Date(now - ms).toISOString();
  for (const m of db.query("SELECT id FROM media WHERE gone = 0 AND ((message_id IS NULL AND story_id IS NULL AND at < ?) OR (message_id IS NOT NULL AND at < ?) OR (story_id IS NOT NULL AND at < ?))").all(iso(3600_000), iso(KEEP_MS), iso(STORY_MS)) as { id: string }[]) drop(m.id);
  db.query("DELETE FROM story_seen WHERE story_id IN (SELECT id FROM stories WHERE at < ?)").run(iso(STORY_MS));
  db.query("DELETE FROM media WHERE story_id IN (SELECT id FROM stories WHERE at < ?) AND gone = 1").run(iso(STORY_MS));
  db.query("DELETE FROM stories WHERE at < ?").run(iso(STORY_MS));
  for (const f of readdirSync(DIR)) if (!db.query("SELECT 1 FROM media WHERE id = ? AND gone = 0").get(f) && now - statSync(fileOf(f)).mtimeMs > 3600_000) try { unlinkSync(fileOf(f)); } catch { /* next time */ }
}
setInterval(() => { try { tidyMedia(); } catch (e) { addLog("warn", `Chat media clean-up: ${e}`); } }, 600_000).unref?.();

// ---------- stories: a photo, a video or a write-up, for one day ----------
export function addStory(u: Staff, b: { text?: unknown; bg?: unknown; media?: unknown }) {
  const text = String(b.text ?? "").trim().slice(0, 1500);
  const m = b.media ? (db.query("SELECT * FROM media WHERE id = ? AND staff_id = ? AND message_id IS NULL AND story_id IS NULL").get(String(b.media), u.id) as Media | null) : null;
  if (b.media && (!m || !["image", "video"].includes(m.kind))) throw new ChatError(400, "Choose a photo or a video");
  if (!text && !m) throw new ChatError(400, "Write something or add a photo");
  if ((db.query("SELECT COUNT(*) n FROM stories WHERE staff_id = ? AND at > ?").get(u.id, new Date(Date.now() - STORY_MS).toISOString()) as { n: number }).n >= 20) throw new ChatError(429, "That's 20 stories today. Delete one first");
  const id = Number(db.query("INSERT INTO stories(staff_id, at, text, bg, media_id) VALUES (?,?,?,?,?)").run(u.id, nowIso(), text, Math.min(7, Math.max(0, Number(b.bg) || 0)), m?.id ?? null).lastInsertRowid);
  if (m) db.query("UPDATE media SET story_id = ? WHERE id = ?").run(id, m.id);
  return { id };
}
export function listStories(u: Staff) {
  const rows = db.query("SELECT t.*, EXISTS (SELECT 1 FROM story_seen v WHERE v.story_id = t.id AND v.staff_id = ?) seen FROM stories t JOIN staff s ON s.id = t.staff_id WHERE t.at > ? AND s.active = 1 ORDER BY t.id").all(u.id, new Date(Date.now() - STORY_MS).toISOString()) as any[];
  const by = new Map<number, any>();
  for (const x of rows) {
    const g = by.get(x.staff_id) ?? by.set(x.staff_id, { staff: x.staff_id, name: nameOf(x.staff_id), mine: x.staff_id === u.id, items: [] }).get(x.staff_id);
    g.items.push({ id: x.id, at: x.at, text: x.text, bg: x.bg, seen: !!x.seen || g.mine, media: x.media_id ? mediaView(x.media_id) : null, ...(g.mine ? { viewers: (db.query("SELECT staff_id FROM story_seen WHERE story_id = ? ORDER BY at DESC").all(x.id) as { staff_id: number }[]).map((v) => nameOf(v.staff_id)) } : {}) });
  }
  return [...by.values()].sort((a, b) => Number(b.mine) - Number(a.mine) || Number(a.items.every((i: any) => i.seen)) - Number(b.items.every((i: any) => i.seen)) || b.items.at(-1).id - a.items.at(-1).id);
}
export function seeStory(u: Staff, id: number) {
  const s = db.query("SELECT staff_id FROM stories WHERE id = ?").get(id) as { staff_id: number } | null;
  if (s && s.staff_id !== u.id) db.query("INSERT OR IGNORE INTO story_seen(story_id, staff_id, at) VALUES (?,?,?)").run(id, u.id, nowIso());
  return { ok: true };
}
export function removeStory(u: Staff, id: number) {
  const s = db.query("SELECT * FROM stories WHERE id = ?").get(id) as any;
  if (!s || (s.staff_id !== u.id && u.role !== "admin")) throw new ChatError(404, "That story isn't yours");
  if (s.media_id) { drop(s.media_id, true); db.query("DELETE FROM media WHERE id = ?").run(s.media_id); }
  db.query("DELETE FROM stories WHERE id = ?").run(id); db.query("DELETE FROM story_seen WHERE story_id = ?").run(id);
  if (s.staff_id !== u.id) addLog("audit", `Removed a story of ${nameOf(s.staff_id)}`, null, u.username);
  return { ok: true };
}

// ---------- telling phones that something changed ----------
let counter = Date.now();              // keeps growing over restarts
const first = counter;
const changed = new Map<number, number>(); // person -> when something of theirs last changed
const waiting = new Map<() => void, number>();
function bump(ids: Iterable<number>) {
  const set = new Set(ids); if (!set.size) return;
  counter = Math.max(counter + 1, Date.now());
  for (const id of set) changed.set(id, counter);
  for (const [f, id] of [...waiting]) if (set.has(id)) f();
}
const newest = (u: Staff, since: number) => {
  const w = mine(u);
  return db.query(`SELECT m.*, c.kind, c.name cname FROM messages m JOIN chats c ON c.id = m.chat_id WHERE ${w.sql} AND m.id > ? ORDER BY m.id DESC LIMIT 20`).all(...w.args, since) as (Msg & { kind: string; cname: string | null })[];
};
// ---------- who is calling ----------
/**
 * When the switch moves a customer's call to a person's SIM, their phone shows the company number: Vonage decides
 * that and offers no way to show the customer. So the phone's app is told who it is, just before it rings.
 */
export type Incoming = { id: number; callId: string; line: string; number: string | null; name: string | null; colleague: boolean; at: string };
const incoming = new Map<number, Incoming>();
const RING_MS = 90_000;
export function setIncoming(staffId: number, callId: string, line: string, caller: string | null, name?: string) {
  const digits = String(caller ?? "").replace(/\D/g, ""), mate = name ? name : digits.length >= 10 ? privateNames().get(last10(digits)) : undefined; // a colleague's own number stays private
  const c = !mate && caller ? (db.query("SELECT name FROM customers WHERE phone = ? AND name IS NOT NULL AND name != ''").get(toE164(caller) ?? caller) as { name: string } | null) : null;
  clearIncoming(callId, staffId);
  counter = Math.max(counter + 1, Date.now());
  incoming.set(staffId, { id: counter, callId, line, number: mate ? null : digits ? caller : null, name: mate ?? c?.name ?? null, colleague: !!mate, at: nowIso() });
  for (const [f, id] of [...waiting]) if (id === staffId) f();
}
/** The call ended, or rings somebody else now. */
export function clearIncoming(callId: string, except?: number) {
  for (const [id, x] of incoming) if (x.callId === callId && id !== except) incoming.delete(id);
}
export function incomingFor(u: Staff): Incoming | null {
  const x = incoming.get(u.id);
  return x && Date.now() - new Date(x.at).getTime() < RING_MS ? x : null;
}

/** Answers as soon as there is a message newer than `since`, or (with `rev`) anything else changed; else after `ms`. */
export async function wait(u: Staff, since: number, ms: number, rev = 0, inv = 0, call = Infinity) {
  const end = Date.now() + ms, mark = () => changed.get(u.id) ?? first;
  const look = () => ({ rows: newest(u, since), asks: invites(u).filter((x) => x.id > inv) });
  let r = look();
  const enough = () => r.rows.some((m) => m.staff_id !== u.id || rev) || r.asks.length > 0 || (rev > 0 && mark() > rev) || (incomingFor(u)?.id ?? 0) > call;
  while (!enough() && Date.now() < end && waiting.size < 3000) {
    const woke = await new Promise<boolean>((done) => {
      const f = () => { clearTimeout(t); waiting.delete(f); done(true); };
      const t = setTimeout(() => { waiting.delete(f); done(false); }, end - Date.now());
      waiting.set(f, u.id);
    });
    if (!woke) break;
    r = look();
  }
  const last = Math.max(since, r.rows[0]?.id ?? 0);
  // It is on their phone now: two ticks for whoever wrote it.
  const had = (db.query("SELECT last_id FROM chat_delivered WHERE staff_id = ?").get(u.id) as any)?.last_id ?? 0;
  if (last > had) {
    db.query("INSERT INTO chat_delivered(staff_id, last_id) VALUES (?,?) ON CONFLICT DO UPDATE SET last_id = excluded.last_id").run(u.id, last);
    bump(r.rows.filter((m) => m.id > had && m.staff_id !== u.id).map((m) => m.staff_id));
  }
  const unread = unreadByChat(u);
  return {
    call: incomingFor(u), last, rev: mark(), inv: Math.max(inv, ...r.asks.map((x) => x.id)), unread: [...unread.values()].reduce((a, b) => a + b, 0) + invites(u).length,
    // For notifications: only what others wrote and this person has not read.
    news: [
      ...r.asks.map((x) => ({ chat: 0, kind: "invite", title: `${x.by} invites you to a group`, text: x.name as string, name: "" })),
      ...r.rows.filter((m) => m.staff_id !== u.id && !m.sys && !m.deleted && unread.has(m.chat_id)).slice(0, 8).map((m) => ({ chat: m.chat_id, kind: m.kind, name: m.kind === "dm" ? nameOf(m.staff_id) : m.cname!, title: m.kind === "dm" ? nameOf(m.staff_id) : `${m.cname}: ${nameOf(m.staff_id)}`, text: short(m).slice(0, 200) })),
    ],
  };
}

// ---------- admin ----------
export function allChats() {
  return (db.query("SELECT c.*, MAX(m.id) mid, COUNT(*) n FROM chats c JOIN messages m ON m.chat_id = c.id GROUP BY c.id ORDER BY mid DESC LIMIT 500").all() as (Chat & { mid: number; n: number })[]).map((c) => {
    const m = db.query("SELECT * FROM messages WHERE id = ?").get(c.mid) as Msg;
    return { id: c.id, kind: c.kind, count: c.n, name: c.kind === "dm" ? `${nameOf(c.a)} and ${nameOf(c.b)}` : c.name, last: { at: m.at, text: short(m).slice(0, 120), from: nameOf(m.staff_id) } };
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
