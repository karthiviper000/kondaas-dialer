/** Upload recordings to SharePoint through Microsoft Graph (app registration with Sites.Selected). */
import { config } from "./config";

let token: { v: string; exp: number } | null = null;

async function graphToken(): Promise<string> {
  if (token && Date.now() < token.exp - 60_000) return token.v;
  const sp = config.sharepoint;
  const res = await fetch(`https://login.microsoftonline.com/${sp.tenantId}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: sp.clientId,
      client_secret: sp.clientSecret,
      scope: "https://graph.microsoft.com/.default",
      grant_type: "client_credentials",
    }),
  });
  const b = (await res.json()) as any;
  if (!res.ok) throw new Error(`Graph sign-in failed: ${JSON.stringify(b).slice(0, 200)}`);
  token = { v: b.access_token, exp: Date.now() + b.expires_in * 1000 };
  return token.v;
}

const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");

/** Upload bytes to `<root>/<relativePath>`; returns the item id and web URL. */
export async function uploadRecording(relativePath: string, bytes: Uint8Array): Promise<{ id: string; webUrl: string }> {
  const t = await graphToken();
  const sp = config.sharepoint;
  const itemPath = enc(`${sp.rootFolder}/${relativePath}`);
  const base = `https://graph.microsoft.com/v1.0/drives/${sp.driveId}/root:/${itemPath}`;

  if (bytes.length <= 4 * 1024 * 1024) {
    const res = await fetch(`${base}:/content?@microsoft.graph.conflictBehavior=replace`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${t}`, "Content-Type": "audio/mpeg" },
      body: new Blob([bytes as Uint8Array<ArrayBuffer>]),
    });
    const b = (await res.json()) as any;
    if (!res.ok) throw new Error(`SharePoint upload failed: ${JSON.stringify(b).slice(0, 200)}`);
    return { id: b.id, webUrl: b.webUrl };
  }

  const s = await fetch(`${base}:/createUploadSession`, {
    method: "POST",
    headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" },
    body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "replace" } }),
  });
  const session = (await s.json()) as any;
  if (!s.ok) throw new Error(`SharePoint upload session failed: ${JSON.stringify(session).slice(0, 200)}`);
  const chunk = 5 * 320 * 1024;
  let last: any;
  for (let start = 0; start < bytes.length; start += chunk) {
    const end = Math.min(start + chunk, bytes.length);
    const r = await fetch(session.uploadUrl, {
      method: "PUT",
      headers: { "Content-Range": `bytes ${start}-${end - 1}/${bytes.length}` },
      body: new Blob([bytes.slice(start, end) as Uint8Array<ArrayBuffer>]),
    });
    last = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`SharePoint chunk failed: ${JSON.stringify(last).slice(0, 200)}`);
  }
  return { id: last.id, webUrl: last.webUrl };
}
