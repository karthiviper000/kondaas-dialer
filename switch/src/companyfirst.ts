/**
 * Calling somebody who only uses the Vonage app, without showing the caller's own SIM number.
 *
 * Normally the staff phone calls in and the switch moves that call; to another Vonage user Vonage then shows the
 * original caller, the personal SIM. Here the call starts on the company side instead: Vonage rings the other
 * person's extension first, then calls the staff member's company number, and the switch moves that side to the
 * staff SIM. Off until IT has tried it on the dashboard, because Vonage doesn't document that it allows this.
 */
import { clearIncoming, setIncoming } from "./chat";
import { addLog, db, nowIso, type Staff } from "./db";
import { last10, mask } from "./phone";
import { vonage, type LiveCall } from "./vonage";

export type Line = { extension: string; name: string; number: string };
type Run = {
  staff: Staff; to: Line; callId: string; dbId: number; at: number; moved: boolean; done: boolean; answeredAt: number; seenAt: number;
  tries: number; answeredFirst: number; ids: Set<string>; trace: { s: number; text: string }[]; last: string; result: "running" | "ok" | "failed";
};
const runs: Run[] = [];
const ANSWERED = /on-call|answered|active|connected|talking/i, RINGING = /initializing|ringing|alerting|setup|queued/i;
const WAIT_MS = 60_000;

const get = () => (db.query("SELECT v FROM kv WHERE k = 'companyfirst'").get() as { v: string } | null)?.v === "on";
export const companyFirstOn = get;
export function setCompanyFirst(on: boolean, actor: string) {
  db.query("INSERT INTO kv(k, v) VALUES ('companyfirst', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(on ? "on" : "off");
  addLog("audit", `Company-first calls to Vonage-only users: ${on ? "ON" : "OFF"}`, null, actor);
}
/** The company line with this number, if it is one of ours. */
export function companyLine(number: string): Line | null {
  const k = last10(number);
  return k.length < 10 ? null : (db.query("SELECT extension, COALESCE(name, 'Extension ' || extension) name, number FROM rollout WHERE number IS NOT NULL").all() as Line[]).find((r) => last10(r.number) === k) ?? null;
}
export const lineOf = (extension: string) => db.query("SELECT extension, COALESCE(name, 'Extension ' || extension) name, number FROM rollout WHERE extension = ? AND number IS NOT NULL").get(extension) as Line | null;
/** Somebody with the app and an own SIM behind this line. */
export const simBehind = (l: Line) => (db.query("SELECT * FROM staff WHERE active = 1 AND extension = ?").all(l.extension) as Staff[]).find((s) => s.mobile) ?? null;

const say = (r: Run, text: string) => { if (text === r.last) return; r.last = text; if (r.trace.length < 80) r.trace.push({ s: Math.round((Date.now() - r.at) / 100) / 10, text }); };
const clean = (t: string) => t.replace(/\d{6,}/g, (n) => mask(n));

export async function startCompanyFirst(staff: Staff, to: Line): Promise<Run> {
  if (!staff.mobile) throw new Error(`${staff.name}'s own mobile number is not registered`);
  if (!staff.vonage_number || !staff.extension) throw new Error(`${staff.name} has no company number`);
  if (staff.extension === to.extension) throw new Error("That is your own company number");
  if (runs.some((r) => !r.done && (r.staff.id === staff.id || r.to.extension === to.extension))) throw new Error("A call for one of these two is still being connected. Wait a minute");
  const r: Run = { staff, to, callId: "", dbId: 0, at: Date.now(), moved: false, done: false, answeredAt: 0, seenAt: 0, tries: 0, answeredFirst: 0, ids: new Set(), trace: [], last: "", result: "running" };
  runs.push(r); if (runs.length > 20) runs.shift();
  try {
    r.callId = await vonage.click2dial({ type: "extension", destination: to.extension }, staff.vonage_number);
  } catch (e) { r.done = true; r.result = "failed"; say(r, `Vonage refused to start the call: ${clean(String(e)).slice(0, 300)}`); throw e; }
  r.dbId = Number(db.query("INSERT OR IGNORE INTO calls(vonage_call_id, direction, customer_number, staff_id, started_at, result, source) VALUES (?,?,?,?,?,?,?)")
    .run(r.callId || `first-${r.at}-${staff.id}`, "outbound", to.number, staff.id, nowIso(), "in_progress", "callback").lastInsertRowid);
  say(r, `Vonage accepted. Ringing ${to.name} (ext ${to.extension}) first`);
  addLog("info", `Company-first: ringing ext ${to.extension}, then ${staff.name}`, { callId: r.callId }, staff.username);
  return r;
}

const parts = (o: any) => [o?.from_number, o?.to_number, o?.extension, o?.destination, o?.from, o?.to].filter((x) => typeof x === "string" || typeof x === "number").map(String);
const has = (nums: string[], ext: string, number: string) => nums.some((n) => n === ext || (last10(n).length === 10 && last10(n) === last10(number)));
export const companyFirstBusy = () => runs.some((r) => !r.done && !r.moved);

/** Called for every live call. True when the call belongs to one of these runs, so the normal rules leave it alone. */
export async function companyFirstTick(c: LiveCall): Promise<boolean> {
  const nums = [...parts(c), ...Object.values(c.leg_map ?? {}).flatMap(parts), ...(c.legs ?? []).flatMap(parts)];
  const r = runs.find((x) => !x.done && (x.callId === c.call_id || x.ids.has(c.call_id) || (Date.now() - x.at < WAIT_MS && has(nums, x.staff.extension!, x.staff.vonage_number!) && has(nums, x.to.extension, x.to.number))));
  if (!r) return false;
  r.ids.add(c.call_id); r.seenAt = Date.now();
  const status = String(c.status ?? "");
  if (r.moved) {
    if (!r.answeredAt && ANSWERED.test(status) && Date.now() - r.at > 1500) r.answeredAt = Date.now();
    say(r, `After the move: ${status}`);
    return true;
  }
  const legs = await vonage.legs(c.call_id);
  const a = legs.filter((l) => has(parts(l), r.staff.extension!, r.staff.vonage_number!)), b = legs.filter((l) => has(parts(l), r.to.extension, r.to.number));
  say(r, clean(`${c.direction} call "${status}" from ${c.from_number ?? "?"} to ${c.to_number ?? "?"}${c.call_id === r.callId ? "" : " (a second call)"}; legs: ${legs.map((l) => `${l.extension ?? l.to_number ?? "?"}=${l.status ?? "?"}`).join(", ") || "none shown"}`));
  const bUp = b.some((l) => ANSWERED.test(String(l.status ?? ""))), aRings = a.some((l) => RINGING.test(String(l.status ?? "")));
  if (ANSWERED.test(status) || bUp) r.answeredFirst ||= Date.now();
  // The other person picked up and Vonage now calls the staff member's company number: that side goes to the SIM.
  const ownRing = c.call_id !== r.callId && RINGING.test(status) && has([String(c.to_number ?? "")], r.staff.extension!, r.staff.vonage_number!);
  if (!(ownRing || (bUp && aRings) || (r.answeredFirst && Date.now() - r.answeredFirst > 700))) return true;
  r.tries++;
  setIncoming(r.staff.id, c.call_id, r.staff.vonage_number!, null, r.to.name);
  try {
    const how = await vonage.redirect(c.call_id, { type: "pstn", destination: r.staff.mobile! }, r.staff.vonage_number!, false);
    r.moved = true;
    say(r, `Moved to ${r.staff.name}'s SIM (${how}). Their phone should ring now`);
    addLog("switch", `Company-first: ext ${r.to.extension} answered, call moved to ${r.staff.name} (${mask(r.staff.mobile)}) [${how}]`, { callId: c.call_id });
  } catch (e) {
    clearIncoming(c.call_id);
    say(r, `Vonage refused the move (try ${r.tries}): ${clean(String(e)).slice(0, 300)}`);
    if (r.tries >= 6) await stop(r, "Vonage doesn't allow moving this call");
  }
  return true;
}
async function stop(r: Run, why: string) {
  r.done = true; r.result = "failed"; say(r, `Stopped: ${why}`);
  addLog("warn", `Company-first call from ${r.staff.name} to ext ${r.to.extension} failed: ${why}`, { callId: r.callId });
  for (const id of r.ids.size ? r.ids : [r.callId]) { clearIncoming(id); if (id) await vonage.hangup(id).catch(() => {}); }
  db.query("UPDATE calls SET result = 'failed', ended_at = ? WHERE id = ?").run(nowIso(), r.dbId);
}
/** After each look at the live calls: finish calls that ended, give up on those nobody answered. */
export async function companyFirstEnd(live: Set<string>) {
  for (const r of runs) {
    if (r.done) continue;
    const here = [...r.ids].some((id) => live.has(id));
    if (!here && r.seenAt && Date.now() - r.seenAt > 2500) {
      r.done = true; r.result = r.answeredAt ? "ok" : "failed";
      for (const id of r.ids) clearIncoming(id);
      say(r, r.moved ? (r.answeredAt ? "The call ended normally" : "The call ended before both sides were connected") : `The call ended before ${r.to.name} answered`);
      db.query("UPDATE calls SET ended_at = ?, answered_at = ?, duration_s = ?, result = ? WHERE id = ?").run(nowIso(), r.answeredAt ? new Date(r.answeredAt).toISOString() : null, r.answeredAt ? Math.round((Date.now() - r.answeredAt) / 1000) : 0, r.answeredAt ? "answered" : "missed", r.dbId);
    } else if (!r.moved && Date.now() - r.at > WAIT_MS) await stop(r, r.seenAt ? `${r.to.name} didn't answer` : "Vonage showed no such call");
  }
}
export const companyFirstState = () => {
  const r = runs.at(-1);
  return { on: get(), last: r ? { from: r.staff.name, to: r.to.name, extension: r.to.extension, at: new Date(r.at).toISOString(), result: r.result, moved: r.moved, done: r.done, trace: r.trace } : null };
};
