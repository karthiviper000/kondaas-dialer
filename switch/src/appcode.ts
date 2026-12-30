/**
 * App sign-ins. IT presses "App login" beside a person and gets a username and a new
 * password. After the first sign-in the app asks once for the person's own mobile number and links it here.
 */
import { randomInt } from "node:crypto";
import { hashPassword } from "./auth";
import { addLog, db, nowIso, type Staff } from "./db";
import { last10, mask, toE164 } from "./phone";
import { ensureRuleForStaff } from "./routing";
import { seal } from "./secret";

for (const sql of [
  "ALTER TABLE staff ADD COLUMN mobile_from TEXT",   // 'app' when the person entered it themselves
  "ALTER TABLE staff ADD COLUMN mobile_ok_at TEXT",  // first time a call really arrived from that SIM
]) {
  try { db.exec(sql); } catch { /* already there */ }
}

export class LoginError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Easy to read out and type, hard to guess: like kdm7-p2xq-w9ht (no 0/o, 1/l/i). */
export function newPassword(): string {
  const set = "abcdefghjkmnpqrstuvwxyz23456789";
  const part = () => Array.from({ length: 4 }, () => set[randomInt(set.length)]).join("");
  return `${part()}-${part()}-${part()}`;
}

/** For a person, or for an extension from the Rollout list (their sign-in is created if needed). */
export async function makeLogin(who: { staff_id?: unknown; extension?: unknown }, actor: string) {
  let s = (who.staff_id
    ? db.query("SELECT * FROM staff WHERE id = ?").get(Number(who.staff_id))
    : db.query("SELECT s.* FROM rollout r JOIN staff s ON s.id = r.staff_id WHERE r.extension = ?").get(String(who.extension ?? ""))) as Staff | null;
  if (s?.role === "admin") throw new LoginError(400, "The admin password is set in the .env file");
  const ext = String(s?.extension ?? who.extension ?? "").trim();
  if (!ext && !s) throw new LoginError(400, "Choose a person first");
  const line = db.query("SELECT name, number FROM rollout WHERE extension = ?").get(ext) as { name: string | null; number: string | null } | null;
  if (!s && !line) throw new LoginError(404, `Extension ${ext} is not in the list`);
  if (s && !s.active) throw new LoginError(400, `${s.name} is marked as left. Make them active first`);
  const number = s?.vonage_number || line?.number;
  if (!number && ext) throw new LoginError(400, `Extension ${ext} has no company number yet. Add it first`);
  const password = newPassword(), hash = await hashPassword(password);
  if (!s) {
    let username = `ext${ext}`;
    while (db.query("SELECT 1 FROM staff WHERE username = ?").get(username)) username += "x";
    const r = db.query("INSERT INTO staff(name, username, password_hash, role, extension, vonage_number, status) VALUES (?,?,?,'staff',?,?,'available')")
      .run(line!.name || `Extension ${ext}`, username, hash, ext, number!);
    const id = Number(r.lastInsertRowid);
    db.query("UPDATE rollout SET staff_id = ?, updated_at = ?, updated_by = ? WHERE extension = ?").run(id, nowIso(), actor, ext);
    ensureRuleForStaff(id, actor);
    s = db.query("SELECT * FROM staff WHERE id = ?").get(id) as Staff;
  } else {
    db.query("UPDATE staff SET password_hash = ?, vonage_number = COALESCE(vonage_number, ?) WHERE id = ?").run(hash, number ?? null, s.id);
    db.query("DELETE FROM sessions WHERE staff_id = ?").run(s.id); // the old phone and web page are signed out
  }
  addLog("audit", `Made a new app login for ${s.name}${ext ? ` (ext ${ext})` : ""}`, null, actor);
  return { username: s.username, password, name: s.name, extension: ext, number: number ?? null, has_mobile: !!s.mobile };
}

/** The signed-in person tells us their own SIM, once. Changing it later is IT's job (Team & numbers). */
export function registerMobile(staffId: number, raw: unknown): Staff {
  let mobile = toE164(String(raw ?? ""));
  if (mobile?.startsWith("+91") && !/^\+91[6-9]\d{9}$/.test(mobile)) mobile = null;
  if (!mobile) throw new LoginError(400, "Enter your 10-digit mobile number");
  const me = db.query("SELECT * FROM staff WHERE id = ?").get(staffId) as Staff;
  if (me.mobile === mobile) return me;
  if (me.mobile) throw new LoginError(409, "Your number is already registered. Ask IT to change it");
  const company = (db.query("SELECT number n FROM rollout WHERE number IS NOT NULL UNION SELECT vonage_number FROM staff WHERE vonage_number IS NOT NULL").all() as { n: string }[]).some((r) => last10(r.n) === last10(mobile));
  if (company) throw new LoginError(400, "That is a company number. Enter your own SIM's number");
  const taken = (db.query("SELECT id, name, mobile FROM staff WHERE mobile IS NOT NULL AND id != ?").all(staffId) as Staff[]).find((s) => s.mobile && last10(s.mobile) === last10(mobile));
  if (taken) {
    addLog("warn", `${me.name} tried to register ${mask(mobile)}, which already belongs to ${taken.name}`);
    throw new LoginError(409, "That mobile number is already registered to someone else. Ask IT");
  }
  db.query("UPDATE staff SET mobile = ?, mobile_from = 'app', mobile_ok_at = NULL WHERE id = ?").run(seal(mobile), staffId);
  ensureRuleForStaff(staffId, me.username);
  addLog("audit", `${me.name} registered ${mask(mobile)} in the app for company number ${mask(me.vonage_number)} (ext ${me.extension})`, null, me.username);
  return db.query("SELECT * FROM staff WHERE id = ?").get(staffId) as Staff;
}

/** A call really came from this person's SIM, so the number is theirs. */
export function mobileProven(staffId: number) {
  db.query("UPDATE staff SET mobile_ok_at = ? WHERE id = ? AND mobile_ok_at IS NULL").run(nowIso(), staffId);
}

// Slow down guessing: failed sign-ins are counted per address and, from the internet, per username too.
const WINDOW = 600_000;
const fails = new Map<string, number[]>();
const recent = (k: string) => (fails.get(k) ?? []).filter((t) => Date.now() - t < WINDOW);
export const tooMany = (k: string, max = 15) => recent(k).length >= max;
export const noteFail = (k: string) => {
  if (fails.size > 5000) for (const [x, t] of fails) if (!t.some((a) => Date.now() - a < WINDOW)) fails.delete(x);
  fails.set(k, [...recent(k), Date.now()]);
};
