/** HTTP API for the dashboard and the Android app, plus the dashboard page itself. */
import dashboardHtml from "../public/index.html" with { type: "text" };
import { createSession, dropSession, hashPassword, publicStaff, sessionUser, verifyPassword } from "./auth";
import { config, envFile, sharepointEnabled, zohoEnabled } from "./config";
import { addLog, db, nowIso, type Staff } from "./db";
import { addPendingCall, engineState } from "./engine";
import { mask, toE164 } from "./phone";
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
function requestDialin(staff: Staff, customerRaw: string) {
  const customer = toE164(customerRaw);
  if (!customer) throw new Error("Not a valid customer number");
  if (!staff.mobile) throw new Error("Your mobile number is not set in the dashboard");
  const dial = staff.vonage_number || config.vonage.dialInNumber;
  if (!dial) throw new Error("No company number to call: set this staff member's Vonage number in the dashboard");
  const ins = db
    .query("INSERT INTO calls(vonage_call_id, direction, customer_number, staff_id, started_at, result, source) VALUES (?,?,?,?,?,?,?)")
    .run(`tap-${Date.now()}-${staff.id}`, "outbound", customer, staff.id, nowIso(), "requested", "tap");
  addPendingCall({ staffId: staff.id, staffName: staff.name, customer, callerId: staff.vonage_number ?? "", dbId: Number(ins.lastInsertRowid) }, staff.mobile);
  addLog("info", `Tap-to-call: waiting for ${staff.name}'s phone to call ${mask(dial)}, then moving it to ${mask(customer)}`, null, staff.username);
  return { mode: "dialin", dial, customer };
}

function appConfig() {
  return {
    dialThroughNumber: config.outbound.accessNumber || null,
    dialThroughTemplate: config.outbound.accessTemplate,
    callbackAvailable: vonage.configured() && config.outbound.allowInternetCallback,
  };
}

function customersForApp() {
  return db.query("SELECT phone, name FROM customers WHERE name IS NOT NULL ORDER BY name LIMIT 5000").all();
}

// ---------- sign-in ----------
route("POST", "/api/login", null, async (req) => {
  const b = await body(req);
  const kind = b.kind === "app" ? "app" : "dashboard";
  const s = db.query("SELECT * FROM staff WHERE username = ? AND active = 1").get(String(b.username ?? "").trim().toLowerCase()) as Staff | null;
  if (!s || !(await verifyPassword(String(b.password ?? ""), s.password_hash))) {
    addLog("audit", `Failed ${kind} sign-in for ${b.username}`);
    return fail(401, "Wrong username or password");
  }
  if (kind === "dashboard" && s.role === "staff") return fail(403, "Staff sign in with the Android app");
  const token = createSession(s.id, kind);
  addLog("audit", `${kind} sign-in`, null, s.username);
  return json({ token, user: publicStaff(s), ...(kind === "app" ? { config: appConfig(), customers: customersForApp() } : {}) });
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
route("GET", "/api/live", LEADS, () => json({ calls: engineState.liveCalls, switching: engineState.tracked() }));

// ---------- staff ----------
route("GET", "/api/staff", LEADS, () => json((db.query("SELECT * FROM staff ORDER BY name").all() as Staff[]).map(publicStaff)));
route("POST", "/api/staff", ADMIN, async (req, _p, u) => {
  const b = await body(req);
  if (!b.name || !b.username || !b.password) return fail(400, "Name, username and password are required");
  const mobile = b.mobile ? toE164(b.mobile) : null;
  if (b.mobile && !mobile) return fail(400, "Mobile number is not valid");
  try {
    const r = db
      .query("INSERT INTO staff(name, username, password_hash, role, team, extension, vonage_number, mobile, status) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(
        b.name,
        String(b.username).trim().toLowerCase(),
        await hashPassword(String(b.password)),
        ["admin", "lead", "staff"].includes(b.role) ? b.role : "staff",
        b.team || null,
        b.extension || null,
        b.vonage_number ? toE164(b.vonage_number) : null,
        mobile,
        "available",
      );
    addLog("audit", `Created staff ${b.username}`, null, u!.username);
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
  const fields: Record<string, unknown> = {};
  for (const k of ["name", "role", "team", "extension", "status", "leave_until", "active"]) if (k in b) fields[k] = b[k] === "" ? null : b[k];
  if ("mobile" in b) {
    const m = b.mobile ? toE164(b.mobile) : null;
    if (b.mobile && !m) return fail(400, "Mobile number is not valid");
    fields.mobile = m;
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
        number: (e.dids ?? [])[0] ?? e.caller_id ?? null,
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
route("GET", "/api/recordings", LEADS, (req) => {
  const q = new URL(req.url).searchParams.get("q")?.replace(/\D/g, "") ?? "";
  return json(
    db
      .query(
        `SELECT r.*, s.name staff_name FROM recordings r LEFT JOIN calls c ON c.vonage_call_id = r.vonage_call_id LEFT JOIN staff s ON s.id = c.staff_id
         ${q ? "WHERE r.caller LIKE ? OR r.dialled LIKE ?" : ""} ORDER BY r.started_at DESC LIMIT 500`,
      )
      .all(...(q ? [`%${q}%`, `%${q}%`] : [])),
  );
});
route("GET", "/api/recordings/:id/audio", LEADS, async (req, p, u) => {
  addLog("audit", `Played recording ${p.id}`, null, u!.username);
  const res = await vonage.recordingAudio(p.id!);
  return new Response(res.body, { headers: { "Content-Type": res.headers.get("content-type") ?? "audio/mpeg", "Cache-Control": "no-store" } });
});
route("GET", "/api/log", ADMIN, (req) => {
  const level = new URL(req.url).searchParams.get("level");
  return json(db.query(`SELECT * FROM log ${level ? "WHERE level = ?" : ""} ORDER BY id DESC LIMIT 500`).all(...(level ? [level] : [])));
});

// ---------- Android app ----------
route("GET", "/api/app/bootstrap", ANY, (_r, _p, u) => json({ user: publicStaff(u!), config: appConfig(), customers: customersForApp() }));
route("POST", "/api/app/status", ANY, async (req, _p, u) => {
  const b = await body(req);
  if (!["available", "busy", "on_leave", "offline"].includes(b.status)) return fail(400, "Unknown status");
  db.query("UPDATE staff SET status = ?, leave_until = ? WHERE id = ?").run(b.status, b.status === "on_leave" ? b.leave_until ?? null : null, u!.id);
  addLog("audit", `Status ${b.status}`, null, u!.username);
  return json({ ok: true });
});
route("POST", "/api/app/call", ANY, async (req, _p, u) => {
  const b = await body(req);
  addLog("info", `Call request from app: ${u!.name} -> ${mask(String(b.customer ?? ""))}`, null, u!.username);
  if (!config.outbound.allowInternetCallback) {
    addLog("warn", "Call request refused: ALLOW_INTERNET_CALLBACK is not true in .env", null, u!.username);
    return fail(403, "Tap-to-call is turned off on the office switch (ALLOW_INTERNET_CALLBACK=false)");
  }
  try {
    if (config.outbound.callMode === "dialin") return json(requestDialin(u!, String(b.customer ?? "")));
    return json(await placeCallback(u!, String(b.customer ?? ""), "callback"));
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
    db.query(
      "INSERT OR IGNORE INTO calls(vonage_call_id, direction, customer_number, staff_id, started_at, duration_s, result, source) VALUES (?,?,?,?,?,?,?,?)",
    ).run(`app-${u!.id}-${x.startedAt}`, x.direction === "inbound" ? "inbound" : "outbound", customer, u!.id, x.startedAt, Number(x.durationS ?? 0), x.result ?? "answered", x.method ?? "dial_through");
  }
  return json({ ok: true, stored: entries.length });
});

export async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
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
    }
    try {
      return await r.handler(req, params, user);
    } catch (e) {
      addLog("error", `${req.method} ${url.pathname}: ${e}`);
      return fail(500, String(e instanceof Error ? e.message : e));
    }
  }
  return fail(404, "Not found");
}
