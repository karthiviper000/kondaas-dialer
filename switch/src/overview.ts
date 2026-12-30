import { extsOf, onlyWho, OWNER, people } from "./people";
import { last10 } from "./phone";
import { networkInterfaces } from "node:os";
import { config } from "./config";
import { addLog, db, type Staff } from "./db";
import { engineState } from "./engine";
import { mask } from "./phone";

/** Phones running the app: last time they talked to the switch, version, model, Wi-Fi or mobile data. */
db.exec(`CREATE TABLE IF NOT EXISTS app_presence (
  staff_id INTEGER PRIMARY KEY REFERENCES staff(id) ON DELETE CASCADE,
  last_seen TEXT NOT NULL,
  first_seen_today TEXT,
  version TEXT, device TEXT, network TEXT, ip TEXT, android TEXT,
  requests_today INTEGER NOT NULL DEFAULT 0,
  day TEXT
)`);

const ONLINE_MS = 150_000; // the app sends a heartbeat every 60 s while open

export function notePresence(staff: { id: number; name: string }, req: Request, ip: string | null) {
  const h = (k: string) => req.headers.get(k)?.slice(0, 80) ?? null;
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const prev = db.query("SELECT * FROM app_presence WHERE staff_id = ?").get(staff.id) as any;
  const wasOnline = prev && now.getTime() - new Date(prev.last_seen).getTime() < ONLINE_MS;
  const sameDay = prev?.day === day;
  db.query(
    `INSERT INTO app_presence(staff_id, last_seen, first_seen_today, version, device, network, ip, android, requests_today, day)
     VALUES (?,?,?,?,?,?,?,?,1,?)
     ON CONFLICT(staff_id) DO UPDATE SET last_seen = excluded.last_seen,
       first_seen_today = CASE WHEN app_presence.day = excluded.day THEN app_presence.first_seen_today ELSE excluded.first_seen_today END,
       version = COALESCE(excluded.version, app_presence.version), device = COALESCE(excluded.device, app_presence.device),
       network = COALESCE(excluded.network, app_presence.network), ip = excluded.ip, android = COALESCE(excluded.android, app_presence.android),
       requests_today = CASE WHEN app_presence.day = excluded.day THEN app_presence.requests_today + 1 ELSE 1 END, day = excluded.day`,
  ).run(staff.id, now.toISOString(), now.toISOString(), h("x-app-version"), h("x-device"), h("x-network"), ip, h("x-android"), day);
  if (!wasOnline) addLog("info", `📱 ${staff.name}'s phone came online (${h("x-network") ?? "network?"}${h("x-app-version") ? ", v" + h("x-app-version") : ""})`, null, null);
  void sameDay;
}

function localHour(iso: string): number {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: config.timezone, hour: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  return Number(p);
}

function startOfTodayIso(): string {
  // Midnight in the office time zone, as an ISO instant.
  const now = new Date();
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: config.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  const minutesIntoDay = Number(parts.hour) * 60 + Number(parts.minute);
  return new Date(now.getTime() - minutesIntoDay * 60_000 - now.getSeconds() * 1000 - now.getMilliseconds()).toISOString();
}

export const SHIFTS = [
  { key: "morning", label: "Morning", from: 6, to: 14, emoji: "🌅" },
  { key: "evening", label: "Evening", from: 14, to: 22, emoji: "🌇" },
  { key: "night", label: "Night", from: 22, to: 6, emoji: "🌙" },
];
const shiftOf = (h: number) => SHIFTS.find((s) => (s.from < s.to ? h >= s.from && h < s.to : h >= s.from || h < s.to))!.key;

export function overview(who?: string | null) {
  const exts = extsOf(who), only = onlyWho(exts), mine = (e: string | null | undefined) => !exts || (!!e && exts.includes(e));
  const since = startOfTodayIso();
  const calls = db
    .query("SELECT direction, result, source, staff_id, started_at, duration_s FROM calls WHERE started_at >= ?" + only.sql)
    .all(since, ...only.args) as { direction: string; result: string | null; source: string; staff_id: number | null; started_at: string; duration_s: number | null }[];
  const staff = db.query("SELECT * FROM staff WHERE active = 1").all() as Staff[];
  const name = new Map(staff.map((s) => [s.id, s.name]));

  const t0 = new Date(since).getTime();
  const load = Array.from({ length: 288 }, () => 0); // calls started in each 5 minutes of today
  const hourly = Array.from({ length: 24 }, (_, h) => ({ h, inbound: 0, outbound: 0, missed: 0 }));
  const shifts = Object.fromEntries(SHIFTS.map((s) => [s.key, { ...s, total: 0, answered: 0, missed: 0, switched: 0, talk_s: 0 }]));
  const perStaff = new Map<number, { id: number; name: string; switched: number; tap: number; talk_s: number }>();
  let answered = 0, missed = 0, inbound = 0, outbound = 0, switched = 0, talk = 0, talkN = 0;
  for (const c of calls) {
    const h = localHour(c.started_at);
    const slot = Math.floor((new Date(c.started_at).getTime() - t0) / 300_000);
    if (slot >= 0 && slot < 288) load[slot]!++;
    const sh = shifts[shiftOf(h)]!;
    sh.total++;
    if (c.direction === "inbound") { inbound++; hourly[h]!.inbound++; } else { outbound++; hourly[h]!.outbound++; }
    if (c.result === "answered" || c.result === "in_progress") { answered++; sh.answered++; }
    if (c.result === "missed") { missed++; sh.missed++; hourly[h]!.missed++; }
    if (c.source === "switch" || c.source === "tap") { switched++; sh.switched++; }
    if (c.duration_s) { talk += c.duration_s; talkN++; sh.talk_s += c.duration_s; }
    if (c.staff_id && (c.source === "switch" || c.source === "tap")) {
      const p = perStaff.get(c.staff_id) ?? { id: c.staff_id, name: name.get(c.staff_id) ?? `#${c.staff_id}`, switched: 0, tap: 0, talk_s: 0 };
      if (c.source === "tap") p.tap++; else p.switched++;
      p.talk_s += c.duration_s ?? 0;
      perStaff.set(c.staff_id, p);
    }
  }

  const pres = new Map((db.query("SELECT * FROM app_presence").all() as any[]).map((p) => [p.staff_id, p]));
  const now = Date.now();
  const phones = staff
    .filter((s) => s.role !== "admin" && mine(s.extension))
    .map((s) => {
      const p = pres.get(s.id);
      const seen = p ? now - new Date(p.last_seen).getTime() : null;
      return {
        id: s.id, name: s.name, extension: s.extension, mobile: mask(s.mobile), status: s.status,
        online: seen !== null && seen < ONLINE_MS, last_seen: p?.last_seen ?? null,
        version: p?.version ?? null, device: p?.device ?? null, network: p?.network ?? null, android: p?.android ?? null,
        ip: p?.ip ?? null, first_seen_today: p?.day === new Date().toISOString().slice(0, 10) ? p.first_seen_today : null,
        requests_today: p?.requests_today ?? 0,
      };
    })
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));

  // A live call is someone's when their extension, company number or SIM is on it.
  const nums = new Set(!exts ? [] : [
    ...exts,
    ...(db.query("SELECT extension, number FROM rollout WHERE number IS NOT NULL").all() as { extension: string; number: string }[]).filter((x) => mine(x.extension)).map((x) => last10(x.number)),
    ...staff.filter((x) => mine(x.extension)).flatMap((x) => [x.vonage_number, x.mobile]).filter(Boolean).map((x) => last10(x)),
  ]);
  const live = engineState.liveCalls.filter((c: any) => !exts || [c.from_number, c.to_number].some((x) => nums.has(last10(x)))).map((c: any) => ({
    id: c.call_id, direction: c.direction, status: c.status, from: mask(c.from_number), to: c.to_name || mask(c.to_number),
    started: c.start_time ? Number(String(c.start_time).slice(0, 13)) : null,
  }));

  const events = db
    .query(
      `SELECT id, at, level, message FROM log
       WHERE (level = 'switch' OR message LIKE 'Tap-to-call%' OR message LIKE '📱%' OR message LIKE 'Incoming calls%' OR message LIKE 'Rollout%' OR message LIKE 'Contact%' OR message LIKE 'Status%' OR message LIKE 'Forwarding%')
       ORDER BY id DESC LIMIT 30`,
    )
    .all();

  // Last 7 days, one row per office day (oldest first; the last one is today so far).
  const dayQ = db.query(`SELECT COUNT(*) total, COALESCE(SUM(direction = 'inbound'),0) inbound, COALESCE(SUM(direction = 'outbound'),0) outbound,
    COALESCE(SUM(result = 'missed'),0) missed, AVG(NULLIF(duration_s,0)) avg_s, COUNT(NULLIF(duration_s,0)) avg_n FROM calls WHERE started_at >= ? AND started_at < ?${only.sql}`);
  const daily = Array.from({ length: 7 }, (_, i) => {
    const from = t0 - (6 - i) * 86_400_000;
    const row = dayQ.get(new Date(from).toISOString(), new Date(from + 86_400_000).toISOString(), ...only.args) as any;
    return { day: new Date(from + 43_200_000).toISOString(), ...row };
  });

  // Average call length per hour, today and yesterday (null = no finished calls in that hour).
  const byHour = (from: number) => {
    const out: (number | null)[] = Array.from({ length: 24 }, () => null);
    const q = db.query("SELECT CAST((julianday(started_at) - julianday(?)) * 24 + 0.00001 AS INTEGER) h, AVG(duration_s) s FROM calls WHERE started_at >= ? AND started_at < ? AND duration_s > 0" + only.sql + " GROUP BY h");
    const a = new Date(from).toISOString();
    for (const r of q.all(a, a, new Date(from + 86_400_000).toISOString(), ...only.args) as { h: number; s: number }[]) if (r.h >= 0 && r.h < 24) out[r.h] = r.s;
    return out;
  };
  const lineName = new Map(people().map((p) => [p.ext, p.name]));
  const agents = (db.query(`SELECT ${OWNER} line, COUNT(*) calls, AVG(duration_s) avg_s, SUM(duration_s) talk_s FROM calls WHERE started_at >= ? AND duration_s > 0${only.sql} GROUP BY 1 HAVING line IS NOT NULL ORDER BY calls DESC, talk_s DESC LIMIT 5`).all(since, ...only.args) as { line: string; calls: number; avg_s: number; talk_s: number }[])
    .map((a) => ({ ...a, avg_s: Math.round(a.avg_s), name: lineName.get(a.line) ?? `Ext ${a.line}` }));

  const addresses = Object.values(networkInterfaces()).flat()
    .filter((n) => n && n.family === "IPv4" && !n.internal)
    .map((n) => `http://${n!.address}:${config.port}`);

  return {
    now: new Date().toISOString(),
    addresses,
    switching: { enabled: config.switching.enabled, running: engineState.running, lastPollAt: engineState.lastPollAt, lastError: engineState.lastError },
    kpi: { total: calls.length, inbound, outbound, answered, missed, switched, avg_talk_s: talkN ? Math.round(talk / talkN) : 0 },
    hourly,
    load, slot_now: Math.floor((Date.now() - t0) / 300_000), aht_today: byHour(t0), aht_yesterday: byHour(t0 - 86_400_000), agents,
    hour_now: localHour(new Date().toISOString()),
    daily,
    shifts: Object.values(shifts),
    perStaff: [...perStaff.values()].sort((a, b) => b.switched + b.tap - (a.switched + a.tap)),
    phones,
    live: live.map((c) => ({ ...c, from_name: lineName.get(String(c.from)) ?? null })),
    events,
    cards: { on: (db.query("SELECT COUNT(*) n FROM rules WHERE enabled = 1").get() as any).n, total: (db.query("SELECT COUNT(*) n FROM rules").get() as any).n },
    rollout: db.query("SELECT stage, COUNT(*) n FROM rollout GROUP BY stage").all(),
  };
}

/** One earlier day by the hour, for the chart on the home page. ago: 1 = yesterday, up to 6. */
export function dayOverview(ago: number, who?: string | null) {
  const only = onlyWho(extsOf(who));
  const from = new Date(startOfTodayIso()).getTime() - ago * 86_400_000;
  const a = new Date(from).toISOString(), b = new Date(from + 86_400_000).toISOString();
  const hourly = Array.from({ length: 24 }, (_, h) => ({ h, inbound: 0, outbound: 0, missed: 0 }));
  const rows = db.query("SELECT direction, result, started_at, duration_s FROM calls WHERE started_at >= ? AND started_at < ?" + only.sql).all(a, b, ...only.args) as { direction: string; result: string | null; started_at: string; duration_s: number | null }[];
  let talk = 0, n = 0;
  for (const c of rows) {
    const x = hourly[localHour(c.started_at)]!;
    if (c.direction === "inbound") x.inbound++; else x.outbound++;
    if (c.result === "missed") x.missed++;
    if (c.duration_s) { talk += c.duration_s; n++; }
  }
  return { ago, hourly, avg_s: n ? Math.round(talk / n) : 0 };
}
