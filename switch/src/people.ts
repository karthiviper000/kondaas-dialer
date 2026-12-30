/**
 * People (one per extension) and their teams, for filtering the dashboard and comparing on the Reports page.
 * A call belongs to whoever took it; if that isn't known, to the extension it went through.
 */
import { addLog, db, type Staff } from "./db";
import "./history"; // adds calls.line

try { db.exec("ALTER TABLE rollout ADD COLUMN team TEXT"); } catch { /* already there */ }

const key = (t: unknown) => String(t ?? "").trim().toLowerCase();
export type Person = { ext: string; name: string; team: string | null };

export function people(): Person[] {
  const out = new Map<string, Person>();
  for (const r of db.query("SELECT extension, name, team FROM rollout").all() as { extension: string; name: string | null; team: string | null }[]) {
    out.set(r.extension, { ext: r.extension, name: r.name || `Ext ${r.extension}`, team: r.team?.trim() || null });
  }
  const seen = new Set<string>();
  for (const s of db.query("SELECT * FROM staff WHERE active = 1 AND extension IS NOT NULL AND role != 'admin' ORDER BY id").all() as Staff[]) {
    const ext = String(s.extension).trim();
    if (!ext || seen.has(ext)) continue;
    seen.add(ext);
    out.set(ext, { ext, name: s.name, team: s.team?.trim() || out.get(ext)?.team || null });
  }
  // The same team typed with other capitals or spaces is one team.
  const shown = new Map<string, string>();
  const list = [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  for (const p of list) if (p.team) { if (!shown.has(key(p.team))) shown.set(key(p.team), p.team); p.team = shown.get(key(p.team))!; }
  return list;
}
export const teamNames = (list = people()) => [...new Set(list.map((p) => p.team).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b));

/** "line:464" or "team:Service" -> its extensions. Empty = everyone (null). */
export function extsOf(who: string | null | undefined): string[] | null {
  if (!who) return null;
  if (who.startsWith("team:")) return people().filter((p) => p.team && key(p.team) === key(who.slice(5))).map((p) => p.ext);
  return [who.replace(/^line:/, "")];
}

/** The extension of the person a row of `calls` belongs to. */
export const OWNER = "COALESCE((SELECT NULLIF(o.extension, '') FROM staff o WHERE o.id = calls.staff_id AND o.role != 'admin'), calls.line)";
export const onlyWho = (exts: string[] | null): { sql: string; args: string[] } =>
  exts ? { sql: ` AND ${OWNER} IN (SELECT value FROM json_each(?))`, args: [JSON.stringify(exts)] } : { sql: "", args: [] };

export function report(from: string | null, to: string | null) {
  const w = ["1"], args: string[] = [];
  if (from) { w.push("started_at >= ?"); args.push(from); }
  if (to) { w.push("started_at < ?"); args.push(to); }
  const rows = db.query(
    `SELECT ${OWNER} ext, COUNT(*) calls, SUM(direction = 'inbound') inbound, SUM(direction = 'outbound') outbound, SUM(COALESCE(result, '') = 'missed') missed,
            SUM(COALESCE(duration_s, 0) > 0) talked, SUM(COALESCE(duration_s, 0)) talk_s, MAX(COALESCE(duration_s, 0)) longest_s
     FROM calls WHERE ${w.join(" AND ")} GROUP BY ext`,
  ).all(...args) as any[];
  const got = new Map(rows.map((r) => [r.ext, r]));
  const zero = { calls: 0, inbound: 0, outbound: 0, missed: 0, talked: 0, talk_s: 0, longest_s: 0 };
  const list = people().map((p) => { const r = got.get(p.ext); got.delete(p.ext); return { ...zero, ...r, ...p }; });
  // What is left has no person: calls on a number that isn't in the list.
  const rest = [...got.values()].reduce((a, r) => ({ ...a, calls: a.calls + r.calls, inbound: a.inbound + r.inbound, outbound: a.outbound + r.outbound, missed: a.missed + r.missed, talked: a.talked + r.talked, talk_s: a.talk_s + r.talk_s, longest_s: Math.max(a.longest_s, r.longest_s) }), { ...zero });
  return { rows: list, rest: rest.calls ? rest : null };
}

/** Put exactly these extensions in a team. `was` is its old name when renaming. */
export function saveTeam(b: { name?: unknown; was?: unknown; exts?: unknown }, actor: string) {
  const name = String(b.name ?? "").trim().replace(/\s+/g, " ").slice(0, 40), was = key(b.was);
  if (!name) throw new Error("Give the team a name");
  if (!Array.isArray(b.exts)) throw new Error("Choose who is in the team");
  const want = new Set(b.exts.map(String)), all = people();
  if (key(name) !== was && all.some((p) => key(p.team) === key(name))) throw new Error(`There is already a team called ${name}. Choose it from the list to change it`);
  db.transaction(() => {
    for (const p of all) {
      const inIt = !!p.team && (key(p.team) === key(name) || (!!was && key(p.team) === was));
      if (!want.has(p.ext) && !inIt) continue;
      const team = want.has(p.ext) ? name : null;
      db.query("UPDATE rollout SET team = ? WHERE extension = ?").run(team, p.ext);
      db.query("UPDATE staff SET team = ? WHERE extension = ? AND role != 'admin'").run(team, p.ext);
    }
    // Leads without an extension of their own follow a rename.
    if (was) for (const s of db.query("SELECT id, team FROM staff WHERE team IS NOT NULL AND COALESCE(extension, '') = ''").all() as Staff[]) if (key(s.team) === was) db.query("UPDATE staff SET team = ? WHERE id = ?").run(name, s.id);
  })();
  addLog("audit", `Team ${name}: ${want.size} ${want.size === 1 ? "person" : "people"}${was && was !== key(name) ? ` (renamed from ${b.was})` : ""}`, null, actor);
}
