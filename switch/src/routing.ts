import { addLog, db, nowIso, type Staff } from "./db";

/**
 * Incoming-call routing made simple: every extension gets one rule, created by itself when a staff
 * member with that extension is added. The rule rings its people in the order shown (changeable in
 * the dashboard). New rules start switched OFF, so numbers go live one at a time.
 */
db.exec(`CREATE TABLE IF NOT EXISTS rule_staff (
  rule_id INTEGER NOT NULL REFERENCES rules(id) ON DELETE CASCADE,
  staff_id INTEGER NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  PRIMARY KEY (rule_id, staff_id)
)`);

// When the switch steps in: desk_first (default) = only if the desk/app doesn't answer within desk_seconds;
// away = only when the extension's owner has set Busy / On leave / Offline in the app; always = straight away.
for (const sql of [
  "ALTER TABLE rules ADD COLUMN when_mode TEXT NOT NULL DEFAULT 'desk_first'",
  "ALTER TABLE rules ADD COLUMN desk_seconds INTEGER NOT NULL DEFAULT 15",
]) {
  try { db.exec(sql); } catch { /* column already there */ }
}

// Clean up numbers saved as "[object Object]" by v3.3–v3.6 (Vonage sends numbers as objects).
try {
  db.exec("UPDATE rollout SET number = NULL WHERE number LIKE '%object%'");
  db.exec("UPDATE staff SET vonage_number = NULL WHERE vonage_number LIKE '%object%'");
} catch { /* tables may not exist yet on a brand-new install */ }

export function ruleMembers(ruleId: number): Staff[] {
  return db
    .query("SELECT s.* FROM rule_staff rs JOIN staff s ON s.id = rs.staff_id WHERE rs.rule_id = ? ORDER BY rs.position, s.id")
    .all(ruleId) as Staff[];
}

export function setMembers(ruleId: number, staffIds: number[]) {
  db.query("DELETE FROM rule_staff WHERE rule_id = ?").run(ruleId);
  const ins = db.query("INSERT OR IGNORE INTO rule_staff(rule_id, staff_id, position) VALUES (?,?,?)");
  staffIds.forEach((id, i) => ins.run(ruleId, id, i + 1));
  db.query("UPDATE rules SET max_attempts = ? WHERE id = ?").run(Math.max(1, staffIds.length), ruleId);
}

/** Make sure the staff member's extension has a rule and that they are on it. Returns the rule id. */
export function ensureRuleForStaff(staffId: number, actor?: string): number | null {
  const s = db.query("SELECT * FROM staff WHERE id = ?").get(staffId) as Staff | null;
  if (!s || s.role === "admin" || !s.extension || !s.active) return null; // staff and team leads take calls
  const ext = String(s.extension).trim();
  // Show this person on the Rollout page too, however they were added.
  db.query("UPDATE rollout SET staff_id = ?, stage = CASE WHEN stage = 'not_started' AND ? IS NOT NULL THEN 'sim_added' ELSE stage END WHERE extension = ? AND staff_id IS NULL").run(s.id, s.mobile, ext);
  let rule = db.query("SELECT id FROM rules WHERE match_number = ?").get(ext) as { id: number } | null;
  if (!rule) {
    const r = db
      .query(
        `INSERT INTO rules(name, match_number, strategy, owner_staff_id, ring_seconds, max_attempts, fallback_type, fallback_target, enabled)
         VALUES (?,?,?,?,?,?,?,?,0)`,
      )
      .run(`Ext ${ext}`, ext, "ordered", s.id, 20, 1, "extension", ext);
    rule = { id: Number(r.lastInsertRowid) };
    addLog("audit", `Incoming calls: set up ext ${ext} for ${s.name} (off until switched on)`, null, actor ?? null);
  }
  const has = db.query("SELECT 1 FROM rule_staff WHERE rule_id = ? AND staff_id = ?").get(rule.id, s.id);
  if (!has) {
    const ids = ruleMembers(rule.id).map((m) => m.id);
    setMembers(rule.id, [...ids, s.id]);
  }
  return rule.id;
}

/** On start: every staff member with an extension gets routing set up (nothing is switched on). */
export function syncRouting() {
  const staff = db.query("SELECT id FROM staff WHERE role IN ('staff','lead') AND extension IS NOT NULL AND active = 1").all() as { id: number }[];
  for (const s of staff) ensureRuleForStaff(s.id);
  // Rules made by hand earlier with an owner but no list: put the owner on the list.
  const bare = db.query("SELECT id, owner_staff_id FROM rules WHERE id NOT IN (SELECT rule_id FROM rule_staff) AND owner_staff_id IS NOT NULL").all() as { id: number; owner_staff_id: number }[];
  for (const r of bare) setMembers(r.id, [r.owner_staff_id]);
}

export const touched = () => nowIso();
