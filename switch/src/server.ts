/** HTTP API for the dashboard and the Android app, plus the dashboard page itself. */
import dashboardHtml from "../public/index.html" with { type: "text" };
import { createSession, dropSession, hashPassword, publicStaff, sessionUser, verifyPassword } from "./auth";
import { LoginError, makeLogin, newPassword as newPassword12, noteFail, registerMobile, tooMany } from "./appcode";
import { addPeople, addStory, allChats, answerInvite, ChatError, colleagueNumber, colleagues, download, gotMedia, groupInfo, incomingFor, invite, invites, leaveGroup, listChats, listStories, makeGroup, messageInfo, openDm, privateNames, react, readChat, removeMessage, removeStory, renameGroup, renameTeamChat, seeStory, send, setAbout, setThumb, teamList, upload, wait } from "./chat";
import { companyFirstOn, companyFirstState, companyLine, lineOf, setCompanyFirst, simBehind, startCompanyFirst } from "./companyfirst";
import { deskCall, DeskError, deskPeople, deskSetup, deskWait, logMove, setSip, sipState } from "./desk";
import { config, envFile, sharepointEnabled, zohoEnabled } from "./config";
import { addLog, db, nowIso, type Rule, type Staff } from "./db";
import { addPendingCall, engineState, handOver } from "./engine";
import { ensureRuleForStaff, ruleMembers, setMembers } from "./routing";
import { dayOverview, notePresence, overview } from "./overview";
import { forwardingView, removeNoAnswer, setNoAnswer, startForward, stopForward } from "./forwarding";
import { chooseFolder, connect, disconnect, pushToWorkDrive, retryFailed, saveOptions, wdStatus } from "./workdrive";
import { extsOf, people, report, saveTeam, teamNames, OWNER } from "./people";
import { didText, last10, mask, sameNumber, toE164 } from "./phone";
import { history, historyCsv, lineChoices, recordingFor } from "./history";
import { seal } from "./secret";
import { missedNotReturned, syncState } from "./sync";
import { vonage, VonageError } from "./vonage";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const fail = (status: number, error: string) => json({ error }, status);
const body = async (req: Request) => (await req.json().catch(() => ({}))) as Record<string, any>;

type User = Staff & { kind: string };
type Handler = (req: Request, p: Record<string, string>, u: User | null) => Promise<Response> | Response;
type Route = { method: string; pattern: RegExp; keys: string[]; roles: string[] | null; handler: Handler };
const routes: Route[] = [];
function route(method: string, path: string, roles: string[] | null, handler: Handler) {
  const keys: string[] = [];
  const pattern = new RegExp(`^${path.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)"))}$`);
  routes.push({ method, pattern, keys, roles, handler });
}
const ADMIN = ["admin"];
const LEADS = ["admin", "lead"];
const ANY = ["admin", "lead", "staff"];

// ---------- outbound callback (internet; only if ALLOW_INTERNET_CALLBACK=true) ----------
async function placeCallback(staff: Staff, customerRaw: string, source: "callback") {
  const customer = toE164(customerRaw);
  if (!customer) throw new Error("Not a valid customer number");
  if (!staff.mobile && config.outbound.callbackFrom === "pstn") throw new Error("Your mobile number is not set");
  const from =
    config.outbound.callbackFrom === "extension" && staff.extension
      ? ({ type: "extension", destination: staff.extension } as const)
      : ({ type: "pstn", destination: staff.mobile! } as const);
  const callId = await vonage.click2dial(from, customer);
  db.query(
    "INSERT OR IGNORE INTO calls(vonage_call_id, direction, customer_number, staff_id, started_at, result, source) VALUES (?,?,?,?,?,?,?)",
  ).run(callId || `local-${Date.now()}`, "outbound", customer, staff.id, nowIso(), "in_progress", source);
  addLog("info", `${staff.name} called ${mask(customer)} by ${source}`, { callId }, staff.username);
  return { callId, customer };
}

// ---------- tap-to-call, dial-in way: the phone calls its company number, the switch moves it ----------
function requestDialin(staff: Staff, customerRaw: string, colleague?: string) {
  const customer = toE164(customerRaw);
  if (!customer) throw new Error("Not a valid customer number");
  if (!staff.mobile) throw new Error("Your mobile number is not set in the dashboard");
  // DIAL_IN_NUMBER (a line that answers by itself, e.g. a Virtual Receptionist) wins over the staff's own
  // number, so nobody's desk phone rings. The customer still sees the staff's company number.
  const dial = config.outbound.landingNumber || staff.vonage_number || config.vonage.dialInNumber;
  if (!dial) throw new Error("No company number to call: set this staff member's Vonage number in the dashboard");
  const ins = db
    .query("INSERT INTO calls(vonage_call_id, direction, customer_number, staff_id, started_at, result, source) VALUES (?,?,?,?,?,?,?)")
    .run(`tap-${Date.now()}-${staff.id}`, "outbound", customer, staff.id, nowIso(), "requested", "tap");
  addPendingCall({ staffId: staff.id, staffName: staff.name, customer, callerId: staff.vonage_number ?? "", dbId: Number(ins.lastInsertRowid) }, staff.mobile);
  addLog("info", `Tap-to-call: waiting for ${staff.name}'s phone to call ${mask(dial)}, then moving it to ${mask(customer)}`, null, staff.username);
  return colleague ? { mode: "dialin", dial, name: colleague } : { mode: "dialin", dial, customer };
}

function appConfig() {
  return {
    dialThroughNumber: config.outbound.accessNumber || null,
    dialThroughTemplate: config.outbound.accessTemplate,
    callbackAvailable: vonage.configured() && config.outbound.allowInternetCallback,
  };
}

/** Customers are only for people who call customers: those with a company number. */
const seesCustomers = (u: Staff) => !!u.vonage_number || u.role !== "staff";
function customersForApp(u: Staff) {
  if (!seesCustomers(u)) return [];
  return db.query("SELECT phone, name FROM customers WHERE name IS NOT NULL ORDER BY name LIMIT 5000").all();
}

// ---------- sign-in ----------
route("POST", "/api/login", null, async (req) => {
  const b = await body(req);
  const kind = b.kind === "app" ? "app" : "dashboard";
  const { ip, remote } = origin(req), username = String(b.username ?? "").trim().toLowerCase(), nameKey = `name:${username}`;
  if (tooMany(ip) || (remote && tooMany(nameKey, 10))) return fail(429, "Too many wrong tries. Wait 10 minutes and try again");
  const password = String(b.password ?? "");
  const s = db.query("SELECT * FROM staff WHERE username = ? AND active = 1").get(username) as Staff | null;
  if (!s || !(await verifyPassword(password, s.password_hash))) {
    noteFail(ip); if (remote) noteFail(nameKey);
    addLog("audit", `Failed ${kind} sign-in for ${username.slice(0, 60)}${remote ? ` from the internet (${ip})` : ""}`);
    return fail(401, "Wrong username or password");
  }
  // From the internet only strong passwords are accepted, so a short one can't be guessed from outside.
  if (remote && password.length < 12) {
    addLog("warn", `${s.username} was refused from the internet: the password is shorter than 12 characters`);
    return fail(403, s.role === "admin" ? "This password is too short to use from outside the office. Set a longer ADMIN_PASSWORD (12 or more characters) on the switch PC" : "Your password is too short to use over the internet. Ask IT for a new app login");
  }
  if (kind === "dashboard" && s.role === "staff" && !s.own_history) return fail(403, "Your web page isn't switched on. Use the phone app, or ask your admin to turn on \"My calls\" for you.");
  const token = createSession(s.id, kind);
  addLog("audit", `${kind} sign-in`, null, s.username);
  return json({ token, user: publicStaff(s), ...(kind === "app" ? { config: appConfig(), customers: customersForApp(s) } : {}) });
});
route("POST", "/api/logout", ANY, (req) => (dropSession(req), json({ ok: true })));
route("GET", "/api/me", ANY, (_r, _p, u) => json({ user: publicStaff(u!) }));

// ---------- status and live view ----------
route("GET", "/api/status", LEADS, () =>
  json({
    envFile,
    vonageConfigured: vonage.configured(),
    switching: { enabled: config.switching.enabled, running: engineState.running, lastPollAt: engineState.lastPollAt, lastError: engineState.lastError },
    sync: { ...syncState, sharepoint: sharepointEnabled(), zoho: zohoEnabled() },
    outbound: appConfig(),
    today: db
      .query(
        "SELECT COUNT(*) total, SUM(result='answered') answered, SUM(result='missed') missed, SUM(direction='outbound') outbound FROM calls WHERE started_at >= ?",
      )
      .get(new Date(new Date().setHours(0, 0, 0, 0)).toISOString()),
  }),
);
route("GET", "/api/overview", LEADS, (req) => json(overview(new URL(req.url).searchParams.get("who"))));
route("GET", "/api/people", LEADS, () => { const list = people(); return json({ people: list, teams: teamNames(list) }); });
route("PUT", "/api/teams", ADMIN, async (req, _p, u) => {
  try { const b = await body(req); saveTeam(b, u!.username); if (b.was) renameTeamChat(String(b.was), String(b.name)); return json({ ok: true }); } catch (e) { return fail(400, String((e as Error).message ?? e)); }
});
route("GET", "/api/report", LEADS, (req) => {
  const q = new URL(req.url).searchParams, iso = (k: string) => { const d = new Date(q.get(k) ?? ""); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
  return json(report(iso("from"), iso("to")));
});
route("GET", "/api/overview/day", LEADS, (req) => {
  const q = new URL(req.url).searchParams, ago = Number(q.get("ago"));
  return Number.isInteger(ago) && ago >= 0 && ago <= 6 ? json(dayOverview(ago, q.get("who"))) : fail(400, "Choose one of the last 7 days");
});

// ---------- Zoho WorkDrive: copy recordings into a folder ----------
const wdTry = async (f: () => Promise<unknown> | unknown) => {
  try { await f(); return json(wdStatus()); } catch (e) { return fail(400, String(e instanceof Error ? e.message : e)); }
};
route("GET", "/api/workdrive", ADMIN, () => json(wdStatus()));
route("GET", "/api/company-first", ADMIN, () => json(companyFirstState()));
route("PUT", "/api/company-first", ADMIN, async (req, _p, u) => { setCompanyFirst(!!(await body(req)).on, u!.username); return json(companyFirstState()); });
route("POST", "/api/company-first/try", ADMIN, async (req) => {
  const b = await body(req), s = db.query("SELECT * FROM staff WHERE id = ? AND active = 1").get(Number(b.staff_id)) as Staff | null, l = lineOf(String(b.extension ?? ""));
  if (!s || !l) return fail(400, "Choose both people");
  if (simBehind(l)) return fail(400, `${l.name} has our app. Choose someone who only uses the Vonage app`);
  try { await startCompanyFirst(s, l); return json(companyFirstState()); } catch (e) { return fail(400, String(e instanceof Error ? e.message : e).slice(0, 400)); }
});
route("GET", "/api/vonage/reports-test", ADMIN, async (_r, _p, u) => {
  const r = await vonage.reportsTest();
  addLog("info", `Reports API test: ${r.map((x) => `${x.variant} → ${x.status}`).join("; ")}`, null, u!.username);
  return json(r);
});
route("POST", "/api/workdrive/connect", ADMIN, async (req, _p, u) => {
  const b = await body(req);
  if (!b.clientId || !b.clientSecret || !b.code) return fail(400, "Client ID, client secret and the code are all needed");
  return wdTry(() => connect(String(b.dc || "in"), String(b.clientId), String(b.clientSecret), String(b.code), u!.username));
});
route("POST", "/api/workdrive/folder", ADMIN, async (req, _p, u) => { const b = await body(req); return wdTry(() => chooseFolder(String(b.link ?? ""), u!.username)); });
route("PUT", "/api/workdrive", ADMIN, async (req, _p, u) => { const b = await body(req); return wdTry(() => saveOptions(b, u!.username)); });
route("POST", "/api/workdrive/retry", ADMIN, () => wdTry(() => retryFailed()));
route("POST", "/api/workdrive/run", ADMIN, () => wdTry(() => pushToWorkDrive()));
route("DELETE", "/api/workdrive", ADMIN, (_r, _p, u) => wdTry(() => disconnect(u!.username)));
route("POST", "/api/app/ping", ANY, (_r, _p, u) => json({ ok: true, at: new Date().toISOString(), number: u!.vonage_number }));
route("GET", "/api/live", LEADS, () => json({ calls: engineState.liveCalls, switching: engineState.tracked() }));

// ---------- staff ----------
const SHORT = "Use 12 or more characters for the password, because the switch is reachable from the internet. Or leave it empty and use the App login button";
route("GET", "/api/staff", LEADS, () => json((db.query("SELECT * FROM staff ORDER BY name").all() as Staff[]).map(publicStaff)));
route("POST", "/api/app/mobile", ANY, async (req, _p, u) => {
  try { return json({ user: publicStaff(registerMobile(u!.id, (await body(req)).mobile)) }); }
  catch (e) { if (e instanceof LoginError) return fail(e.status, e.message); throw e; }
});
route("POST", "/api/app-login", ADMIN, async (req, _p, u) => {
  try { return json(await makeLogin(await body(req), u!.username)); }
  catch (e) { if (e instanceof LoginError) return fail(e.status, e.message); throw e; }
});
route("POST", "/api/staff", ADMIN, async (req, _p, u) => {
  const b = await body(req);
  if (!b.name || !b.username) return fail(400, "Name and username are required");
  if (b.password && String(b.password).length < 12) return fail(400, SHORT);
  const mobile = b.mobile ? toE164(b.mobile) : null;
  if (b.mobile && !mobile) return fail(400, "Mobile number is not valid");
  try {
    const r = db
      .query("INSERT INTO staff(name, username, password_hash, role, team, extension, vonage_number, mobile, status, own_history) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(
        b.name,
        String(b.username).trim().toLowerCase(),
        await hashPassword(String(b.password || crypto.randomUUID() + crypto.randomUUID())), // no password yet: IT makes an app login
        ["admin", "lead", "staff"].includes(b.role) ? b.role : "staff",
        b.team || null,
        b.extension || null,
        b.vonage_number ? toE164(b.vonage_number) : null,
        seal(mobile),
        "available",
        Number(b.own_history) ? 1 : 0,
      );
    addLog("audit", `Created staff ${b.username}`, null, u!.username);
    ensureRuleForStaff(Number(r.lastInsertRowid), u!.username);
    return json({ id: Number(r.lastInsertRowid) });
  } catch (e) {
    return fail(409, String(e).includes("UNIQUE") ? "Username or mobile already used" : String(e));
  }
});
route("PUT", "/api/staff/:id", LEADS, async (req, p, u) => {
  const b = await body(req);
  const s = db.query("SELECT * FROM staff WHERE id = ?").get(p.id!) as Staff | null;
  if (!s) return fail(404, "Not found");
  const leadOnly = u!.role === "lead";
  if (leadOnly && (s.team !== u!.team || Object.keys(b).some((k) => !["status", "leave_until"].includes(k)))) {
    return fail(403, "Leads can only change status for their own team");
  }
  if (b.password && String(b.password).length < 12) return fail(400, SHORT);
  const fields: Record<string, unknown> = {};
  for (const k of ["name", "role", "team", "extension", "status", "leave_until", "active", "own_history"]) if (k in b) fields[k] = b[k] === "" ? null : b[k];
  if ("own_history" in fields) fields.own_history = Number(b.own_history) ? 1 : 0;
  if ("mobile" in b) {
    const m = b.mobile ? toE164(b.mobile) : null;
    if (b.mobile && !m) return fail(400, "Mobile number is not valid");
    if (m !== s.mobile) { fields.mobile = seal(m); fields.mobile_from = null; fields.mobile_ok_at = null; }
  }
  if ("vonage_number" in b) fields.vonage_number = b.vonage_number ? toE164(b.vonage_number) : null;
  if (b.password) fields.password_hash = await hashPassword(String(b.password));
  if (!Object.keys(fields).length) return json({ ok: true });
  try {
    db.query(`UPDATE staff SET ${Object.keys(fields).map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...(Object.values(fields) as any[]), s.id);
  } catch (e) {
    return fail(409, String(e).includes("UNIQUE") ? "Mobile already used by someone else" : String(e));
  }
  if (b.password) db.query("DELETE FROM sessions WHERE staff_id = ?").run(s.id);
  addLog("audit", `Updated staff ${s.username}: ${Object.keys(fields).filter((k) => k !== "password_hash").join(", ")}${b.password ? ", password" : ""}`, null, u!.username);
  ensureRuleForStaff(s.id, u!.username);
  return json({ ok: true });
});
route("GET", "/api/vonage/extensions", ADMIN, async () => {
  const [ext, users] = await Promise.all([vonage.extensions(), vonage.users()]);
  const byUser = new Map(users.map((x: any) => [x.id, x]));
  return json(
    ext.map((e: any) => {
      const user: any = byUser.get(e.user?.id ?? e.user) ?? e.user ?? {};
      return {
        extension: e.extension_number,
        name: [user.first_name, user.last_name].filter(Boolean).join(" ") || user.login_name || "",
        login: user.login_name ?? null,
        number: didText((e.dids ?? [])[0]) ?? didText(e.caller_id),
      };
    }),
  );
});

// ---------- routing rules ----------
const RULE_FIELDS = ["name", "match_number", "strategy", "team", "owner_staff_id", "ring_seconds", "max_attempts", "fallback_type", "fallback_target", "office_hours", "enabled"];
route("GET", "/api/rules", LEADS, () => json(db.query("SELECT * FROM rules ORDER BY name").all()));
route("POST", "/api/rules", ADMIN, async (req, _p, u) => {
  const b = await body(req);
  if (!b.name || !b.match_number) return fail(400, "Name and number are required");
  if (b.office_hours) {
    try {
      JSON.parse(b.office_hours);
    } catch {
      return fail(400, "Office hours must be JSON like {\"mon\":[\"09:30\",\"18:30\"]}");
    }
  }
  const vals = RULE_FIELDS.map((k) => (b[k] === "" ? null : b[k] ?? null));
  vals[1] = toE164(b.match_number) ?? String(b.match_number).trim();
  try {
    const r = db
      .query(`INSERT INTO rules(${RULE_FIELDS.join(",")}) VALUES (${RULE_FIELDS.map(() => "?").join(",")})`)
      .run(...vals.map((v, i) => (v === null && ["strategy", "ring_seconds", "max_attempts", "fallback_type", "enabled"].includes(RULE_FIELDS[i]!) ? defaults[RULE_FIELDS[i]!] : v)) as any[]);
    addLog("audit", `Created routing rule ${b.name}`, b, u!.username);
    return json({ id: Number(r.lastInsertRowid) });
  } catch (e) {
    return fail(409, String(e).includes("UNIQUE") ? "That number already has a rule" : String(e));
  }
});
const defaults: Record<string, unknown> = { strategy: "in_turn", ring_seconds: 20, max_attempts: 3, fallback_type: "none", enabled: 1 };
route("PUT", "/api/rules/:id", ADMIN, async (req, p, u) => {
  const b = await body(req);
  const fields = RULE_FIELDS.filter((k) => k in b);
  if (!fields.length) return json({ ok: true });
  const vals = fields.map((k) => (k === "match_number" ? toE164(b[k]) ?? String(b[k]).trim() : b[k] === "" ? null : b[k]));
  db.query(`UPDATE rules SET ${fields.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...(vals as any[]), p.id!);
  addLog("audit", `Updated routing rule #${p.id}`, b, u!.username);
  return json({ ok: true });
});
route("DELETE", "/api/rules/:id", ADMIN, (_r, p, u) => {
  db.query("DELETE FROM rules WHERE id = ?").run(p.id!);
  addLog("audit", `Deleted routing rule #${p.id}`, null, u!.username);
  return json({ ok: true });
});

// ---------- calls, recordings, log ----------
route("GET", "/api/calls", ANY, (req, _p, u) => {
  const days = Math.min(90, Number(new URL(req.url).searchParams.get("days") ?? 7));
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const scope = u!.role === "staff" ? "AND c.staff_id = ?" : u!.role === "lead" ? "AND (s.team = ? OR c.staff_id IS NULL)" : "";
  const args: any[] = [since];
  if (u!.role === "staff") args.push(u!.id);
  if (u!.role === "lead") args.push(u!.team);
  return json(
    db
      .query(
        `SELECT c.*, s.name staff_name, cu.name customer_name, r.id recording_id
         FROM calls c LEFT JOIN staff s ON s.id = c.staff_id LEFT JOIN customers cu ON cu.phone = c.customer_number
         LEFT JOIN recordings r ON r.vonage_call_id = c.vonage_call_id
         WHERE c.started_at >= ? ${scope} ORDER BY c.started_at DESC LIMIT 2000`,
      )
      .all(...args),
  );
});
route("GET", "/api/missed", LEADS, () => json(missedNotReturned()));
// One list for calls and recordings. Staff with "My calls" switched on get only their own.
route("GET", "/api/history", ANY, (req, _p, u) => {
  const q = new URL(req.url).searchParams;
  const offset = Math.max(0, Number(q.get("offset")) || 0);
  return json({ ...history(u!, q, 100, offset, extsOf(q.get("line"))), ...(offset === 0 && u!.role !== "staff" ? { lines: lineChoices() } : {}) });
});
route("GET", "/api/history/export", ANY, (req, _p, u) => {
  addLog("audit", "Downloaded the call list", null, u!.username);
  return new Response(historyCsv(u!, new URL(req.url).searchParams, extsOf(new URL(req.url).searchParams.get("line"))), { headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store" } });
});
route("GET", "/api/history/audio/:id", ANY, async (req, p, u) => {
  const rec = recordingFor(u!, p.id!);
  if (!rec) return fail(404, "Not one of your recordings");
  const download = new URL(req.url).searchParams.has("download");
  const res = await vonage.recordingAudio(rec.id);
  addLog("audit", `${download ? "Downloaded" : "Played"} recording ${rec.file}`, { id: rec.id }, u!.username);
  return new Response(res.body, { headers: { "Content-Type": res.headers.get("content-type") ?? "audio/mpeg", "X-File-Name": encodeURIComponent(rec.file), "Cache-Control": "no-store" } });
});
route("GET", "/api/log", ADMIN, (req) => {
  const level = new URL(req.url).searchParams.get("level");
  return json(db.query(`SELECT * FROM log ${level ? "WHERE level = ?" : ""} ORDER BY id DESC LIMIT 500`).all(...(level ? [level] : [])));
});

// ---------- incoming calls, the simple way: one card per extension ----------
const STRATEGIES = ["ordered", "in_turn", "least_busy", "sticky_then_in_turn"];

route("GET", "/api/routing", LEADS, () => {
  const rules = db.query("SELECT * FROM rules ORDER BY CAST(match_number AS INTEGER), match_number").all() as Rule[];
  const staff = (db.query("SELECT * FROM staff WHERE role IN ('staff','lead') AND active = 1 ORDER BY name").all() as Staff[]).map(publicStaff);
  const numbers = new Map((db.query("SELECT extension, number, name FROM rollout").all() as { extension: string; number: string | null; name: string | null }[]).map((r) => [r.extension, r]));
  return json({
    staff,
    rules: rules.map((r) => ({
      ...r,
      company_number: numbers.get(r.match_number)?.number ?? null,
      vonage_user: numbers.get(r.match_number)?.name ?? null,
      members: ruleMembers(r.id).map(publicStaff),
    })),
  });
});

route("PUT", "/api/routing/:id", ADMIN, async (req, p, u) => {
  const r = db.query("SELECT * FROM rules WHERE id = ?").get(p.id!) as Rule | null;
  if (!r) return fail(404, "Not found");
  const b = await body(req);
  const said: string[] = [];
  if ("enabled" in b) {
    db.query("UPDATE rules SET enabled = ? WHERE id = ?").run(b.enabled ? 1 : 0, r.id);
    said.push(b.enabled ? "switched ON" : "switched OFF");
  }
  if (b.strategy && STRATEGIES.includes(b.strategy)) {
    db.query("UPDATE rules SET strategy = ? WHERE id = ?").run(b.strategy, r.id);
    said.push(`order: ${b.strategy}`);
  }
  if (b.ring_seconds && [10, 15, 20, 25, 30, 45, 60].includes(Number(b.ring_seconds))) {
    db.query("UPDATE rules SET ring_seconds = ? WHERE id = ?").run(Number(b.ring_seconds), r.id);
    said.push(`ring ${b.ring_seconds}s`);
  }
  if (["desk_first", "away", "always"].includes(b.when_mode)) {
    db.query("UPDATE rules SET when_mode = ? WHERE id = ?").run(b.when_mode, r.id);
    said.push(`when: ${b.when_mode}`);
  }
  if (b.desk_seconds && [5, 10, 15, 20, 25, 30].includes(Number(b.desk_seconds))) {
    db.query("UPDATE rules SET desk_seconds = ? WHERE id = ?").run(Number(b.desk_seconds), r.id);
    said.push(`desk ${b.desk_seconds}s`);
  }
  if (b.fallback === "extension" || b.fallback === "none") {
    db.query("UPDATE rules SET fallback_type = ?, fallback_target = ? WHERE id = ?").run(b.fallback, b.fallback === "extension" ? r.match_number : null, r.id);
    said.push(b.fallback === "extension" ? "unanswered: back to the extension" : "unanswered: leave it");
  }
  if (Array.isArray(b.members)) {
    const ids = b.members.map(Number).filter((id: number) => db.query("SELECT 1 FROM staff WHERE id = ? AND active = 1").get(id));
    setMembers(r.id, ids);
    said.push(`people: ${ids.length}`);
  }
  addLog("audit", `Incoming calls ext ${r.match_number}: ${said.join(", ") || "no change"}`, null, u!.username);
  return json({ ok: true });
});

// ---------- forwarding: leave cover and "if X doesn't answer, call Y" (admins; leads for their own team) ----------
const fwd = (u: Staff, f: () => void) => {
  try { f(); return json(forwardingView(u)); } catch (e) { return fail(400, String(e instanceof Error ? e.message : e)); }
};
route("GET", "/api/forwarding", LEADS, (_r, _p, u) => json(forwardingView(u!)));
route("POST", "/api/forwarding/leave", LEADS, async (req, _p, u) => { const b = await body(req); return fwd(u!, () => startForward(u!, b as any)); });
route("DELETE", "/api/forwarding/leave/:id", LEADS, (_r, p, u) => fwd(u!, () => stopForward(u!, Number(p.id))));
route("PUT", "/api/forwarding/noanswer", LEADS, async (req, _p, u) => { const b = await body(req); return fwd(u!, () => setNoAnswer(u!, b as any)); });
route("DELETE", "/api/forwarding/noanswer/:id", LEADS, (_r, p, u) => fwd(u!, () => removeNoAnswer(u!, Number(p.id))));

// ---------- rollout: switching numbers over one by one ----------
const STAGES = ["not_started", "sim_added", "app_ready", "outbound_ok", "inbound_ok", "live", "paused"] as const;

type RolloutRow = {
  extension: string; name: string | null; login: string | null; number: string | null; staff_id: number | null;
  stage: string; notes: string | null; source: string; updated_at: string | null; updated_by: string | null;
};

/** Rollout rows with what the switch can see for itself: app signed in, a tap call moved, an inbound rule. */
function rolloutRows() {
  const rows = db.query("SELECT * FROM rollout").all() as RolloutRow[];
  const staff = new Map((db.query("SELECT * FROM staff").all() as Staff[]).map((s) => [s.id, s]));
  const appIn = new Set((db.query("SELECT DISTINCT actor FROM log WHERE message = 'app sign-in' AND actor IS NOT NULL").all() as { actor: string }[]).map((r) => r.actor));
  const tapOk = new Map(
    (db.query("SELECT staff_id, MAX(started_at) at FROM calls WHERE source = 'tap' AND vonage_call_id NOT LIKE 'tap-%' AND result != 'failed' GROUP BY staff_id").all() as { staff_id: number; at: string }[]).map((r) => [r.staff_id, r.at]),
  );
  const rules = db.query("SELECT match_number, enabled FROM rules").all() as { match_number: string; enabled: number }[];
  // Move a line forward by itself when the switch has seen the next step happen (never backwards, never out of "paused").
  const order = ["not_started", "sim_added", "app_ready", "outbound_ok"];
  for (const r of rows) {
    const s = r.staff_id ? staff.get(r.staff_id) : undefined;
    if (!s || !order.includes(r.stage)) continue;
    const reached = tapOk.has(s.id) ? "outbound_ok" : appIn.has(s.username) ? "app_ready" : s.mobile ? "sim_added" : "not_started";
    if (order.indexOf(reached) > order.indexOf(r.stage)) {
      db.query("UPDATE rollout SET stage = ? WHERE extension = ?").run(reached, r.extension);
      addLog("info", `Rollout ext ${r.extension}: moved to ${reached} (seen by the switch)`);
      r.stage = reached;
    }
  }
  return rows
    .map((r) => {
      const s = r.staff_id ? staff.get(r.staff_id) : undefined;
      const rule = rules.find((x) => x.match_number === r.extension || (r.number && sameNumber(x.match_number, r.number)));
      return {
        ...r,
        staff: s ? { id: s.id, username: s.username, name: s.name, mobile: s.mobile, vonage_number: s.vonage_number, active: s.active } : null,
        seen: {
          sim: !!s?.mobile,
          app: !!s && appIn.has(s.username),
          outbound: s ? tapOk.get(s.id) ?? null : null,
          inbound_rule: rule ? (rule.enabled ? "on" : "off") : null,
        },
      };
    })
    .sort((a, b) => Number(a.extension) - Number(b.extension) || a.extension.localeCompare(b.extension));
}

route("GET", "/api/rollout", ADMIN, () => {
  const rows = rolloutRows();
  const last = rows.filter((r) => r.updated_at).sort((a, b) => b.updated_at!.localeCompare(a.updated_at!))[0] ?? null;
  return json({ stages: STAGES, rows, lastTouched: last ? { extension: last.extension, at: last.updated_at, by: last.updated_by, stage: last.stage } : null });
});

let reloadedOnce = false;
/** Extensions to pick from when adding staff: cached from Vonage (loaded on first use or with ?refresh=1). */
route("GET", "/api/extension-choices", ADMIN, async (req, _p, u) => {
  const refresh = new URL(req.url).searchParams.get("refresh") === "1";
  const count = (db.query("SELECT COUNT(*) n FROM rollout").get() as { n: number }).n;
  const blanks = (db.query("SELECT COUNT(*) n FROM rollout WHERE number IS NULL").get() as { n: number }).n;
  // Reload once per run if numbers are missing (e.g. after the [object Object] clean-up).
  if (refresh || count === 0 || (blanks > 0 && !reloadedOnce)) {
    reloadedOnce = true;
    try { await syncExtensions(u!.username); } catch (e) { if (count === 0) return fail(502, `Couldn't load extensions from Vonage: ${e}`); }
  }
  const users = db.query("SELECT extension, name FROM staff WHERE extension IS NOT NULL AND active = 1").all() as { extension: string; name: string }[];
  const rows = (db.query("SELECT extension, name, number FROM rollout ORDER BY CAST(extension AS INTEGER), extension").all() as { extension: string; name: string | null; number: string | null }[])
    .map((r) => ({ ...r, used_by: users.filter((x) => x.extension === r.extension).map((x) => x.name) }));
  return json(rows);
});

async function syncExtensions(actor: string) {
  const [ext, users] = await Promise.all([vonage.extensions(), vonage.users()]);
  const byUser = new Map(users.map((x: any) => [x.id, x]));
  let added = 0;
  const up = db.query(
    `INSERT INTO rollout(extension, name, login, number, source) VALUES (?,?,?,?, 'vonage')
     ON CONFLICT(extension) DO UPDATE SET name = excluded.name, login = excluded.login, number = COALESCE(excluded.number, CASE WHEN rollout.number LIKE '%object%' THEN NULL ELSE rollout.number END)`,
  );
  for (const e of ext) {
    const user: any = byUser.get(e.user?.id ?? e.user) ?? e.user ?? {};
    const extension = String(e.extension_number ?? "").trim();
    if (!extension) continue;
    const before = db.query("SELECT 1 FROM rollout WHERE extension = ?").get(extension);
    const num = didText((e.dids ?? [])[0]);
    up.run(extension, [user.first_name, user.last_name].filter(Boolean).join(" ") || user.login_name || null, user.login_name ?? null, num ? toE164(String(num)) ?? String(num) : null);
    if (!before) added++;
  }
  // Link staff already set up by hand (same extension) so earlier work shows as done.
  db.exec(`UPDATE rollout SET staff_id = (SELECT id FROM staff WHERE staff.extension = rollout.extension AND staff.role IN ('staff','lead') ORDER BY id LIMIT 1)
           WHERE staff_id IS NULL AND EXISTS (SELECT 1 FROM staff WHERE staff.extension = rollout.extension AND staff.role IN ('staff','lead'))`);
  db.exec(`UPDATE rollout SET stage = 'sim_added' WHERE stage = 'not_started' AND staff_id IN (SELECT id FROM staff WHERE mobile IS NOT NULL)`);
  addLog("audit", `Rollout list refreshed from Vonage: ${ext.length} extensions, ${added} new`, null, actor);
  return { total: ext.length, added };
}

/** Pull every extension and its number from Vonage; keeps stages, SIMs and notes already entered. */
route("POST", "/api/rollout/sync", ADMIN, async (_r, _p, u) => json(await syncExtensions(u!.username)));

/** Add a line by hand (e.g. if Vonage can't be reached). */
route("POST", "/api/rollout", ADMIN, async (req, _p, u) => {
  const b = await body(req);
  const extension = String(b.extension ?? "").trim();
  if (!extension) return fail(400, "Extension is required");
  try {
    db.query("INSERT INTO rollout(extension, name, number, notes, source, updated_at, updated_by) VALUES (?,?,?,?, 'manual', ?, ?)").run(
      extension, b.name || null, b.number ? toE164(b.number) ?? b.number : null, b.notes || null, nowIso(), u!.username,
    );
  } catch (e) {
    return fail(409, String(e).includes("UNIQUE") ? `Extension ${extension} is already in the list` : String(e));
  }
  addLog("audit", `Rollout: added extension ${extension} by hand`, null, u!.username);
  return json({ ok: true });
});

/**
 * Change one line: SIM, company number, stage, notes, sign-in. Entering a SIM creates (or updates) the
 * staff member for that extension, so the app can sign in with it.
 */
route("PUT", "/api/rollout/:ext", ADMIN, async (req, p, u) => {
  const r = db.query("SELECT * FROM rollout WHERE extension = ?").get(p.ext!) as RolloutRow | null;
  if (!r) return fail(404, "Extension not in the list");
  const b = await body(req);
  if (b.password && String(b.password).length < 12) return fail(400, SHORT);
  const changes: string[] = [];
  let staffId = r.staff_id;
  let newPassword: string | null = null;

  if ("number" in b) {
    const n = b.number ? toE164(b.number) : null;
    if (b.number && !n) return fail(400, "Company number is not valid");
    db.query("UPDATE rollout SET number = ? WHERE extension = ?").run(n, r.extension);
    r.number = n;
    changes.push("number");
  }
  if ("name" in b) {
    db.query("UPDATE rollout SET name = ? WHERE extension = ?").run(b.name || null, r.extension);
    r.name = b.name || null;
    changes.push("name");
  }

  if ("sim" in b || b.password || b.username) {
    const sim = "sim" in b ? (b.sim ? toE164(b.sim) : null) : undefined;
    if (b.sim && !sim) return fail(400, "SIM number is not valid");
    const existing = staffId ? (db.query("SELECT * FROM staff WHERE id = ?").get(staffId) as Staff | null) : null;
    try {
      if (existing) {
        const f: Record<string, unknown> = { extension: r.extension, vonage_number: r.number, name: r.name || existing.name, active: 1 };
        if (sim !== undefined && sim !== existing.mobile) { f.mobile = seal(sim); f.mobile_from = null; f.mobile_ok_at = null; }
        if (b.password) f.password_hash = await hashPassword(String(b.password));
        db.query(`UPDATE staff SET ${Object.keys(f).map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...(Object.values(f) as any[]), existing.id);
        if (b.password) db.query("DELETE FROM sessions WHERE staff_id = ?").run(existing.id);
      } else {
        if (!sim) return fail(400, "Enter the staff member's SIM number first");
        const username = String(b.username || `ext${r.extension}`).trim().toLowerCase();
        newPassword = b.password ? String(b.password) : newPassword12();
        const ins = db
          .query("INSERT INTO staff(name, username, password_hash, role, extension, vonage_number, mobile, status) VALUES (?,?,?,?,?,?,?,?)")
          .run(r.name || `Extension ${r.extension}`, username, await hashPassword(newPassword), "staff", r.extension, r.number, seal(sim), "available");
        staffId = Number(ins.lastInsertRowid);
        db.query("UPDATE rollout SET staff_id = ? WHERE extension = ?").run(staffId, r.extension);
        if (r.stage === "not_started") b.stage = b.stage ?? "sim_added";
        if (b.password) newPassword = null; // they typed it, no need to show it back
      }
    } catch (e) {
      return fail(409, String(e).includes("UNIQUE") ? "That SIM or username is already used by another staff member" : String(e));
    }
    changes.push("sign-in/SIM");
  }

  if (b.stage) {
    if (!STAGES.includes(b.stage)) return fail(400, "Unknown stage");
    db.query("UPDATE rollout SET stage = ? WHERE extension = ?").run(b.stage, r.extension);
    changes.push(`stage ${b.stage}`);
  }
  if ("notes" in b) {
    db.query("UPDATE rollout SET notes = ? WHERE extension = ?").run(b.notes || null, r.extension);
    changes.push("notes");
  }
  if (staffId) ensureRuleForStaff(staffId, u!.username);
  db.query("UPDATE rollout SET updated_at = ?, updated_by = ? WHERE extension = ?").run(nowIso(), u!.username, r.extension);
  addLog("audit", `Rollout ext ${r.extension}: ${changes.join(", ") || "touched"}`, null, u!.username);
  const row = rolloutRows().find((x) => x.extension === r.extension);
  return json({ row, newPassword, username: row?.staff?.username ?? null });
});

/** Take an extension back out: removes its staff sign-in (and inbound rule if asked), keeps the line in the list. */
route("DELETE", "/api/rollout/:ext", ADMIN, (req, p, u) => {
  const r = db.query("SELECT * FROM rollout WHERE extension = ?").get(p.ext!) as RolloutRow | null;
  if (!r) return fail(404, "Extension not in the list");
  const mode = new URL(req.url).searchParams.get("mode") ?? "reset"; // reset | remove
  if (r.staff_id) {
    const s = db.query("SELECT username FROM staff WHERE id = ?").get(r.staff_id) as { username: string } | null;
    db.query("DELETE FROM sessions WHERE staff_id = ?").run(r.staff_id);
    db.query("UPDATE calls SET staff_id = NULL WHERE staff_id = ?").run(r.staff_id);
    db.query("UPDATE rules SET owner_staff_id = NULL WHERE owner_staff_id = ?").run(r.staff_id);
    db.query("UPDATE customers SET last_staff_id = NULL WHERE last_staff_id = ?").run(r.staff_id);
    db.query("DELETE FROM forwards WHERE staff_id = ?1 OR target = 's:' || ?1").run(r.staff_id);
    db.query("DELETE FROM no_answer WHERE staff_id = ?1 OR target = 's:' || ?1").run(r.staff_id);
    db.query("DELETE FROM staff WHERE id = ?").run(r.staff_id);
    addLog("audit", `Rollout ext ${r.extension}: removed staff sign-in ${s?.username ?? r.staff_id}`, null, u!.username);
  }
  if (mode === "remove") db.query("DELETE FROM rollout WHERE extension = ?").run(r.extension);
  else db.query("UPDATE rollout SET staff_id = NULL, stage = 'not_started', updated_at = ?, updated_by = ? WHERE extension = ?").run(nowIso(), u!.username, r.extension);
  addLog("audit", `Rollout ext ${r.extension}: ${mode === "remove" ? "removed from the list" : "reset to not started"}`, null, u!.username);
  return json({ ok: true });
});

route("GET", "/api/rollout/export", ADMIN, (_r, _p, u) => {
  const cell = (v: unknown) => {
    const t = String(v ?? "");
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const head = ["Extension", "Name", "Company number", "Staff SIM", "App username", "Stage", "App signed in", "Outbound test OK", "Inbound rule", "Notes", "Last change", "Changed by"];
  const lines = rolloutRows().map((r) =>
    [r.extension, r.name, r.number, r.staff?.mobile, r.staff?.username, r.stage, r.seen.app ? "yes" : "no", r.seen.outbound ?? "", r.seen.inbound_rule ?? "", r.notes, r.updated_at, r.updated_by].map(cell).join(","),
  );
  addLog("audit", "Rollout exported to CSV", null, u!.username);
  return new Response("\uFEFF" + [head.join(","), ...lines].join("\r\n"), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="rollout-${new Date().toISOString().slice(0, 10)}.csv"` },
  });
});

// ---------- recordings for the app: only the signed-in staff member's own calls ----------
// Same rule as the dashboard: whoever took or made the call, else the extension it belongs to. Exact matches only.
function ownRecordingsWhere(u: Staff): { sql: string; args: (string | number)[] } {
  return {
    sql: `r.vonage_call_id IN (SELECT vonage_call_id FROM calls WHERE staff_id = ?${u.extension && u.role !== "admin" ? ` OR ${OWNER} = ?` : ""})`,
    args: u.extension && u.role !== "admin" ? [u.id, u.extension] : [u.id],
  };
}

route("GET", "/api/app/recordings", ANY, (req, _p, u) => {
  const { sql, args } = ownRecordingsWhere(u!);
  const rows = db
    .query(
      `SELECT r.id, r.direction, r.caller, r.dialled, r.started_at, r.duration_s, cu.name customer_name
       FROM recordings r LEFT JOIN customers cu ON cu.phone = ('+' || REPLACE(REPLACE(CASE WHEN r.direction = 'INBOUND' THEN r.caller ELSE r.dialled END, '+', ''), ' ', ''))
       WHERE ${sql} ORDER BY r.started_at DESC LIMIT 200`,
    )
    .all(...args) as any[];
  // A colleague's own SIM number stays private: show the name instead.
  const names = privateNames(), me = last10(String(u!.mobile ?? "x"));
  for (const r of rows) for (const k of ["caller", "dialled"]) {
    const n = String(r[k] ?? "").replace(/\D/g, ""), mate = n.length >= 10 && last10(n) !== me ? names.get(last10(n)) : null;
    if (mate) { r[k] = mate; r.customer_name = mate; }
  }
  return json({ recordings: rows });
});

route("GET", "/api/app/recordings/:id/audio", ANY, async (_req, p, u) => {
  const { sql, args } = ownRecordingsWhere(u!);
  const own = db.query(`SELECT r.id FROM recordings r WHERE r.id = ? AND ${sql}`).get(p.id!, ...args);
  if (!own) return fail(404, "Not one of your recordings");
  addLog("audit", `App played/downloaded recording ${p.id}`, null, u!.username);
  const res = await vonage.recordingAudio(p.id!);
  return new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "audio/mpeg",
      "Content-Disposition": `attachment; filename="recording-${p.id}.mp3"`,
      "Cache-Control": "no-store",
    },
  });
});

// ---------- chat, for the app and for the dashboard (leads and admins) ----------
const chatty = (f: (req: Request, p: Record<string, string>, u: User) => unknown): Handler => async (req, p, u) => {
  try { const r = await f(req, p, u!); return r instanceof Response ? r : json(r); }
  catch (e) { if (e instanceof ChatError || e instanceof DeskError) return fail(e.status, e.message); throw e; }
};
const qn = (req: Request, k: string) => Math.max(0, Math.floor(Number(new URL(req.url).searchParams.get(k)) || 0));
route("GET", "/api/app/people", ANY, chatty((_r, _p, u) => ({ people: colleagues(u) })));
route("GET", "/api/app/chat", ANY, chatty((_r, _p, u) => ({ chats: listChats(u), invites: invites(u), about: (u as any).about ?? null, canAnnounce: u.role !== "staff", teams: u.role !== "staff" ? teamList() : [] })));
route("GET", "/api/app/chat/wait", ANY, chatty((req, _p, u) => wait(u, qn(req, "since"), Math.min(110, qn(req, "seconds")) * 1000, qn(req, "rev"), qn(req, "inv"), new URL(req.url).searchParams.has("call") ? qn(req, "call") : Infinity)));
route("GET", "/api/app/incoming", ANY, chatty((_r, _p, u) => ({ call: incomingFor(u) })));
route("POST", "/api/app/chat/open", ANY, chatty(async (req, _p, u) => ({ id: openDm(u, Number((await body(req)).staff_id)) })));
route("GET", "/api/app/chat/:id", ANY, chatty((req, p, u) => readChat(u, Number(p.id), { before: qn(req, "before"), after: qn(req, "after") })));
route("POST", "/api/app/chat/:id", ANY, chatty(async (req, p, u) => { const b = await body(req); return send(u, Number(p.id), b.text, b.nonce, b.team, { media: b.media, reply: b.reply }); }));
route("POST", "/api/app/message/:id/react", ANY, chatty(async (req, p, u) => react(u, Number(p.id), (await body(req)).emoji)));
route("GET", "/api/app/message/:id/info", ANY, chatty((_r, p, u) => messageInfo(u, Number(p.id))));
route("DELETE", "/api/app/message/:id", ANY, chatty((_r, p, u) => removeMessage(u, Number(p.id))));
route("POST", "/api/app/groups", ANY, chatty(async (req, _p, u) => makeGroup(u, await body(req))));
route("GET", "/api/app/groups/:id", ANY, chatty((_r, p, u) => groupInfo(u, Number(p.id))));
route("PUT", "/api/app/groups/:id", ANY, chatty(async (req, p, u) => renameGroup(u, Number(p.id), (await body(req)).name)));
route("POST", "/api/app/groups/:id/invite", ANY, chatty(async (req, p, u) => invite(u, Number(p.id), (await body(req)).ids)));
route("POST", "/api/app/groups/:id/answer", ANY, chatty(async (req, p, u) => answerInvite(u, Number(p.id), !!(await body(req)).yes)));
route("POST", "/api/app/groups/:id/leave", ANY, chatty(async (req, p, u) => leaveGroup(u, Number(p.id), Number((await body(req)).staff_id) || undefined)));
route("POST", "/api/app/about", ANY, chatty(async (req, _p, u) => setAbout(u, (await body(req)).text)));
route("POST", "/api/app/media", ANY, chatty((req, _p, u) => upload(u, req, new URL(req.url).searchParams)));
route("GET", "/api/app/media/:id", ANY, chatty((_r, p, u) => download(u, p.id!)));
route("PUT", "/api/app/media/:id/preview", ANY, chatty(async (req, p, u) => setThumb(u, p.id!, (await body(req)).thumb)));
route("POST", "/api/app/media/:id/got", ANY, chatty((_r, p, u) => gotMedia(u, p.id!)));
route("GET", "/api/app/stories", ANY, chatty((_r, _p, u) => ({ stories: listStories(u) })));
route("POST", "/api/app/stories", ANY, chatty(async (req, _p, u) => addStory(u, await body(req))));
route("POST", "/api/app/stories/:id/seen", ANY, chatty((_r, p, u) => seeStory(u, Number(p.id))));
route("DELETE", "/api/app/stories/:id", ANY, chatty((_r, p, u) => removeStory(u, Number(p.id))));
route("GET", "/api/chats", ADMIN, chatty(() => ({ chats: allChats() })));
route("GET", "/api/chats/:id", ADMIN, chatty((req, p, u) => {
  const r = readChat(u, Number(p.id), { before: qn(req, "before"), after: qn(req, "after") }, true);
  if (r.kind === "dm" && !qn(req, "after") && !qn(req, "before") && !r.canWrite) addLog("audit", `Opened the private chat of ${r.name}`, null, u.username);
  return r;
}));
route("POST", "/api/people/add", ADMIN, chatty(async (req, _p, u) => addPeople(await body(req), u.username)));

// ---------- the office PC app ----------
route("GET", "/api/app/desk/setup", ANY, chatty((_r, _p, u) => ({ ...deskSetup(u), people: deskPeople(u) })));
route("GET", "/api/app/desk/wait", ANY, chatty((req, _p, u) => deskWait(u, qn(req, "rev"), Math.min(50, qn(req, "seconds")) * 1000)));
route("POST", "/api/app/desk/call/:id/move", ANY, chatty(async (req, p, u) => {
  const b = await body(req), c = deskCall(u, p.id!), caller = { number: c.colleague ? null : c.number, name: c.colleague ? c.name ?? undefined : undefined };
  const person = b.extension ? deskPeople(u).find((x) => x.extension === String(b.extension)) : null;
  if (b.extension && !person) throw new DeskError(400, "Choose a colleague from the list");
  if (!b.extension && !u.mobile) throw new DeskError(400, "Your mobile number isn't registered. Ask IT");
  try {
    const how = await handOver(c.id, c.line, person ? { type: "extension", destination: person.extension, name: person.name } : { type: "pstn", destination: u.mobile!, name: u.name, staff: u }, caller);
    logMove(u, c, person ? `${person.name} (ext ${person.extension})` : "their mobile", how);
    return { ok: true };
  } catch (e) { addLog("error", `PC app: moving a call failed: ${e}`, { callId: c.id }, u.username); throw new DeskError(502, "Vonage didn't move the call. Try once more, or answer it here"); }
}));
route("GET", "/api/desk", ADMIN, () => json(sipState()));
route("PUT", "/api/desk", ADMIN, chatty(async (req, _p, u) => setSip(await body(req), u.username)));

// ---------- Android app ----------
// ---------- shared contacts: saved from any phone, seen by everyone ----------
route("POST", "/api/app/customers", ANY, async (req, _p, u) => {
  if (!seesCustomers(u!)) return fail(403, "Contacts open when you get a company number");
  const b = await body(req);
  const phone = toE164(String(b.phone ?? ""));
  const name = String(b.name ?? "").trim().slice(0, 120);
  if (!phone) return fail(400, "Not a valid phone number");
  if (!name) return fail(400, "Enter a name");
  const before = db.query("SELECT name FROM customers WHERE phone = ?").get(phone) as { name: string | null } | null;
  // If the number changed while editing, move the contact to the new number.
  const old = b.oldPhone ? toE164(String(b.oldPhone)) : null;
  if (old && old !== phone) db.query("DELETE FROM customers WHERE phone = ?").run(old);
  db.query(
    `INSERT INTO customers(phone, name, last_staff_id, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(phone) DO UPDATE SET name = excluded.name, last_staff_id = excluded.last_staff_id, updated_at = excluded.updated_at`,
  ).run(phone, name, u!.id, nowIso());
  addLog("audit", before?.name ? `Contact renamed: ${mask(phone)} "${before.name}" -> "${name}"` : `Contact saved: ${mask(phone)} "${name}"`, null, u!.username);
  return json({ ok: true, phone, name, customers: customersForApp(u!) });
});

route("DELETE", "/api/app/customers/:phone", ANY, (_r, p, u) => {
  if (!seesCustomers(u!)) return fail(403, "Contacts open when you get a company number");
  const phone = toE164(decodeURIComponent(p.phone!));
  if (!phone) return fail(400, "Not a valid phone number");
  db.query("UPDATE customers SET name = NULL, updated_at = ? WHERE phone = ?").run(nowIso(), phone);
  addLog("audit", `Contact deleted: ${mask(phone)}`, null, u!.username);
  return json({ ok: true, customers: customersForApp(u!) });
});

route("GET", "/api/app/bootstrap", ANY, (_r, _p, u) => json({ user: publicStaff(u!), config: appConfig(), customers: customersForApp(u!) }));
route("POST", "/api/app/status", ANY, async (req, _p, u) => {
  const b = await body(req);
  if (!["available", "busy", "on_leave", "offline"].includes(b.status)) return fail(400, "Unknown status");
  db.query("UPDATE staff SET status = ?, leave_until = ? WHERE id = ?").run(b.status, b.status === "on_leave" ? b.leave_until ?? null : null, u!.id);
  addLog("audit", `Status ${b.status}`, null, u!.username);
  return json({ ok: true });
});
route("POST", "/api/app/call", ANY, async (req, _p, u) => {
  const b = await body(req);
  addLog("info", `Call request from app: ${u!.name} -> ${b.staff_id ? "a colleague" : mask(String(b.customer ?? ""))}`, null, u!.username);
  if (!config.outbound.allowInternetCallback) {
    addLog("warn", "Call request refused: ALLOW_INTERNET_CALLBACK is not true in .env", null, u!.username);
    return fail(403, "Tap-to-call is turned off on the office switch (ALLOW_INTERNET_CALLBACK=false)");
  }
  try {
    if (!u!.vonage_number && u!.role === "staff") return fail(403, "You don't have a company number yet");
    const mate = b.staff_id ? colleagueNumber(Number(b.staff_id)) : null, to = mate?.number ?? String(b.customer ?? "");
    // One of our own company numbers: never let that person see the caller's own SIM number if it can be avoided.
    const line = config.outbound.callMode === "dialin" ? companyLine(to) : null;
    if (line) {
      if (line.extension === u!.extension) return fail(400, "That is your own company number");
      const sim = simBehind(line);
      if (sim) return json(requestDialin(u!, sim.mobile!, sim.name)); // over the normal phone network: they see the company number
      if (companyFirstOn() && u!.mobile && u!.extension) { await startCompanyFirst(u!, line); return json({ mode: "callback", name: line.name }); }
    }
    if (config.outbound.callMode === "dialin") return json(requestDialin(u!, to, mate?.name));
    const c = await placeCallback(u!, to, "callback");
    return json(mate ? { callId: c.callId, name: mate.name } : c);
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    addLog("error", `Call request failed: ${msg}`, null, u!.username);
    return fail(e instanceof VonageError ? 502 : 400, msg);
  }
});
route("POST", "/api/app/calllog", ANY, async (req, _p, u) => {
  const b = await body(req);
  const entries = Array.isArray(b.entries) ? b.entries.slice(0, 500) : [];
  for (const x of entries) {
    const customer = toE164(String(x.customer ?? ""));
    if (!customer || !x.startedAt) continue;
    if (x.direction === "inbound" && x.method === "switch") continue; // the switch moved that call itself and has the full record
    db.query(
      "INSERT OR IGNORE INTO calls(vonage_call_id, direction, customer_number, staff_id, started_at, duration_s, result, source) VALUES (?,?,?,?,?,?,?,?)",
    ).run(`app-${u!.id}-${x.startedAt}`, x.direction === "inbound" ? "inbound" : "outbound", customer, u!.id, x.startedAt, Number(x.durationS ?? 0), x.result ?? "answered", x.method ?? "dial_through");
  }
  return json({ ok: true, stored: entries.length });
});

let ipOf: ((r: Request) => string | null) | null = null;
export function setIpResolver(f: (r: Request) => string | null) { ipOf = f; }
/**
 * Who is asking, and whether they come from the internet. The tunnel (Tailscale) runs on this PC, so
 * its requests arrive from the PC itself with the real address in a header. Those headers are believed only then.
 */
export function origin(r: Request): { ip: string; remote: boolean } {
  const sock = (ipOf ? ipOf(r) : null) ?? "?";
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(sock)) return { ip: sock, remote: false };
  const fwd = r.headers.get("x-forwarded-for")?.split(",").pop()?.trim();
  const host = (r.headers.get("host") ?? "").replace(/:\d+$/, "");
  const remote = !!fwd || !!r.headers.get("tailscale-funnel-request") || !["localhost", "127.0.0.1", "[::1]", ""].includes(host);
  return { ip: fwd || sock, remote };
}

export async function handle(req: Request): Promise<Response> {
  const res = await answer(req);
  try {
    res.headers.set("X-Content-Type-Options", "nosniff");
    res.headers.set("X-Frame-Options", "DENY");
    res.headers.set("Referrer-Policy", "no-referrer");
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    if (origin(req).remote) res.headers.set("Strict-Transport-Security", "max-age=31536000");
  } catch { /* some responses can't be changed */ }
  return res;
}

async function answer(req: Request): Promise<Response> {
  const url = new URL(req.url);
  // Only chat media may be large, and only from someone signed in.
  if (Number(req.headers.get("content-length") ?? 0) > 2 * 1024 * 1024 && !(url.pathname === "/api/app/media" && sessionUser(req))) return fail(413, "Too large");
  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    return new Response(dashboardHtml as unknown as string, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = r.pattern.exec(url.pathname);
    if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)]));
    let user: User | null = null;
    if (r.roles) {
      user = sessionUser(req);
      if (!user) return fail(401, "Please sign in");
      if (!r.roles.includes(user.role)) return fail(403, "Not allowed for your role");
      if (user.kind === "app" && !url.pathname.startsWith("/api/app/") && !["/api/me", "/api/logout", "/api/calls"].includes(url.pathname)) {
        return fail(403, "Not available in the app");
      }
      // Staff on the web only get their own calls page, and only while it is switched on for them.
      if (user.kind === "dashboard" && user.role === "staff") {
        if (!user.own_history) return fail(401, "Your web page was switched off");
        if (!url.pathname.startsWith("/api/history") && !["/api/me", "/api/logout"].includes(url.pathname)) return fail(403, "Not available on your page");
      }
      if (user.kind === "app" && !req.headers.get("x-background")) {
        try { notePresence(user, req, origin(req).ip); } catch { /* never block a call over this */ }
      }
    }
    try {
      return await r.handler(req, params, user);
    } catch (e) {
      addLog("error", `${req.method} ${url.pathname}: ${e}`);
      return fail(500, origin(req).remote ? "Something went wrong on the switch. The log has the details" : String(e instanceof Error ? e.message : e));
    }
  }
  return fail(404, "Not found");
}
