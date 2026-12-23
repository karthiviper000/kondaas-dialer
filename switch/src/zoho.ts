/** Zoho CRM (India data centre): find the customer by phone, log the call. */
import { config } from "./config";
import { db } from "./db";

let token: { v: string; exp: number } | null = null;

async function zohoToken(): Promise<string> {
  if (token && Date.now() < token.exp - 60_000) return token.v;
  const z = config.zoho;
  const res = await fetch(`${z.accountsUrl}/oauth/v2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ refresh_token: z.refreshToken, client_id: z.clientId, client_secret: z.clientSecret, grant_type: "refresh_token" }),
  });
  const b = (await res.json()) as any;
  if (!b.access_token) throw new Error(`Zoho sign-in failed: ${JSON.stringify(b).slice(0, 200)}`);
  token = { v: b.access_token, exp: Date.now() + Number(b.expires_in ?? 3600) * 1000 };
  return token.v;
}

async function zoho(method: string, path: string, body?: unknown) {
  const res = await fetch(`${config.zoho.apiBase}/crm/v5${path}`, {
    method,
    headers: { Authorization: `Zoho-oauthtoken ${await zohoToken()}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const b = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Zoho ${method} ${path} failed [${res.status}] ${JSON.stringify(b).slice(0, 200)}`);
  return b;
}

/** Contacts first, then Leads. Caches the match in `customers`. */
export async function findCustomer(e164: string): Promise<{ module: "Contacts" | "Leads"; id: string; name: string } | null> {
  const cached = db.query("SELECT zoho_module, zoho_id, name FROM customers WHERE phone = ? AND zoho_id IS NOT NULL").get(e164) as any;
  if (cached) return { module: cached.zoho_module, id: cached.zoho_id, name: cached.name };
  const national = e164.replace(/^\+91/, "");
  for (const module of ["Contacts", "Leads"] as const) {
    for (const q of [national, e164]) {
      const b = await zoho("GET", `/${module}/search?phone=${encodeURIComponent(q)}`);
      const rec = b?.data?.[0];
      if (rec) {
        const name = rec.Full_Name ?? [rec.First_Name, rec.Last_Name].filter(Boolean).join(" ");
        db.query(
          "INSERT INTO customers(phone, name, zoho_module, zoho_id) VALUES (?,?,?,?) ON CONFLICT(phone) DO UPDATE SET name=excluded.name, zoho_module=excluded.zoho_module, zoho_id=excluded.zoho_id, updated_at=datetime('now')",
        ).run(e164, name, module, rec.id);
        return { module, id: rec.id, name };
      }
    }
  }
  return null;
}

export async function logCall(input: {
  customer: string;
  direction: "inbound" | "outbound";
  startedAt: string;
  durationS: number;
  staffName?: string;
  recordingUrl?: string;
}): Promise<string | null> {
  const match = await findCustomer(input.customer);
  const mm = String(Math.floor(input.durationS / 60)).padStart(2, "0");
  const ss = String(input.durationS % 60).padStart(2, "0");
  const rec: Record<string, unknown> = {
    Subject: `${input.direction === "inbound" ? "Incoming" : "Outgoing"} call ${input.customer}${input.staffName ? ` – ${input.staffName}` : ""}`,
    Call_Type: input.direction === "inbound" ? "Inbound" : "Outbound",
    Call_Start_Time: input.startedAt.replace(/\.\d{3}Z$/, "+00:00"),
    Call_Duration: `${mm}:${ss}`,
    Description: [match ? "" : `Unknown caller ${input.customer}.`, input.recordingUrl ? `Recording: ${input.recordingUrl}` : ""].filter(Boolean).join("\n"),
  };
  if (match?.module === "Contacts") rec.Who_Id = { id: match.id };
  if (match?.module === "Leads") {
    rec.What_Id = { id: match.id };
    rec.$se_module = "Leads";
  }
  const b = await zoho("POST", "/Calls", { data: [rec] });
  return b?.data?.[0]?.details?.id ?? null;
}
