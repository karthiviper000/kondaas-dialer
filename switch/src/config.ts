/** Settings from .env (looked up next to the .exe, one folder up, or the current folder). */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function loadEnv(): string | null {
  const exeDir = path.dirname(process.execPath);
  const candidates = [path.resolve(".env"), path.join(exeDir, ".env"), path.join(exeDir, "..", ".env")];
  const file = candidates.find((p) => existsSync(p));
  if (!file) return null;
  for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(raw);
    if (!m) continue;
    let v = m[2]!;
    if (/^'.*'$/.test(v) || /^".*"$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, "");
    process.env[m[1]!] = v; // our reading wins over Bun's automatic .env loading
  }
  return file;
}

export const envFile = loadEnv();
const e = (k: string, d = "") => (process.env[k] ?? d).trim();
const num = (k: string, d: number) => (e(k) ? Number(e(k)) : d);

export const config = {
  port: num("SWITCH_PORT", 8080),
  dataDir: e("SWITCH_DATA_DIR") || path.join(envFile ? path.dirname(envFile) : process.cwd(), "switch-data"),
  timezone: e("APP_TIMEZONE", "Asia/Kolkata"),
  adminUsername: e("ADMIN_USERNAME", "admin"),
  adminPassword: e("ADMIN_PASSWORD"),
  vonage: {
    apiBase: e("VONAGE_API_BASE").replace(/\/$/, ""),
    tokenUrl: e("VONAGE_TOKEN_URL"),
    clientId: e("VONAGE_CLIENT_ID"),
    clientSecret: e("VONAGE_CLIENT_SECRET"),
    username: e("VONAGE_USERNAME"),
    password: e("VONAGE_PASSWORD"),
    accountId: e("VONAGE_ACCOUNT_ID"),
    /** How phone numbers are sent to Vonage: digits (919876543210), plus (+91...), national (0...). */
    numberFormat: e("VONAGE_NUMBER_FORMAT", "digits") as "digits" | "plus" | "national",
    /** Company number the app dials for tap-to-call when the staff member has no Vonage number set. */
    dialInNumber: e("DIAL_IN_NUMBER"),
  },
  switching: {
    /** Master switch. When off, the engine only watches and logs what it would do. */
    enabled: e("SWITCH_ENABLED", "false") === "true",
    pollMs: num("SWITCH_POLL_MS", 1500),
  },
  outbound: {
    /** Dial-through (DISA) access number from Airtel; when set, the app dials it directly with no internet. */
    accessNumber: e("DIAL_THROUGH_NUMBER"),
    /** Tones sent after the access number answers, {customer} is replaced. */
    accessTemplate: e("DIAL_THROUGH_TEMPLATE", ",,{customer}#"),
    /** false = the app never uses the internet for calls (dial-through only). */
    allowInternetCallback: e("ALLOW_INTERNET_CALLBACK", "true") === "true",
    /** First leg of a callback: the staff mobile (pstn) or their extension. */
    callbackFrom: e("CALLBACK_FROM", "pstn") as "pstn" | "extension",
    /**
     * How a tap in the app becomes a call.
     * dialin (default): the app tells the switch the customer over data, then dials the staff member's
     *   company number as a normal call; the switch moves that call to the customer.
     * callback: the switch asks Vonage to ring the staff first (only works for account devices).
     */
    callMode: e("CALL_MODE", "dialin") as "dialin" | "callback",
    /** How long a tap waits for the staff phone's call to arrive, in seconds. */
    dialinWaitSeconds: num("DIALIN_WAIT_SECONDS", 60),
    /**
     * Optional "landing" number the app dials for every tap-to-call: a company number that answers by
     * itself (Vonage Virtual Receptionist), so no one's desk rings. The customer still sees the staff
     * member's own Vonage number. Empty = the app dials the staff member's own Vonage number.
     */
    landingNumber: e("LANDING_NUMBER"),
  },
  sync: {
    recordingsEveryMs: num("RECORDING_SYNC_MINUTES", 5) * 60_000,
    missedReturnMinutes: num("MISSED_CALL_RETURN_MINUTES", 30),
  },
  sharepoint: {
    tenantId: e("GRAPH_TENANT_ID"),
    clientId: e("GRAPH_CLIENT_ID"),
    clientSecret: e("GRAPH_CLIENT_SECRET"),
    driveId: e("SHAREPOINT_DRIVE_ID"),
    rootFolder: e("SHAREPOINT_ROOT_FOLDER", "Call recordings"),
  },
  zoho: {
    accountsUrl: e("ZOHO_ACCOUNTS_URL", "https://accounts.zoho.in"),
    apiBase: e("ZOHO_API_BASE", "https://www.zohoapis.in"),
    clientId: e("ZOHO_CLIENT_ID"),
    clientSecret: e("ZOHO_CLIENT_SECRET"),
    refreshToken: e("ZOHO_REFRESH_TOKEN"),
  },
};

export const sharepointEnabled = () =>
  !!(config.sharepoint.tenantId && config.sharepoint.clientId && config.sharepoint.clientSecret && config.sharepoint.driveId);
export const zohoEnabled = () => !!(config.zoho.clientId && config.zoho.clientSecret && config.zoho.refreshToken);
