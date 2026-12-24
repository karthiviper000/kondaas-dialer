/**
 * The switch. Watches live calls on the Vonage account; for an incoming call to a number that has a
 * routing rule, picks a staff member and redirects the call to their personal SIM. If it isn't
 * answered within the rule's ring time, it moves to the next person, then to the fallback.
 *
 * With SWITCH_ENABLED=false it only logs what it would do (dry run).
 */
import { config } from "./config";
import { addLog, db, nowIso, type Rule, type Staff } from "./db";
import { last10, mask, sameNumber, toE164 } from "./phone";
import { ruleMembers } from "./routing";
import { pickStaff, withinOfficeHours } from "./strategy";
import { vonage, type LiveCall } from "./vonage";

type Tracked = {
  callId: string;
  dbId: number;
  rule: Rule;
  customer: string | null;
  tried: number[];
  current: number | null;
  redirectedAt: number;
  answered: boolean;
  done: boolean; // no more switching for this call (answered, fallback, or given up)
  deskUntil?: number; // desk_first: the desk/app rings on its own until this time
};

const tracked = new Map<string, Tracked>();

/** Tap-to-call requests waiting for the staff phone's call to arrive, keyed by the last 10 digits of the staff mobile. */
type Pending = { staffId: number; staffName: string; customer: string; callerId: string; dbId: number; at: number };
const pending = new Map<string, Pending>();

export function addPendingCall(p: Omit<Pending, "at">, mobile: string) {
  pending.set(last10(mobile), { ...p, at: Date.now() });
}

/**
 * Move a staff phone's call to the customer. Tried while the call is still ringing; if Vonage refuses
 * (it may only move answered calls), the request is kept and tried again on every poll until the call
 * is answered (by a person, or by the auto-attendant on the landing number) or the wait runs out.
 * Returns true when the call was moved (or must not be retried).
 */
async function connectPending(c: LiveCall, p: Pending & { tries?: number; firstSeen?: number; lastError?: string }): Promise<boolean> {
  const started = Date.now();
  p.firstSeen ??= started;
  p.tries = (p.tries ?? 0) + 1;
  try {
    const ringing = RINGING.has(String(c.status ?? "").toLowerCase());
    const how = await vonage.redirect(c.call_id, { type: "pstn", destination: p.customer }, p.callerId || undefined, !ringing);
    tracked.set(c.call_id, {
      callId: c.call_id, dbId: 0, rule: { name: "tap-to-call" } as Rule, customer: p.customer, tried: [p.staffId],
      current: p.staffId, redirectedAt: started, answered: false, done: true,
    });
    db.query("UPDATE OR IGNORE calls SET vonage_call_id = ?, result = 'in_progress' WHERE id = ?").run(c.call_id, p.dbId);
    addLog(
      "switch",
      `Tap-to-call: ${p.staffName}'s call moved to ${mask(p.customer)} (${how}) while it was "${c.status}", attempt ${p.tries}. ` +
        `Call seen ${Math.round(((p.firstSeen ?? started) - p.at) / 100) / 10}s after the tap; moved ${Math.round((Date.now() - p.at) / 100) / 10}s after the tap; Vonage took ${Date.now() - started} ms`,
      { callId: c.call_id, firstError: p.lastError ?? null },
    );
    return true;
  } catch (e) {
    const status = String(c.status ?? "").toLowerCase();
    if (p.tries === 1 || String(e) !== p.lastError)
      addLog("warn", `Tap-to-call: Vonage refused to move ${p.staffName}'s call while "${c.status}" (attempt ${p.tries}); will retry: ${String(e).slice(0, 300)}`, { callId: c.call_id });
    p.lastError = String(e);
    // Keep trying while ringing; once answered give it a few more tries, then stop.
    if (RINGING.has(status) || p.tries < 8) return false;
    db.query("UPDATE OR IGNORE calls SET vonage_call_id = ?, result = 'failed' WHERE id = ?").run(c.call_id, p.dbId);
    addLog("error", `Tap-to-call: gave up moving ${p.staffName}'s call to ${mask(p.customer)}: ${e}`, { callId: c.call_id, status: c.status });
    tracked.set(c.call_id, {
      callId: c.call_id, dbId: 0, rule: { name: "tap-to-call" } as Rule, customer: p.customer, tried: [p.staffId],
      current: p.staffId, redirectedAt: started, answered: false, done: true,
    });
    return true;
  }
}
const ANSWERED = new Set(["on-call", "answered", "active", "connected", "talking"]);
const RINGING = new Set(["initializing", "ringing", "alerting", "setup", "queued"]);

export const engineState = {
  running: false,
  lastPollAt: null as string | null,
  lastError: null as string | null,
  liveCalls: [] as LiveCall[],
  tracked: () => [...tracked.values()].map(({ rule, ...t }) => ({ ...t, ruleName: rule.name })),
};

const allStaff = () => db.query("SELECT * FROM staff WHERE active = 1").all() as Staff[];
const rules = () => db.query("SELECT * FROM rules WHERE enabled = 1").all() as Rule[];

function numbersOf(c: LiveCall): string[] {
  const out = [c.from_number, c.to_number];
  for (const leg of Object.values(c.leg_map ?? {})) out.push(leg?.from_number, leg?.to_number, leg?.extension);
  for (const leg of c.legs ?? []) out.push(leg?.from_number, leg?.to_number, leg?.extension);
  return out.filter(Boolean).map(String);
}

/** Staff currently on any call (their mobile or extension appears on a live call), excluding `exceptCallId`. */
function busyStaffIds(calls: LiveCall[], staff: Staff[], exceptCallId?: string): Set<number> {
  const busy = new Set<number>();
  for (const c of calls) {
    if (c.call_id === exceptCallId) continue;
    const nums = numbersOf(c);
    for (const s of staff) {
      if ((s.mobile && nums.some((n) => sameNumber(n, s.mobile))) || (s.extension && nums.includes(s.extension))) busy.add(s.id);
    }
  }
  for (const t of tracked.values()) if (t.answered && t.current && t.callId !== exceptCallId) busy.add(t.current);
  return busy;
}

function callsTodayByStaff(): Map<number, number> {
  const rows = db
    .query("SELECT staff_id, COUNT(*) n FROM calls WHERE staff_id IS NOT NULL AND started_at >= ? GROUP BY staff_id")
    .all(new Date(new Date().setHours(0, 0, 0, 0)).toISOString()) as { staff_id: number; n: number }[];
  return new Map(rows.map((r) => [r.staff_id, r.n]));
}

export function ruleFor(c: LiveCall, rs: Rule[]): Rule | undefined {
  // A call to a DID can be listed with the DID or with the extension it rings (e.g. "464"), so check both.
  const any = c as Record<string, unknown>;
  const targets = [c.to_number, any.dnis, any.called_number, any.extension].filter(Boolean).map(String);
  return rs.find((r) => targets.some((t) => sameNumber(t, r.match_number) || t === r.match_number));
}

async function attempt(t: Tracked, calls: LiveCall[]) {
  // A rule with a list rings only the people on it, in list order; otherwise everyone.
  const members = t.rule.id ? ruleMembers(t.rule.id).filter((m) => m.active) : [];
  const staff = members.length ? members : allStaff();
  const lastStaff = t.customer
    ? ((db.query("SELECT last_staff_id FROM customers WHERE phone = ?").get(t.customer) as { last_staff_id: number } | null)?.last_staff_id ?? null)
    : null;

  const pick =
    t.tried.length >= t.rule.max_attempts
      ? { staff: null, nextPointer: t.rule.rr_pointer, reason: `tried ${t.tried.length} people` }
      : pickStaff({
          rule: t.rule,
          staff,
          busyIds: busyStaffIds(calls, staff, t.callId),
          triedIds: t.tried,
          lastStaffIdForCustomer: lastStaff,
          callsToday: callsTodayByStaff(),
        });

  if (!pick.staff) {
    t.done = true;
    const fb = t.rule.fallback_type;
    if (fb !== "none" && t.rule.fallback_target) {
      const target = fb === "pstn" ? toE164(t.rule.fallback_target) ?? t.rule.fallback_target : t.rule.fallback_target;
      addLog("switch", `${t.rule.name}: ${pick.reason}; sending call from ${mask(t.customer)} to fallback ${fb} ${mask(target)}`, { callId: t.callId });
      if (config.switching.enabled) await vonage.redirect(t.callId, { type: fb, destination: target }).catch((e) => addLog("error", `Fallback redirect failed: ${e}`));
    } else {
      addLog("switch", `${t.rule.name}: ${pick.reason}; no fallback set, call stays where it is`, { callId: t.callId });
    }
    return;
  }

  const s = pick.staff;
  t.tried.push(s.id);
  t.current = s.id;
  t.redirectedAt = Date.now();
  db.query("UPDATE rules SET rr_pointer = ? WHERE id = ?").run(pick.nextPointer, t.rule.id);
  t.rule.rr_pointer = pick.nextPointer;
  db.query("UPDATE calls SET staff_id = ?, attempts = ? WHERE id = ?").run(s.id, JSON.stringify(t.tried), t.dbId);

  if (!config.switching.enabled) {
    addLog("switch", `DRY RUN ${t.rule.name}: would send call from ${mask(t.customer)} to ${s.name} (${mask(s.mobile)}) – ${pick.reason}`, { callId: t.callId });
    return;
  }
  try {
    // "from" tells Vonage WHICH SIDE of the call to replace, not what number to show. For a customer
    // calling a company number, the side to replace is the company number (the extension); the customer
    // stays on the line and the staff mobile takes the company side. (Sending the customer's number
    // dropped the customer and connected the desk to the mobile – 24 Dec 5 PM test.)
    // Same as tap-to-call, which replaces the company side with the customer.
    const company =
      (db.query("SELECT number FROM rollout WHERE extension = ?").get(t.rule.match_number) as { number: string } | null)?.number ||
      ruleMembers(t.rule.id).find((m) => m.extension === t.rule.match_number && m.vonage_number)?.vonage_number ||
      s.vonage_number || "";
    if (!company) addLog("warn", `${t.rule.name}: no company number known for ext ${t.rule.match_number}; moving without "from"`, { callId: t.callId });
    const how = await vonage.redirect(t.callId, { type: "pstn", destination: s.mobile! }, company || undefined);
    addLog("switch", `${t.rule.name}: call from ${mask(t.customer)} → ${s.name} (${mask(s.mobile)}) – ${pick.reason} [${how}]`, { callId: t.callId });
  } catch (e) {
    addLog("error", `Redirect to ${s.name} failed: ${e}`, { callId: t.callId });
    t.redirectedAt = 0; // try the next person on the next poll
  }
}

function finalize(t: Tracked) {
  const row = db.query("SELECT started_at, answered_at FROM calls WHERE id = ?").get(t.dbId) as { started_at: string; answered_at: string | null };
  const end = new Date();
  const duration = row.answered_at ? Math.round((end.getTime() - new Date(row.answered_at).getTime()) / 1000) : 0;
  db.query("UPDATE calls SET ended_at = ?, duration_s = ?, result = ? WHERE id = ?").run(
    end.toISOString(),
    duration,
    t.answered ? "answered" : "missed",
    t.dbId,
  );
  if (t.answered && t.customer && t.current) {
    db.query(
      "INSERT INTO customers(phone, last_staff_id, updated_at) VALUES (?,?,datetime('now')) ON CONFLICT(phone) DO UPDATE SET last_staff_id = excluded.last_staff_id, updated_at = excluded.updated_at",
    ).run(t.customer, t.current);
  }
  addLog("info", `Call from ${mask(t.customer)} ended: ${t.answered ? `answered, ${duration}s` : "missed"}`, { callId: t.callId });
  tracked.delete(t.callId);
}

export async function pollOnce() {
  const calls = await vonage.liveCalls();
  engineState.liveCalls = calls;
  engineState.lastPollAt = nowIso();
  const rs = rules();
  const seen = new Set<string>();

  // Drop tap-to-call requests nobody followed up.
  for (const [k, p] of pending) {
    if (Date.now() - p.at > config.outbound.dialinWaitSeconds * 1000) {
      pending.delete(k);
      db.query("UPDATE calls SET result = 'failed' WHERE id = ? AND result = 'requested'").run(p.dbId);
      addLog("warn", `Tap-to-call: no call arrived from ${p.staffName}'s phone within ${config.outbound.dialinWaitSeconds}s`);
    }
  }

  for (const c of calls) {
    seen.add(c.call_id);
    const status = String(c.status ?? "").toLowerCase();
    const t = tracked.get(c.call_id);

    // A staff phone calling in right after a tap in the app: move it to the customer. Staff-initiated,
    // so this runs even in dry run (SWITCH_ENABLED only covers customers calling in).
    if (!t && pending.size && String(c.direction).toLowerCase() === "inbound") {
      const key = last10(String(c.from_number ?? ""));
      const p = pending.get(key);
      if (p) {
        if (await connectPending(c, p)) pending.delete(key);
        continue;
      }
    }

    if (t) {
      // Desk first: leave it ringing at the desk/app; step in only if nobody there answers in time.
      if (t.deskUntil && !t.current && !t.done) {
        if (ANSWERED.has(status)) {
          t.done = true;
          addLog("switch", `${t.rule.name}: answered at the desk/app, nothing to switch`, { callId: c.call_id });
        } else if (Date.now() >= t.deskUntil) {
          addLog("switch", `${t.rule.name}: desk didn't answer in ${t.rule.desk_seconds ?? 15}s, ringing mobiles`, { callId: c.call_id });
          t.deskUntil = undefined;
          await attempt(t, calls);
        }
        continue;
      }
      if (!t.answered && ANSWERED.has(status) && t.current && Date.now() - t.redirectedAt > 1500) {
        t.answered = true;
        t.done = true;
        db.query("UPDATE calls SET answered_at = ?, result = 'in_progress' WHERE id = ?").run(nowIso(), t.dbId);
        // Check who really answered: the staff mobile's leg, or something else (desk app, voicemail).
        const who = allStaff().find((x) => x.id === t.current);
        const legs = await vonage.legs(c.call_id);
        const staffLeg = legs.find((l) => who?.mobile && last10(String(l.to_number ?? l.destination ?? "")) === last10(who.mobile));
        const live = legs.filter((l) => /on-call|answered|connected|active/i.test(String(l.status ?? ""))).map((l) => `${l.to_number ?? l.extension ?? "?"}:${l.status}`);
        if (staffLeg) addLog("switch", `Answered by ${who?.name} on ${mask(who?.mobile)}`, { callId: c.call_id, legs: live });
        else addLog("warn", `Call shows answered, but not by ${who?.name}'s mobile – answered elsewhere (desk app or voicemail?)`, { callId: c.call_id, legs: legs.map((l) => ({ to: l.to_number, ext: l.extension, status: l.status, device: l.device_id })) });
      } else if (!t.done && Date.now() - t.redirectedAt > t.rule.ring_seconds * 1000) {
        await attempt(t, calls);
      }
      continue;
    }

    if (String(c.direction).toLowerCase() !== "inbound" || !RINGING.has(status)) continue;
    const rule = ruleFor(c, rs);
    if (!rule) continue;
    if (!withinOfficeHours(rule.office_hours, new Date(), config.timezone)) {
      addLog("switch", `${rule.name}: outside office hours, left to Vonage`, { callId: c.call_id });
      tracked.set(c.call_id, { callId: c.call_id, dbId: 0, rule, customer: null, tried: [], current: null, redirectedAt: Date.now(), answered: false, done: true });
      continue;
    }
    const customer = toE164(String(c.from_number ?? ""));
    const ins = db
      .query("INSERT OR IGNORE INTO calls(vonage_call_id, direction, company_number, customer_number, rule_id, started_at, result, source) VALUES (?,?,?,?,?,?,?,?)")
      .run(c.call_id, "inbound", rule.match_number, customer, rule.id, nowIso(), "in_progress", "switch");
    const dbId = Number(ins.lastInsertRowid) || (db.query("SELECT id FROM calls WHERE vonage_call_id = ?").get(c.call_id) as { id: number }).id;
    const nt: Tracked = { callId: c.call_id, dbId, rule, customer, tried: [], current: null, redirectedAt: 0, answered: false, done: false };
    tracked.set(c.call_id, nt);
    const mode = rule.when_mode ?? "desk_first";
    if (mode === "away") {
      const owner = ruleMembers(rule.id)[0];
      if (owner && owner.status === "available") {
        nt.done = true;
        addLog("switch", `${rule.name}: call from ${mask(customer)} – ${owner.name} is available, left at the desk/app`, { callId: c.call_id });
        continue;
      }
      addLog("switch", `${rule.name}: incoming call from ${mask(customer)} – ${owner?.name ?? "owner"} is ${owner?.status ?? "away"}, ringing mobiles`, { callId: c.call_id });
      await attempt(nt, calls);
    } else if (mode === "desk_first") {
      nt.deskUntil = Date.now() + (rule.desk_seconds ?? 15) * 1000;
      addLog("switch", `${rule.name}: incoming call from ${mask(customer)} – desk/app rings first for ${rule.desk_seconds ?? 15}s`, { callId: c.call_id });
    } else {
      addLog("switch", `${rule.name}: incoming call from ${mask(customer)} (${last10(c.to_number) || c.to_number})`, { callId: c.call_id });
      await attempt(nt, calls);
    }
  }

  for (const t of [...tracked.values()]) {
    if (!seen.has(t.callId)) {
      if (t.dbId) finalize(t);
      else tracked.delete(t.callId);
    }
  }
}

export function startEngine() {
  if (!vonage.configured()) {
    addLog("warn", "Vonage settings missing in .env; the switch is not running");
    return;
  }
  engineState.running = true;
  addLog("info", `Switch started (${config.switching.enabled ? "LIVE: will redirect calls" : "DRY RUN: watching only"}), polling every ${config.switching.pollMs} ms`);
  let errors = 0;
  const loop = async () => {
    try {
      await pollOnce();
      if (errors) addLog("info", "Vonage connection restored");
      errors = 0;
      engineState.lastError = null;
    } catch (e) {
      errors++;
      engineState.lastError = String(e);
      if (errors === 1 || errors % 40 === 0) addLog("error", `Polling Vonage failed: ${e}`);
    }
    // While a tap-to-call is waiting, look 3x a second so the staff call is moved the moment it appears.
    const every = pending.size ? Math.min(300, config.switching.pollMs) : config.switching.pollMs;
    setTimeout(loop, errors ? Math.min(30_000, config.switching.pollMs * 2 ** Math.min(errors, 5)) : every);
  };
  loop();
}
