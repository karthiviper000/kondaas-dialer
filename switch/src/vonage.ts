/** Vonage Business (Airtel IQ) API client. The only code that talks to Vonage. */
import { config } from "./config";
import { addLog } from "./db";
import { forVonage, mask } from "./phone";

let token: { value: string; expires: number } | null = null;

async function getToken(): Promise<string> {
  if (token && Date.now() < token.expires - 60_000) return token.value;
  const v = config.vonage;
  const basic = Buffer.from(`${v.clientId}:${v.clientSecret}`).toString("base64");
  const res = await fetch(v.tokenUrl, {
    method: "POST",
    headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "password", username: v.username, password: v.password }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok || typeof body.access_token !== "string") {
    throw new Error(`Vonage sign-in failed [${res.status}] ${JSON.stringify(body).slice(0, 200)}`);
  }
  token = { value: body.access_token, expires: Date.now() + Number(body.expires_in ?? 3600) * 1000 };
  return token.value;
}

export class VonageError extends Error {
  constructor(public status: number, public body: unknown, msg: string) {
    super(msg);
  }
}

async function call(method: string, path: string, body?: unknown, raw = false): Promise<any> {
  const t = await getToken();
  const res = await fetch(`${config.vonage.apiBase}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${t}`,
      Accept: raw ? "*/*" : "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) token = null;
  if (raw) {
    if (!res.ok) throw new VonageError(res.status, await res.text(), `GET ${path} failed [${res.status}]`);
    return res;
  }
  const text = await res.text();
  let json: unknown = text;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* plain text */
  }
  if (!res.ok) throw new VonageError(res.status, json, `${method} ${path} failed [${res.status}] ${text.slice(0, 200)}`);
  return json;
}

const acct = () => config.vonage.accountId;
const TEL = () => `/t/vbc.prod/telephony/v3/cc/accounts/${acct()}`;
const REC = () => `/t/vbc.prod/call_recording_india/v1/api`;
const PROV = () => `/t/vbc.prod/provisioning/v1/api/accounts/${acct()}`;

const items = (b: any, key?: string): any[] =>
  Array.isArray(b) ? b : (key && b?._embedded?.[key]) || (b?._embedded ? Object.values(b._embedded)[0] : null) || b?.items || b?.calls || [];

export type LiveCall = {
  call_id: string;
  direction: string;
  status: string;
  from_number?: string;
  from_name?: string;
  to_number?: string;
  to_name?: string;
  start_time?: string;
  leg_map?: Record<string, any>;
  legs?: any[];
};

export const vonage = {
  configured: () => !!(config.vonage.apiBase && config.vonage.tokenUrl && config.vonage.clientId && config.vonage.accountId),

  /** The legs of one call (who is ringing / connected). Best effort: [] if Vonage refuses. */
  async legs(callId: string): Promise<any[]> {
    try {
      const r: any = await call("GET", `${TEL()}/calls/${callId}/legs`);
      return Array.isArray(r) ? r : Array.isArray(r?.legs) ? r.legs : r && typeof r === "object" ? Object.values(r) : [];
    } catch {
      return [];
    }
  },

  async liveCalls(): Promise<LiveCall[]> {
    return items(await call("GET", `${TEL()}/calls`), "calls") as LiveCall[];
  },

  /** Ring `from` first, then connect `to`. Returns Vonage's call id. */
  async click2dial(from: { type: "pstn" | "extension"; destination: string }, toE164: string): Promise<string> {
    const fmt = config.vonage.numberFormat;
    const body = {
      type: "click2dial",
      from: from.type === "pstn" ? { type: "pstn", destination: forVonage(from.destination, fmt) } : from,
      to: { type: "pstn", destination: forVonage(toE164, fmt) },
    };
    const r = await call("POST", `${TEL()}/calls`, body);
    return typeof r === "string" ? r.replace(/"/g, "") : r?.call_id ?? r?.id ?? "";
  },

  /**
   * Send a call to a new destination. Vonage's validator wants a "state" with the new destination
   * (a bare {to} is refused with 400 "from is required"); {state:"active", to} was accepted in the
   * 23 Dec test. Falls back to a bare {to}, then park-then-redirect.
   */
  async redirect(
    callId: string,
    to: { type: "pstn" | "extension"; destination: string },
    callerId?: string | string[],
    allowPark = true,
  ): Promise<string> {
    const dest = to.type === "pstn" ? { type: "pstn", destination: forVonage(to.destination, config.vonage.numberFormat) } : to;
    const url = `${TEL()}/calls/${callId}`;
    const errors: string[] = [];
    const tries: [string, unknown][] = [];
    // Vonage's error text names a "from" field for this request; try it to set the number the far end sees.
    const ids = (Array.isArray(callerId) ? callerId : callerId ? [callerId] : []).filter(Boolean);
    for (const [i, id] of ids.entries())
      tries.push([i === 0 && ids.length === 1 ? "direct+callerid" : `direct+callerid ${mask(id)}`, { state: "active", from: { type: "pstn", destination: forVonage(id, config.vonage.numberFormat) }, to: dest }]);
    tries.push(["direct", { state: "active", to: dest }], ["direct", { to: dest }]);
    for (const [how, b] of tries) {
      try {
        await call("PUT", url, b);
        if (errors.length) addLog("info", `Redirect of ${callId} accepted as "${how}" after: ${errors.join(" | ").slice(0, 600)}`);
        return how;
      } catch (e) {
        errors.push(String(e));
      }
    }
    if (!allowPark) throw new VonageError(400, errors, `Not moved while ringing: ${errors.join(" | ").slice(0, 500)}`);
    addLog("warn", `Direct redirect refused for ${callId}, trying park then redirect`, { errors });
    try {
      await call("PUT", url, { state: "parked" });
      await Bun.sleep(800);
    } catch (e) {
      errors.push(String(e)); // parking may be refused too; the redirect below is what matters
    }
    await call("PUT", url, { state: "active", to: dest });
    return "parked";
  },

  async hangup(callId: string) {
    await call("DELETE", `${TEL()}/calls/${callId}`);
  },

  async recordings(since: Date, until = new Date()): Promise<any[]> {
    const out: any[] = [];
    for (let page = 1; page <= 20; page++) {
      const q = new URLSearchParams({
        "start:gte": since.toISOString(),
        "start:lte": until.toISOString(),
        page: String(page),
        page_size: "100",
      });
      let b: any;
      try {
        b = await call("GET", `${REC()}/accounts/${acct()}/company_call_recordings?${q}`);
      } catch (e) {
        // Vonage answers 400 "Offset must be less than the total count" when the previous page was the last one.
        if (e instanceof VonageError && e.status === 400 && /offset/i.test(JSON.stringify(e.body))) break;
        throw e;
      }
      const list = items(b, "recordings");
      out.push(...list);
      if (list.length < 100) break;
    }
    return out;
  },

  /** Streaming response with the recording audio (audio/mpeg). */
  async recordingAudio(recordingId: string): Promise<Response> {
    return call("GET", `${REC()}/audio/recording/${recordingId}`, undefined, true);
  },

  async users(): Promise<any[]> {
    const out: any[] = [];
    for (let page = 1; page <= 10; page++) {
      const list = items(await call("GET", `${PROV()}/users?page=${page}&page_size=100`), "users");
      out.push(...list);
      if (list.length < 100) break;
    }
    return out;
  },

  async extensions(): Promise<any[]> {
    const out: any[] = [];
    for (let page = 1; page <= 10; page++) {
      const list = items(await call("GET", `${PROV()}/extensions?page=${page}&page_size=100`), "extensions");
      out.push(...list);
      if (list.length < 100) break;
    }
    return out;
  },
};
