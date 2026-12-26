/**
 * Setup codes: IT makes one for a person (who already has a Vonage number); the person types their own mobile
 * number and the code in the app. That links the mobile to the Vonage number. Works once, for 7 days.
 */
import { createHmac, randomBytes, randomInt } from "node:crypto";
import { hashPassword } from "./auth";
import { addLog, db, nowIso, type Staff } from "./db";
import { last10, mask, toE164 } from "./phone";
import { ensureRuleForStaff } from "./routing";
import { seal } from "./secret";

db.exec(`CREATE TABLE IF NOT EXISTS app_codes (
  staff_id INTEGER PRIMARY KEY REFERENCES staff(id) ON DELETE CASCADE,
  salt TEXT NOT NULL, hash TEXT NOT NULL, expires_at TEXT NOT NULL, wrong INTEGER NOT NULL DEFAULT 0, made_by TEXT
)`);
for (const sql of [
  "ALTER TABLE staff ADD COLUMN mobile_from TEXT",   // 'app' when the person entered it themselves
  "ALTER TABLE staff ADD COLUMN mobile_ok_at TEXT",  // first time a call really arrived from that SIM
]) {
  try { db.exec(sql); } catch { /* already there */ }
}

const DAYS = 7, TRIES = 5;
const hash = (salt: string, pin: string) => createHmac("sha256", salt).update(pin).digest("hex");
export class CodeError extends Error { constructor(public status: number, message: string) { super(message); } }

/** For a person, or for an extension from the Rollout list (their sign-in is created if needed). */
export async function makeCode(who: { staff_id?: unknown; extension?: unknown }, actor: string) {
  let s = (who.staff_id
    ? db.query("SELECT * FROM staff WHERE id = ?").get(Number(who.staff_id))
    : db.query("SELECT s.* FROM rollout r JOIN staff s ON s.id = r.staff_id WHERE r.extension = ?").get(String(who.extension ?? ""))) as Staff | null;
  const ext = String(s?.extension ?? who.extension ?? "").trim();
  if (!ext) throw new CodeError(400, "Choose their Vonage extension first");
  const line = db.query("SELECT name, number FROM rollout WHERE extension = ?").get(ext) as { name: string | null; number: string | null } | null;
  if (!s && !line) throw new CodeError(404, `Extension ${ext} is not in the list`);
  if (s && !s.active) throw new CodeError(400, `${s.name} is marked as left. Make them active first`);
  const number = s?.vonage_number || line?.number;
  if (!number) throw new CodeError(400, `Extension ${ext} has no company number yet. Add it first`);
  if (!s) {
    let username = `ext${ext}`;
    while (db.query("SELECT 1 FROM staff WHERE username = ?").get(username)) username += "x";
    const r = db.query("INSERT INTO staff(name, username, password_hash, role, extension, vonage_number, status) VALUES (?,?,?,'staff',?,?,'available')")
      .run(line!.name || `Extension ${ext}`, username, await hashPassword(randomBytes(24).toString("hex")), ext, number);
    const id = Number(r.lastInsertRowid);
    db.query("UPDATE rollout SET staff_id = ?, updated_at = ?, updated_by = ? WHERE extension = ?").run(id, nowIso(), actor, ext);
    ensureRuleForStaff(id, actor);
    s = db.query("SELECT * FROM staff WHERE id = ?").get(id) as Staff;
  } else if (!s.vonage_number) db.query("UPDATE staff SET vonage_number = ? WHERE id = ?").run(number, s.id);
  const pin = String(randomInt(0, 1_000_000)).padStart(6, "0"), salt = randomBytes(16).toString("hex");
  const expires = new Date(Date.now() + DAYS * 86_400_000).toISOString();
  db.query("INSERT OR REPLACE INTO app_codes(staff_id, salt, hash, expires_at, wrong, made_by) VALUES (?,?,?,?,0,?)").run(s.id, salt, hash(salt, pin), expires, actor);
  addLog("audit", `Made an app setup code for ${s.name} (ext ${ext})`, null, actor);
  return { code: `${ext}-${pin}`, name: s.name, extension: ext, number, expires_at: expires, has_mobile: !!s.mobile };
}

/** The app's first sign-in. Returns the person, now linked to this mobile number. */
export function registerMobile(mobileRaw: string, codeRaw: string): Staff {
  let mobile = toE164(mobileRaw);
  if (mobile?.startsWith("+91") && !/^\+91[6-9]\d{9}$/.test(mobile)) mobile = null;
  if (!mobile) throw new CodeError(400, "Enter your 10-digit mobile number");
  const digits = codeRaw.replace(/\D/g, "");
  const bad = () => new CodeError(401, "That setup code isn't right, or it has expired. Check it, or ask IT for a new one");
  if (digits.length < 8 || digits.length > 12) throw bad();
  const ext = digits.slice(0, -6), pin = digits.slice(-6);
  // More than one person can be on an extension (backups), so look at each one's code.
  const open = db.query("SELECT c.*, s.name FROM app_codes c JOIN staff s ON s.id = c.staff_id WHERE s.extension = ? AND s.active = 1 AND c.expires_at > ?").all(ext, nowIso()) as any[];
  const hit = open.find((c) => c.hash === hash(c.salt, pin));
  if (!hit) {
    for (const c of open) {
      if (c.wrong + 1 >= TRIES) {
        db.query("DELETE FROM app_codes WHERE staff_id = ?").run(c.staff_id);
        addLog("warn", `Setup code for ${c.name} (ext ${ext}) cancelled after ${TRIES} wrong tries. Make a new one`);
      } else db.query("UPDATE app_codes SET wrong = wrong + 1 WHERE staff_id = ?").run(c.staff_id);
    }
    throw bad();
  }
  const company = (db.query("SELECT number n FROM rollout WHERE number IS NOT NULL UNION SELECT vonage_number FROM staff WHERE vonage_number IS NOT NULL").all() as { n: string }[]).some((r) => last10(r.n) === last10(mobile));
  if (company) throw new CodeError(400, "That is a company number. Enter your own SIM's number");
  const taken = (db.query("SELECT id, name, mobile FROM staff WHERE mobile IS NOT NULL AND id != ?").all(hit.staff_id) as Staff[]).find((s) => s.mobile && last10(s.mobile) === last10(mobile));
  if (taken) {
    addLog("warn", `${hit.name} tried to register ${mask(mobile)}, which already belongs to ${taken.name}`);
    throw new CodeError(409, "That mobile number is already registered to someone else. Ask IT");
  }
  const before = db.query("SELECT * FROM staff WHERE id = ?").get(hit.staff_id) as Staff;
  const same = before.mobile === mobile;
  db.transaction(() => {
    db.query("UPDATE staff SET mobile = ?, mobile_from = 'app', mobile_ok_at = CASE WHEN ? THEN mobile_ok_at ELSE NULL END WHERE id = ?").run(seal(mobile), same ? 1 : 0, before.id);
    db.query("DELETE FROM app_codes WHERE staff_id = ?").run(before.id);
    db.query("DELETE FROM sessions WHERE staff_id = ? AND kind = 'app'").run(before.id); // an old phone is signed out
  })();
  ensureRuleForStaff(before.id, before.username);
  addLog("audit", `${before.name} registered ${mask(mobile)} in the app for company number ${mask(before.vonage_number)} (ext ${ext})${before.mobile && !same ? `, instead of ${mask(before.mobile)}` : ""}`, null, before.username);
  return db.query("SELECT * FROM staff WHERE id = ?").get(before.id) as Staff;
}

/** A call really came from this person's SIM, so the number is theirs. */
export function mobileProven(staffId: number) {
  db.query("UPDATE staff SET mobile_ok_at = ? WHERE id = ? AND mobile_ok_at IS NULL").run(nowIso(), staffId);
}

// Slow down guessing: at most 15 failed sign-ins from one address in 10 minutes.
const fails = new Map<string, number[]>();
const recent = (ip: string) => (fails.get(ip) ?? []).filter((t) => Date.now() - t < 600_000);
export const tooMany = (ip: string) => recent(ip).length >= 15;
export const noteFail = (ip: string) => { if (fails.size > 5000) fails.clear(); fails.set(ip, [...recent(ip), Date.now()]); };
