/**
 * Calls and recordings as one list. Each call shows once, with all of its recordings, and belongs to a
 * line (the Vonage extension it went through) so it can be shown to the person who has that extension.
 */
import { db, type Staff } from "./db";
import { last10 } from "./phone";
import "./routing";

for (const sql of [
  "ALTER TABLE calls ADD COLUMN line TEXT",                                  // extension the call went through
  "ALTER TABLE staff ADD COLUMN own_history INTEGER NOT NULL DEFAULT 0",     // 1 = may open "My calls" on the web
  "CREATE INDEX IF NOT EXISTS calls_line ON calls(line, started_at)",
  "CREATE INDEX IF NOT EXISTS calls_staff ON calls(staff_id, started_at)",
  "CREATE INDEX IF NOT EXISTS rec_call ON recordings(vonage_call_id)",
]) {
  try { db.exec(sql); } catch { /* already there */ }
}

const isExt = (x: unknown) => /^\d{2,6}$/.test(String(x ?? ""));

/** Work out which extension each call belongs to. Incoming recordings only carry the company number. */
export function fillLines(sinceIso = "0") {
  const byNumber = new Map<string, string>();
  for (const r of db.query("SELECT vonage_number number, extension FROM staff WHERE active = 1 AND extension IS NOT NULL AND vonage_number IS NOT NULL UNION ALL SELECT number, extension FROM rollout WHERE number IS NOT NULL").all() as any[]) {
    byNumber.set(last10(r.number), r.extension);
  }
  const rows = db.query(
    `SELECT c.id, c.company_number, c.source, s.extension staff_ext, r.id rid, r.direction, r.caller, r.dialled, r.extension
     FROM calls c LEFT JOIN recordings r ON r.vonage_call_id = c.vonage_call_id LEFT JOIN staff s ON s.id = c.staff_id
     WHERE c.line IS NULL AND c.started_at >= ?`,
  ).all(sinceIso) as any[];
  const set = db.query("UPDATE calls SET line = ? WHERE id = ? AND line IS NULL");
  let n = 0;
  db.transaction(() => {
    for (const r of rows) {
      const line =
        (isExt(r.company_number) ? r.company_number : byNumber.get(last10(r.company_number))) ??
        (r.source !== "recording" && r.source !== "switch" ? r.staff_ext : null) ??
        (r.rid ? (isExt(r.extension) ? r.extension : r.direction === "inbound" ? byNumber.get(last10(r.dialled)) : isExt(r.caller) ? r.caller : null) : null);
      if (line) { set.run(String(line), r.id); n++; }
    }
  })();
  return n;
}
fillLines();

/** Which calls a person may see. Staff: their own and their extension's. Leads: as before, their team,
 *  calls nobody in the staff list took, and every recorded call. */
function scope(u: Staff): { sql: string; args: any[] } {
  if (u.role === "admin") return { sql: "1", args: [] };
  if (u.role === "lead") return { sql: "(s.team = ? OR c.staff_id IS NULL OR EXISTS (SELECT 1 FROM recordings x WHERE x.vonage_call_id = c.vonage_call_id))", args: [u.team] };
  return u.extension ? { sql: "(c.staff_id = ? OR c.line = ?)", args: [u.id, u.extension] } : { sql: "c.staff_id = ?", args: [u.id] };
}

const FROM = `FROM calls c LEFT JOIN staff s ON s.id = c.staff_id LEFT JOIN customers cu ON cu.phone = c.customer_number LEFT JOIN rollout ro ON ro.extension = c.line`;
const HAS_REC = "EXISTS (SELECT 1 FROM recordings x WHERE x.vonage_call_id = c.vonage_call_id)";
const INTERNAL = "EXISTS (SELECT 1 FROM recordings x WHERE x.vonage_call_id = c.vonage_call_id AND x.direction = 'intra_pbx')";

function where(u: Staff, q: URLSearchParams, teamExts?: string[] | null) {
  const w = scope(u);
  const sql = [w.sql], args = [...w.args];
  const iso = (k: string) => { const d = new Date(q.get(k) ?? ""); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
  const from = iso("from"), to = iso("to");
  if (from) { sql.push("c.started_at >= ?"); args.push(from); }
  if (to) { sql.push("c.started_at < ?"); args.push(to); }
  const line = q.get("line");
  // Same rule as the dashboard and Reports (OWNER in people.ts): whoever took the call, else its extension.
  if (line) {
    sql.push("COALESCE(CASE WHEN s.role != 'admin' THEN NULLIF(s.extension, '') END, c.line) IN (SELECT value FROM json_each(?))");
    args.push(JSON.stringify(line.startsWith("team:") ? teamExts ?? [] : [line]));
  }
  switch (q.get("show")) {
    case "in": sql.push(`c.direction = 'inbound' AND NOT ${INTERNAL}`); break;
    case "out": sql.push(`c.direction = 'outbound' AND NOT ${INTERNAL}`); break;
    case "missed": sql.push(`c.result = 'missed' AND NOT ${HAS_REC}`); break;
    case "rec": sql.push(HAS_REC); break;
  }
  const text = (q.get("q") ?? "").trim();
  if (text) {
    const digits = text.replace(/\D/g, "").replace(/^0+/, "");
    if (digits.length >= 3 && !/[a-z]/i.test(text)) {
      sql.push("(c.customer_number LIKE ? OR EXISTS (SELECT 1 FROM recordings x WHERE x.vonage_call_id = c.vonage_call_id AND (x.caller LIKE ? OR x.dialled LIKE ?)))");
      args.push(`%${digits}%`, `%${digits}%`, `%${digits}%`);
    } else {
      sql.push("(cu.name LIKE ? OR s.name LIKE ? OR ro.name LIKE ?)");
      args.push(`%${text}%`, `%${text}%`, `%${text}%`);
    }
  }
  return { sql: sql.join(" AND "), args };
}

export type HistoryRow = {
  id: number; started_at: string; kind: "in" | "out" | "internal"; other: string; customer_name: string | null; who: string | null;
  line: string | null; result: string; duration_s: number | null; recordings: { id: string; duration_s: number | null; url: string | null }[];
};

const ownSims = () => new Map((db.query("SELECT name, mobile FROM staff WHERE mobile IS NOT NULL").all() as Staff[]).map((s) => [last10(s.mobile!), s.name]));

export function history(u: Staff, q: URLSearchParams, limit = 100, offset = 0, teamExts?: string[] | null): { rows: HistoryRow[]; total: number } {
  const w = where(u, q, teamExts);
  const total = (db.query(`SELECT COUNT(*) n ${FROM} WHERE ${w.sql}`).get(...w.args) as { n: number }).n;
  const calls = db.query(
    `SELECT c.id, c.vonage_call_id, c.started_at, c.direction, c.customer_number, c.result, c.duration_s, c.line, s.name staff_name, cu.name customer_name,
            COALESCE((SELECT o.name FROM staff o WHERE o.extension = c.line AND o.active = 1 ORDER BY o.id LIMIT 1), ro.name) line_name
     ${FROM} WHERE ${w.sql} ORDER BY c.started_at DESC, c.id DESC LIMIT ? OFFSET ?`,
  ).all(...w.args, limit, offset) as any[];
  const rec = db.query("SELECT id, direction, caller, dialled, duration_s, sharepoint_url FROM recordings WHERE vonage_call_id = ? ORDER BY started_at");
  const old = new Date(Date.now() - 2 * 3600_000).toISOString();
  const names = u.role === "admin" ? null : ownSims(), me = last10(String(u.mobile ?? "x"));
  const rows = calls.map((c): HistoryRow => {
    const rs = rec.all(c.vonage_call_id) as any[];
    const internal = rs.some((r) => r.direction === "intra_pbx");
    const r0 = rs[0];
    // A recording proves the call was answered, even if the switch never saw it end.
    const result = rs.length ? "answered" : c.result === "in_progress" && c.started_at > old ? "in_progress" : c.result === "answered" || c.result === "missed" ? c.result : "not_connected";
    const raw = (internal ? r0.dialled : c.customer_number) || (c.direction === "outbound" ? r0?.dialled : r0?.caller) || "", dg = String(raw).replace(/\D/g, "");
    const mate = names && dg.length >= 10 && last10(dg) !== me ? names.get(last10(dg)) : null; // a colleague's own number stays private
    return {
      id: c.id, started_at: c.started_at, kind: internal ? "internal" : c.direction === "outbound" ? "out" : "in",
      other: mate ? "" : raw,
      customer_name: mate ?? c.customer_name, who: c.staff_name ?? c.line_name, line: c.line, result,
      duration_s: c.duration_s ?? (rs.length ? rs.reduce((n, r) => n + (r.duration_s ?? 0), 0) : null),
      recordings: rs.map((r) => ({ id: r.id, duration_s: r.duration_s, url: r.sharepoint_url })),
    };
  });
  return { rows, total };
}

/** The recording, only if this person may see its call; with a readable file name. */
export function recordingFor(u: Staff, id: string): { id: string; file: string } | null {
  const w = scope(u);
  const r = db.query(`SELECT r.id, r.started_at, r.direction, r.caller, r.dialled, c.customer_number, c.direction cdir, COALESCE(s.name, ro.name, c.line) who
    FROM recordings r JOIN calls c ON c.vonage_call_id = r.vonage_call_id LEFT JOIN staff s ON s.id = c.staff_id LEFT JOIN rollout ro ON ro.extension = c.line
    WHERE r.id = ? AND ${w.sql}`).get(id, ...w.args) as any;
  if (!r) return null;
  const at = new Date(new Date(r.started_at).getTime() + 330 * 60_000).toISOString();
  const other = String(r.customer_number || (r.cdir === "outbound" ? r.dialled : r.caller) || "").replace(/\D/g, "");
  const mate = u.role !== "admin" && other.length >= 10 && last10(other) !== last10(String(u.mobile ?? "x")) ? ownSims().get(last10(other)) : null;
  const dir = r.direction === "intra_pbx" ? "INTERNAL" : r.cdir === "outbound" ? "OUT" : "IN";
  return { id: r.id, file: `${at.slice(0, 10)} ${at.slice(11, 19).replace(/:/g, "-")} ${dir} ${(mate ?? other).replace(/[^\p{L}\p{N} _-]/gu, "")} ${String(r.who ?? "").replace(/[^\p{L}\p{N} _-]/gu, "")}`.trim() + ".mp3" };
}

/** People to pick from in the filter: every line that has calls. */
export const lineChoices = () =>
  db.query(
    `SELECT l.line ext, COALESCE((SELECT o.name FROM staff o WHERE o.extension = l.line AND o.active = 1 ORDER BY o.id LIMIT 1), ro.name) name
     FROM (SELECT DISTINCT line FROM calls WHERE line IS NOT NULL) l LEFT JOIN rollout ro ON ro.extension = l.line ORDER BY name IS NULL, name COLLATE NOCASE`,
  ).all();

const LABEL: Record<string, string> = { in: "Incoming", out: "Outgoing", internal: "Internal", answered: "Answered", missed: "Missed", in_progress: "On now", not_connected: "Not connected" };
const niceNumber = (n: string) => { const d = n.replace(/\D/g, ""); return d.length === 12 && d.startsWith("91") ? `0${d.slice(2, 7)} ${d.slice(7)}` : d.length > 10 ? `${d.slice(0, -5)} ${d.slice(-5)}` : d; };

/** The same list as a CSV that opens in Excel. Numbers are spaced so Excel keeps them as text. */
export function historyCsv(u: Staff, q: URLSearchParams, teamExts?: string[] | null): string {
  const cell = (v: unknown) => { let t = String(v ?? ""); if (/^[=+\-@\t]/.test(t)) t = `'${t}`; return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const mmss = (s: number | null) => (s == null ? "" : `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`);
  const lines = history(u, q, 100_000, 0, teamExts).rows.map((r) => {
    const at = new Date(new Date(r.started_at).getTime() + 330 * 60_000).toISOString();
    return [at.slice(0, 10), at.slice(11, 19), LABEL[r.kind], niceNumber(r.other), r.customer_name, r.who, r.line, LABEL[r.result], mmss(r.duration_s), r.recordings.length || ""].map(cell).join(",");
  });
  return "\uFEFF" + ["Date,Time,Direction,Customer number,Customer name,Staff,Extension,Result,Length,Recordings", ...lines].join("\r\n");
}
