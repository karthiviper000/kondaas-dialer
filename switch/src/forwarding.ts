/**
 * Two plain rules on top of the number cards:
 *   Leave cover:  "While X is away, X's calls go to Y" (from / until), set by an admin or X's team lead.
 *   No answer:    "If X doesn't answer in N seconds, call Y."
 * Y is either a person (rings their SIM) or a Vonage extension (rings its desk phone/app).
 */
import { addLog, db, nowIso, type Staff } from "./db";

db.exec(`CREATE TABLE IF NOT EXISTS forwards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id INTEGER NOT NULL,
  target TEXT NOT NULL,             -- s:<staff id> or x:<extension>
  starts_at TEXT NOT NULL,
  ends_at TEXT,                     -- NULL = until stopped
  state TEXT NOT NULL DEFAULT 'planned', -- planned | on | ended
  created_by TEXT, created_at TEXT, ended_at TEXT
);
CREATE TABLE IF NOT EXISTS no_answer (
  staff_id INTEGER PRIMARY KEY,
  target TEXT NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 20,
  created_by TEXT, created_at TEXT
);`);

export type Target = { key: string; name: string; type: "pstn" | "extension"; destination: string; staff: Staff | null };
type Forward = { id: number; staff_id: number; target: string; starts_at: string; ends_at: string | null; state: string; created_by: string | null };
type NoAnswer = { staff_id: number; target: string; seconds: number; created_by: string | null };

const staffById = (id: number) => db.query("SELECT * FROM staff WHERE id = ? AND active = 1").get(id) as Staff | null;

export function targetFrom(key: string): Target | null {
  const v = key.slice(2);
  if (key.startsWith("s:")) {
    const s = staffById(Number(v));
    return s?.mobile ? { key, name: s.name, type: "pstn", destination: s.mobile, staff: s } : null;
  }
  if (key.startsWith("x:") && /^\d{2,6}$/.test(v)) {
    const r = db.query("SELECT name FROM rollout WHERE extension = ?").get(v) as { name: string | null } | null;
    return { key, name: `ext ${v}${r?.name ? ` (${r.name})` : ""}`, type: "extension", destination: v, staff: null };
  }
  return null;
}
export const staffTarget = (s: Staff): Target => ({ key: `s:${s.id}`, name: s.name, type: "pstn", destination: s.mobile ?? "", staff: s });

export const activeForward = (staffId: number) => db.query("SELECT * FROM forwards WHERE staff_id = ? AND state = 'on' ORDER BY id DESC LIMIT 1").get(staffId) as Forward | null;
export const noAnswerRule = (staffId: number) => db.query("SELECT * FROM no_answer WHERE staff_id = ?").get(staffId) as NoAnswer | null;

/** Who really gets X's calls right now: follows cover of cover, never in a circle. Null if X isn't covered. */
export function coverFor(staffId: number): Target | null {
  const seen = new Set([staffId]);
  let f = activeForward(staffId), out: Target | null = null;
  while (f) {
    const t = targetFrom(f.target);
    if (!t) break;
    if (t.staff && seen.has(t.staff.id)) break;
    out = t;
    if (!t.staff) break;
    seen.add(t.staff.id);
    f = activeForward(t.staff.id);
  }
  return out;
}

function end(f: Forward, why: string, actor: string | null) {
  db.query("UPDATE forwards SET state = 'ended', ended_at = ? WHERE id = ?").run(nowIso(), f.id);
  if (f.state === "on") db.query("UPDATE staff SET status = 'available', leave_until = NULL WHERE id = ? AND status = 'on_leave'").run(f.staff_id);
  addLog("audit", `Forwarding: ${staffById(f.staff_id)?.name ?? "?"}'s calls no longer go to ${targetFrom(f.target)?.name ?? f.target} (${why})`, null, actor);
}

/** Starts planned covers and ends finished ones. Runs on every poll and after every change. */
export function forwardingTick(now = nowIso()) {
  const rows = db.query("SELECT * FROM forwards WHERE state != 'ended'").all() as Forward[];
  for (const f of rows) {
    const s = staffById(f.staff_id);
    if (!s) end(f, "person removed", null);
    else if (f.ends_at && f.ends_at <= now) end(f, "leave finished", null);
    else if (f.state === "on" && s.status === "available") end(f, `${s.name} is available again`, null);
    else if (f.state === "planned" && f.starts_at <= now) {
      db.query("UPDATE forwards SET state = 'on' WHERE id = ?").run(f.id);
      db.query("UPDATE staff SET status = 'on_leave', leave_until = ? WHERE id = ?").run(f.ends_at, s.id);
      addLog("audit", `Forwarding: ${s.name} is away, calls go to ${targetFrom(f.target)?.name ?? f.target}`, null, f.created_by);
    }
  }
}

const team = (s: Staff) => (s.team ?? "").trim().toLowerCase();
/** Admins manage everyone; team leads manage their own team and themselves. */
export const canManage = (u: Staff, s: Staff) => u.role === "admin" || (u.role === "lead" && (u.id === s.id || (s.role === "staff" && team(u) === team(s))));

function check(u: Staff, staffId: number, target: string) {
  const s = staffById(staffId);
  if (!s || s.role === "admin") throw new Error("Choose a person");
  if (!canManage(u, s)) throw new Error("Team leads can only set this for their own team");
  if (!s.extension) throw new Error(`${s.name} has no company number yet`);
  const t = targetFrom(target);
  if (!t) throw new Error("Choose who should get the calls (they need a SIM number or an extension)");
  if (t.staff?.id === s.id || (t.type === "extension" && t.destination === s.extension)) throw new Error("Choose someone else to get the calls");
  return { s, t };
}

export function startForward(u: Staff, b: { staff_id: number; target: string; starts_at?: string | null; ends_at?: string | null }) {
  const { s, t } = check(u, Number(b.staff_id), String(b.target ?? ""));
  const from = b.starts_at ? new Date(b.starts_at) : new Date();
  const until = b.ends_at ? new Date(b.ends_at) : null;
  if (isNaN(+from) || (until && isNaN(+until))) throw new Error("That date is not valid");
  if (until && (until <= from || until <= new Date())) throw new Error("The end date must be after the start");
  for (const f of db.query("SELECT * FROM forwards WHERE staff_id = ? AND state != 'ended'").all(s.id) as Forward[])
    db.query("UPDATE forwards SET state = 'ended', ended_at = ? WHERE id = ?").run(nowIso(), f.id);
  db.query("INSERT INTO forwards(staff_id, target, starts_at, ends_at, created_by, created_at) VALUES (?,?,?,?,?,?)").run(s.id, t.key, from.toISOString(), until?.toISOString() ?? null, u.username, nowIso());
  if (from > new Date()) addLog("audit", `Forwarding: planned ${s.name} → ${t.name}`, null, u.username);
  forwardingTick();
}
export function stopForward(u: Staff, id: number) {
  const f = db.query("SELECT * FROM forwards WHERE id = ? AND state != 'ended'").get(id) as Forward | null;
  if (!f) return;
  const s = staffById(f.staff_id);
  if (s && !canManage(u, s)) throw new Error("Team leads can only change this for their own team");
  end(f, "stopped", u.username);
}
export function setNoAnswer(u: Staff, b: { staff_id: number; target: string; seconds?: number }) {
  const { s, t } = check(u, Number(b.staff_id), String(b.target ?? ""));
  const secs = [10, 15, 20, 25, 30, 45].includes(Number(b.seconds)) ? Number(b.seconds) : 20;
  db.query("INSERT INTO no_answer(staff_id, target, seconds, created_by, created_at) VALUES (?,?,?,?,?) ON CONFLICT(staff_id) DO UPDATE SET target = excluded.target, seconds = excluded.seconds, created_by = excluded.created_by, created_at = excluded.created_at")
    .run(s.id, t.key, secs, u.username, nowIso());
  addLog("audit", `Forwarding: if ${s.name} doesn't answer in ${secs}s, call ${t.name}`, null, u.username);
}
export function removeNoAnswer(u: Staff, staffId: number) {
  const s = staffById(staffId);
  if (s && !canManage(u, s)) throw new Error("Team leads can only change this for their own team");
  if (db.query("DELETE FROM no_answer WHERE staff_id = ?").run(staffId).changes) addLog("audit", `Forwarding: removed the no-answer rule for ${s?.name ?? staffId}`, null, u.username);
}

export function forwardingView(u: Staff) {
  forwardingTick();
  const people = (db.query("SELECT * FROM staff WHERE active = 1 AND role != 'admin' ORDER BY name").all() as Staff[]);
  const label = (k: string) => targetFrom(k)?.name ?? "someone no longer set up";
  const mine = (id: number) => { const s = people.find((p) => p.id === id); return !!s && canManage(u, s); };
  const nm = (id: number) => people.find((p) => p.id === id)?.name ?? "?";
  const forwards = (db.query("SELECT * FROM forwards WHERE state != 'ended' ORDER BY starts_at").all() as Forward[]).map((f) => {
    const final = f.state === "on" ? coverFor(f.staff_id) : null;
    const c = final?.staff;
    return { ...f, name: nm(f.staff_id), to: label(f.target), then: final && final.key !== f.target ? final.name : null, can: mine(f.staff_id),
      warn: c && c.status !== "available" ? `${c.name} is ${c.status.replace("_", " ")} too, so nobody is covering` : null };
  });
  return {
    people: people.filter((s) => s.extension && canManage(u, s)).map((s) => ({ id: s.id, name: s.name, extension: s.extension, status: s.status })),
    targets: {
      people: people.filter((s) => s.mobile).map((s) => ({ key: `s:${s.id}`, name: s.name, extension: s.extension, status: s.status })),
      extensions: (db.query("SELECT extension, name, number FROM rollout ORDER BY CAST(extension AS INTEGER)").all() as any[]).map((x) => ({ key: `x:${x.extension}`, extension: x.extension, name: x.name, number: x.number })),
    },
    forwards,
    noAnswer: (db.query("SELECT * FROM no_answer").all() as NoAnswer[]).filter((r) => people.some((p) => p.id === r.staff_id)).map((r) => ({ ...r, name: nm(r.staff_id), to: label(r.target), can: mine(r.staff_id) })),
    uncovered: people.filter((s) => s.extension && s.status === "on_leave" && !activeForward(s.id) && canManage(u, s)).map((s) => ({ id: s.id, name: s.name })),
  };
}
