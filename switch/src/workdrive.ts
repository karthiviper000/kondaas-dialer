/**
 * Copies call recordings to a Zoho WorkDrive folder (one subfolder per day). Separate from Zoho CRM.
 *
 * Settings live in the switch's own database (not .env) so they can be set from the dashboard:
 * client id/secret from a Zoho "Self Client", a refresh token made from a one-time grant code,
 * the target folder, which recordings to copy, and from when.
 */
import { config } from "./config";
import { addLog, db } from "./db";
import { last10, mask, toE164 } from "./phone";
import { vonage } from "./vonage";

db.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)");
for (const sql of [
  "ALTER TABLE recordings ADD COLUMN workdrive_id TEXT",
  "ALTER TABLE recordings ADD COLUMN workdrive_url TEXT",
  "ALTER TABLE recordings ADD COLUMN wd_attempts INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE recordings ADD COLUMN wd_error TEXT",
]) {
  try { db.exec(sql); } catch { /* already there */ }
}

const get = (k: string) => (db.query("SELECT v FROM kv WHERE k = ?").get(`wd.${k}`) as { v: string } | null)?.v ?? null;
const set = (k: string, v: string | null) =>
  v === null ? db.query("DELETE FROM kv WHERE k = ?").run(`wd.${k}`) : db.query("INSERT INTO kv(k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(`wd.${k}`, v);

export type WdSettings = {
  enabled: boolean;
  dc: string; // in, com, eu, com.au, jp, ca, sa
  clientId: string | null;
  connected: boolean;
  folderId: string | null;
  folderName: string | null;
  scope: "all" | "team"; // all company recordings, or only extensions that have a person in Team & numbers
  since: string | null; // copy recordings that started at or after this time
};

export function wdSettings(): WdSettings {
  return {
    enabled: get("enabled") === "1",
    dc: get("dc") ?? "in",
    clientId: get("clientId"),
    connected: !!get("refreshToken"),
    folderId: get("folderId"),
    folderName: get("folderName"),
    scope: (get("scope") as "all" | "team") ?? "team",
    since: get("since"),
  };
}

// WD_ACCOUNTS_URL / WD_API_BASE only for testing against a stand-in server.
const accountsFor = (dc: string) => process.env.WD_ACCOUNTS_URL || `https://accounts.zoho.${dc}`;
const accounts = () => accountsFor(wdSettings().dc);
const apiBase = () => process.env.WD_API_BASE || `https://www.zohoapis.${wdSettings().dc}/workdrive/api/v1`;

let token: { value: string; until: number } | null = null;

async function accessToken(): Promise<string> {
  if (token && Date.now() < token.until) return token.value;
  const id = get("clientId"), secret = get("clientSecret"), refresh = get("refreshToken");
  if (!id || !secret || !refresh) throw new Error("WorkDrive is not connected");
  const res = await fetch(`${accounts()}/oauth/v2/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: id, client_secret: secret, refresh_token: refresh }),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!j.access_token) throw new Error(`Zoho sign-in failed: ${j.error ?? res.status}`);
  token = { value: j.access_token, until: Date.now() + (Number(j.expires_in ?? 3600) - 120) * 1000 };
  return token.value;
}

async function wd(method: string, path: string, body?: unknown, contentType = "application/vnd.api+json"): Promise<any> {
  const res = await fetch(`${apiBase()}${path}`, {
    method,
    headers: { Authorization: `Zoho-oauthtoken ${await accessToken()}`, Accept: "application/vnd.api+json", ...(body && !(body instanceof FormData) ? { "Content-Type": contentType } : {}) },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let j: any = null;
  try { j = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) throw new Error(`WorkDrive ${method} ${path.split("?")[0]} [${res.status}] ${(j?.errors?.[0]?.title ?? text).slice(0, 200)}`);
  return j;
}

/** Turns a pasted WorkDrive folder link (or a bare id) into the folder id. */
export function folderIdFrom(input: string): string | null {
  const s = input.trim();
  const m = s.match(/(?:folders|files|folder)\/([a-z0-9]{20,})/i) ?? s.match(/^([a-z0-9]{20,})$/i);
  return m ? m[1]! : null;
}

// ---------- dashboard actions ----------

/** One-time: swap the grant code from the Zoho API console for a refresh token. */
export async function connect(dc: string, clientId: string, clientSecret: string, code: string, actor: string) {
  const res = await fetch(`${accountsFor(dc)}/oauth/v2/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, client_secret: clientSecret, code: code.trim() }),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!j.refresh_token) throw new Error(`Zoho didn't give a refresh token: ${j.error ?? res.status}. Make a new code (they last a few minutes) with scope WorkDrive.files.ALL and try again.`);
  set("dc", dc);
  set("clientId", clientId.trim());
  set("clientSecret", clientSecret.trim());
  set("refreshToken", j.refresh_token);
  token = null;
  addLog("audit", "Zoho WorkDrive connected", null, actor);
}

export async function chooseFolder(link: string, actor: string) {
  const id = folderIdFrom(link);
  if (!id) throw new Error("That doesn't look like a WorkDrive folder link. Open the folder in WorkDrive and copy the address from the browser.");
  const j = await wd("GET", `/files/${id}`);
  const a = j?.data?.attributes ?? {};
  if (a.type && a.type !== "folder") throw new Error(`That link is a ${a.type}, not a folder`);
  set("folderId", id);
  set("folderName", a.name ?? id);
  dayFolders.clear();
  addLog("audit", `Zoho WorkDrive folder set: ${a.name ?? id}`, null, actor);
  return { id, name: a.name ?? id };
}

export function saveOptions(o: { enabled?: boolean; scope?: string; since?: string | null }, actor: string) {
  const s = wdSettings();
  if (o.enabled !== undefined) {
    if (o.enabled && (!s.connected || !s.folderId)) throw new Error("Connect to Zoho and choose a folder first");
    set("enabled", o.enabled ? "1" : "0");
    if (o.enabled && !s.since && !o.since) set("since", new Date().toISOString());
  }
  if (o.scope === "all" || o.scope === "team") set("scope", o.scope);
  if (o.since !== undefined) set("since", o.since);
  addLog("audit", `Zoho WorkDrive: ${JSON.stringify(o)}`, null, actor);
}

export function disconnect(actor: string) {
  for (const k of ["enabled", "clientSecret", "refreshToken"]) set(k, null);
  token = null;
  addLog("audit", "Zoho WorkDrive disconnected", null, actor);
}

export function retryFailed() {
  return db.query("UPDATE recordings SET wd_attempts = 0, wd_error = NULL WHERE workdrive_id IS NULL AND wd_attempts >= 5").run().changes;
}

export function wdStatus() {
  const s = wdSettings();
  const since = s.since ?? new Date().toISOString();
  const q = (sql: string, ...a: any[]) => (db.query(sql).get(...a) as { n: number }).n;
  return {
    ...s,
    uploadedToday: q("SELECT COUNT(*) n FROM recordings WHERE workdrive_id IS NOT NULL AND started_at >= date('now')"),
    uploadedTotal: q("SELECT COUNT(*) n FROM recordings WHERE workdrive_id IS NOT NULL"),
    pending: q(`SELECT COUNT(*) n FROM recordings WHERE workdrive_id IS NULL AND wd_attempts < 5 AND started_at >= ? ${s.scope === "team" ? TEAM_FILTER : ""}`, since, ...(s.scope === "team" ? [teamMobiles()] : [])),
    failed: q("SELECT COUNT(*) n FROM recordings WHERE workdrive_id IS NULL AND wd_attempts >= 5"),
    lastError: (db.query("SELECT wd_error FROM recordings WHERE wd_error IS NOT NULL ORDER BY started_at DESC LIMIT 1").get() as any)?.wd_error ?? null,
    lastRun,
  };
}

// ---------- the copying ----------

const TEAM_FILTER = `AND (extension IN (SELECT extension FROM staff WHERE extension IS NOT NULL AND active = 1)
  OR caller IN (SELECT extension FROM staff WHERE extension IS NOT NULL AND active = 1)
  OR substr(replace(dialled,'+',''), -10) IN (SELECT substr(replace(vonage_number,'+',''), -10) FROM staff WHERE vonage_number IS NOT NULL AND active = 1)
  OR substr(replace(caller,'+',''), -10) IN (SELECT value FROM json_each(?)))`;
/** The staff mobiles for TEAM_FILTER's one placeholder (they are encrypted in the table). */
const teamMobiles = () => JSON.stringify((db.query("SELECT mobile FROM staff WHERE mobile IS NOT NULL AND active = 1").all() as { mobile: string | null }[]).filter((s) => s.mobile).map((s) => last10(s.mobile)));

const dayFolders = new Map<string, string>();
let lastRun: string | null = null;
let running = false;

function local(iso: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: config.timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso)).map((x) => [x.type, x.value]),
  );
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}-${p.minute}-${p.second}` };
}

async function dayFolder(parent: string, day: string): Promise<string> {
  const hit = dayFolders.get(day) ?? get(`day.${day}`);
  if (hit) return hit;
  // Look for an existing folder with that name first (e.g. made by an earlier run).
  try {
    const list = await wd("GET", `/files/${parent}/files?filter%5Btype%5D=folder&page%5Blimit%5D=200`);
    const f = (list?.data ?? []).find((x: any) => x?.attributes?.name === day);
    if (f?.id) { dayFolders.set(day, f.id); set(`day.${day}`, f.id); return f.id; }
  } catch { /* fall through to create */ }
  const made = await wd("POST", "/files", { data: { attributes: { name: day, parent_id: parent }, type: "files" } });
  const id = made?.data?.id;
  if (!id) throw new Error("WorkDrive didn't return the new folder");
  dayFolders.set(day, id);
  set(`day.${day}`, id);
  return id;
}

const clean = (s: string) => s.replace(/[\\/:*?"<>|#%]/g, "").replace(/\s+/g, " ").trim();

/** Uploads pending recordings (up to 100 per run). Called after each recording sync. */
export async function pushToWorkDrive() {
  const s = wdSettings();
  if (!s.enabled || !s.connected || !s.folderId || running) return;
  running = true;
  lastRun = new Date().toISOString();
  let ok = 0;
  try {
    const rows = db
      .query(`SELECT * FROM recordings WHERE workdrive_id IS NULL AND wd_attempts < 5 AND started_at >= ? ${s.scope === "team" ? TEAM_FILTER : ""} ORDER BY started_at LIMIT 100`)
      .all(s.since ?? new Date().toISOString(), ...(s.scope === "team" ? [teamMobiles()] : [])) as any[];
    for (const r of rows) {
      try {
        const out = r.direction === "outbound";
        const ext = out ? r.caller : r.extension;
        const staff = db.query("SELECT name FROM staff WHERE extension = ? AND active = 1 ORDER BY id LIMIT 1").get(ext ?? "") as { name: string } | null;
        const other = toE164(out ? r.dialled : r.caller) ?? String(out ? r.dialled : r.caller ?? "unknown");
        const cust = db.query("SELECT name FROM customers WHERE phone = ?").get(other) as { name: string | null } | null;
        const { day, time } = local(r.started_at);
        const dur = `${Math.floor((r.duration_s ?? 0) / 60)}m${String((r.duration_s ?? 0) % 60).padStart(2, "0")}s`;
        const name = clean(`${day} ${time} ${out ? "OUT" : "IN"} ${other}${cust?.name ? " " + cust.name : ""} - ${staff?.name ?? (ext ? "ext " + ext : "unassigned")} ${dur}`) + ".mp3";
        const folder = await dayFolder(s.folderId, day);
        const audio = await (await vonage.recordingAudio(r.id)).arrayBuffer();
        const form = new FormData();
        form.append("content", new Blob([audio], { type: "audio/mpeg" }), name);
        form.append("parent_id", folder);
        form.append("filename", name);
        form.append("override-name-exist", "true");
        const up = await wd("POST", "/upload", form);
        const a = up?.data?.[0]?.attributes ?? {};
        db.query("UPDATE recordings SET workdrive_id = ?, workdrive_url = ?, wd_error = NULL WHERE id = ?").run(a.resource_id ?? "uploaded", a.Permalink ?? a.permalink ?? null, r.id);
        ok++;
      } catch (e) {
        const n = (r.wd_attempts ?? 0) + 1;
        db.query("UPDATE recordings SET wd_attempts = ?, wd_error = ? WHERE id = ?").run(n, String(e).slice(0, 400), r.id);
        if (n >= 5) addLog("error", `WorkDrive: recording ${r.id} (${mask(r.caller)}) failed 5 times: ${e}`);
        if (/sign-in failed|not connected|\[401\]/i.test(String(e))) break; // no point trying the rest
      }
    }
    if (ok) addLog("info", `WorkDrive: uploaded ${ok} recording(s) to "${s.folderName}"`);
  } finally {
    running = false;
  }
}
