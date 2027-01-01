/**
 * The office PC app (Kondaas Desk): who is ringing at a person's extension right now, moving that call to their
 * mobile or to a colleague, and the SIP details that let the PC answer with a headset. IT enters those once here.
 */
import { privateNames } from "./chat";
import { addLog, db, nowIso, type Staff } from "./db";
import { last10, mask, toE164 } from "./phone";
import { open, seal } from "./secret";
import type { LiveCall } from "./vonage";

db.exec(`
CREATE TABLE IF NOT EXISTS desk_sip (extension TEXT PRIMARY KEY, username TEXT NOT NULL, auth TEXT, secret TEXT NOT NULL, updated_at TEXT NOT NULL);
`);
export class DeskError extends Error { constructor(public status: number, message: string) { super(message); } }

export type DeskCall = { id: string; state: "ringing" | "talking"; number: string | null; name: string | null; colleague: boolean; line: string; since: string };
type Line = { extension: string; name: string | null; number: string | null };
const RINGING = /ringing|initializing|queued|alerting/i, ENDED = /disconnect|ended|completed|terminated|failed/i;

const now = new Map<string, DeskCall[]>();   // extension -> its calls
const revs = new Map<string, number>();
const since = new Map<string, string>();     // call -> first seen
const waiting = new Map<() => void, string>();
let counter = Date.now();
const first = counter;

/** After every look at the live calls. `where` tells when the switch itself sent a call somewhere else. */
export function deskUpdate(calls: LiveCall[], where: (id: string) => { type: string; destination: string } | null) {
  const lines = db.query("SELECT extension, name, number FROM rollout").all() as Line[];
  const byExt = new Map(lines.map((l) => [l.extension, l])), byNum = new Map(lines.filter((l) => l.number).map((l) => [last10(l.number!), l]));
  const find = (v: unknown) => { const s = String(v ?? "").trim(); return byExt.get(s) ?? (last10(s).length === 10 ? byNum.get(last10(s)) : undefined); };
  const sims = privateNames(), owner = new Map((db.query("SELECT extension, mobile FROM staff WHERE active = 1 AND mobile IS NOT NULL AND extension IS NOT NULL").all() as Staff[]).map((s) => [last10(s.mobile!), s.extension]));
  const next = new Map<string, DeskCall[]>(), ids = new Set<string>();
  for (const c of calls) {
    const status = String(c.status ?? ""); ids.add(c.call_id);
    if (/outbound/i.test(String(c.direction)) || ENDED.test(status)) continue;
    const sent = where(c.call_id);
    if (sent?.type === "pstn") continue; // rings on somebody's mobile now
    const to = (sent && byExt.get(sent.destination)) ?? find(c.to_number) ?? find((c as any).extension);
    if (!to) continue;
    const from = String(c.from_number ?? ""), k = last10(from);
    if (k.length === 10 && owner.get(k) === to.extension) continue; // their own phone calling in from our app; it moves on in a second
    const mate = find(from), sim = k.length === 10 ? sims.get(k) : undefined, colleague = !!(mate || sim);
    const phone = toE164(from), cust = !colleague && phone ? (db.query("SELECT name FROM customers WHERE phone = ? AND name IS NOT NULL AND name != ''").get(phone) as { name: string } | null) : null;
    if (!since.has(c.call_id)) since.set(c.call_id, nowIso());
    const d: DeskCall = { id: c.call_id, state: RINGING.test(status) ? "ringing" : "talking", number: sim ? null : mate ? mate.extension : phone ?? (from || null), name: sim ?? mate?.name ?? cust?.name ?? null, colleague, line: to.number ?? to.extension, since: since.get(c.call_id)! };
    next.set(to.extension, [...(next.get(to.extension) ?? []), d]);
  }
  for (const id of since.keys()) if (!ids.has(id)) since.delete(id);
  for (const ext of new Set([...now.keys(), ...next.keys()])) {
    if (JSON.stringify(now.get(ext) ?? []) === JSON.stringify(next.get(ext) ?? [])) continue;
    counter = Math.max(counter + 1, Date.now()); revs.set(ext, counter);
    if (next.has(ext)) now.set(ext, next.get(ext)!); else now.delete(ext);
    for (const [f, e] of [...waiting]) if (e === ext) f();
  }
}
const need = (u: Staff) => { if (!u.extension) throw new DeskError(403, "You don't have a company extension yet. Ask IT"); return u.extension; };

/** Answers at once when something changed since `rev`, else after `ms`. */
export async function deskWait(u: Staff, rev: number, ms: number) {
  const ext = need(u), mark = () => revs.get(ext) ?? first;
  if (rev >= mark() && ms > 0 && waiting.size < 3000)
    await new Promise<void>((done) => {
      const f = () => { clearTimeout(t); waiting.delete(f); done(); };
      const t = setTimeout(f, ms);
      waiting.set(f, ext);
    });
  return { rev: mark(), calls: now.get(ext) ?? [] };
}
/** The call, if it is at this person's extension now. Nobody can move somebody else's call. */
export function deskCall(u: Staff, id: string): DeskCall {
  const c = (now.get(need(u)) ?? []).find((x) => x.id === id);
  if (!c) throw new DeskError(404, "That call is no longer at your extension");
  return c;
}
/** Everybody this person can send a call to. */
export const deskPeople = (u: Staff) => (db.query("SELECT extension, COALESCE(name, 'Extension ' || extension) name, team FROM rollout WHERE number IS NOT NULL AND extension != ? ORDER BY name COLLATE NOCASE").all(u.extension ?? "") as { extension: string; name: string; team: string | null }[]);

// ---------- SIP details ----------
export type SipServer = { server: string; port: number; transport: "udp" | "tcp" | "tls"; proxy: string; domain: string };
const readServer = (): SipServer | null => { const r = db.query("SELECT v FROM kv WHERE k = 'sip'").get() as { v: string } | null; return r ? (JSON.parse(r.v) as SipServer) : null; };
const HOST = /^[a-z0-9]([a-z0-9.-]{0,250}[a-z0-9])?$/i;
export function setSip(b: any, actor: string) {
  const s = (v: unknown) => String(v ?? "").trim();
  const server = s(b.server), proxy = s(b.proxy), domain = s(b.domain), transport = s(b.transport).toLowerCase() || "udp", port = Number(b.port) || (transport === "tls" ? 5061 : 5060);
  if (!server) { db.query("DELETE FROM kv WHERE k = 'sip'").run(); addLog("audit", "PC headset calling: SIP server removed", null, actor); }
  else {
    if (!HOST.test(server) || (domain && !HOST.test(domain)) || (proxy && !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(proxy))) throw new DeskError(400, "Enter the server as a name or an address, such as sip.example.com");
    if (!["udp", "tcp", "tls"].includes(transport) || port < 1 || port > 65535) throw new DeskError(400, "Check the port and the connection type");
    db.query("INSERT INTO kv(k, v) VALUES ('sip', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(JSON.stringify({ server, port, transport, proxy, domain }));
  }
  const skipped: string[] = []; let saved = 0;
  for (const line of s(b.lines).split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
    const p = line.split(/[,;\t]/).map((x) => x.trim()), [ext, user, pass, auth] = p;
    if (!ext || !user || !pass || !db.query("SELECT 1 FROM rollout WHERE extension = ?").get(ext)) { skipped.push(`${ext || "?"}: ${!user || !pass ? "needs extension, username, password" : "no such extension"}`); continue; }
    db.query("INSERT INTO desk_sip(extension, username, auth, secret, updated_at) VALUES (?,?,?,?,?) ON CONFLICT(extension) DO UPDATE SET username = excluded.username, auth = excluded.auth, secret = excluded.secret, updated_at = excluded.updated_at").run(ext, user, auth || null, seal(pass), nowIso());
    saved++;
  }
  for (const ext of Array.isArray(b.remove) ? b.remove : []) db.query("DELETE FROM desk_sip WHERE extension = ?").run(String(ext));
  addLog("audit", `PC headset calling: settings saved${saved ? `, details for ${saved} extensions` : ""}`, null, actor);
  return { ...sipState(), saved, skipped };
}
/** For IT: never the passwords. */
export const sipState = () => ({ server: readServer(), lines: db.query("SELECT d.extension, d.username, d.updated_at, r.name FROM desk_sip d LEFT JOIN rollout r ON r.extension = d.extension ORDER BY d.extension").all() });
/** For the person's own PC app. */
export function deskSetup(u: Staff) {
  const ext = need(u), srv = readServer(), l = db.query("SELECT * FROM desk_sip WHERE extension = ?").get(ext) as { username: string; auth: string | null; secret: string } | null;
  return { extension: ext, number: u.vonage_number, name: u.name, mobile: !!u.mobile, sip: srv && l ? { ...srv, username: l.username, auth: l.auth || l.username, password: open(l.secret) } : null };
}
export const logMove = (u: Staff, c: DeskCall, to: string, how: string) => addLog("switch", `${u.name} sent a call from ${c.colleague ? c.name : mask(c.number)} to ${to} (${how})`, { callId: c.id }, u.username);
