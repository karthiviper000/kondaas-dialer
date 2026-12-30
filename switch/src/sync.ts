/**
 * Recording sync: every few minutes, list new Vonage recordings, store them, copy the audio to
 * SharePoint (if configured) and log the call in Zoho (if configured). Retries 5 times, then alerts.
 */
import { config, sharepointEnabled, zohoEnabled } from "./config";
import { addLog, db, type Staff } from "./db";
import { toE164 } from "./phone";
import { uploadRecording } from "./sharepoint";
import { vonage } from "./vonage";
import { logCall } from "./zoho";
import { fillLines } from "./history";
import { pushToWorkDrive } from "./workdrive";

export const syncState = { lastRunAt: null as string | null, lastError: null as string | null, lastCount: 0 };

function staffForExtension(ext: string | null): Staff | null {
  if (!ext) return null;
  return db.query("SELECT * FROM staff WHERE extension = ?").get(ext) as Staff | null;
}

/** Keep one recording from Vonage's list. False if we already have it. */
function saveRecording(r: any): boolean {
  const ext = Array.isArray(r.extensions) ? null : r.extension ?? null;
  const res = db
    .query(
      `INSERT OR IGNORE INTO recordings(id, vonage_call_id, direction, caller, dialled, extension, started_at, duration_s, size_bytes)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      String(r.id),
      r.call_id ?? null,
      String(r.call_direction ?? "").toLowerCase(),
      r.caller_id ?? null,
      r.dnis ?? null,
      ext ?? (/^\d{3,5}$/.test(String(r.caller_id)) ? String(r.caller_id) : null),
      r.start ? new Date(String(r.start).replace(/([+-]\d{2})(\d{2})$/, "$1:$2")).toISOString() : null,
      Math.round(Number(r.duration ?? 0) / 1000),
      r.file_size_in_bytes ?? null,
    );
  return res.changes > 0;
}

export async function syncRecordings() {
  const lastRow = db.query("SELECT MAX(started_at) m FROM recordings").get() as { m: string | null };
  const since = lastRow.m ? new Date(new Date(lastRow.m).getTime() - 2 * 3600_000) : new Date(Date.now() - 24 * 3600_000);
  let added = 0;
  // Oldest first, a few hours at a time: one request returns at most 2,000, so after a long stop a single
  // request would leave a hole. If this stops half-way, the next run goes on from the newest one saved.
  const STEP = 4 * 3600_000, end = Date.now();
  for (let t = since.getTime(); t < end; t += STEP) {
    const list = await vonage.recordings(new Date(t), new Date(Math.min(t + STEP, end)));
    db.transaction(() => {
      for (const r of list) if (saveRecording(r)) added++;
    })();
  }
  syncState.lastCount = added;
  if (added) addLog("info", `Recording sync: ${added} new recording(s)`);

  // Make sure every recording has a call row (outbound calls staff made, calls not handled by the switch).
  const orphans = db
    .query("SELECT r.* FROM recordings r LEFT JOIN calls c ON c.vonage_call_id = r.vonage_call_id WHERE c.id IS NULL AND r.vonage_call_id IS NOT NULL LIMIT 20000")
    .all() as any[];
  for (const r of orphans) {
    const outbound = r.direction === "outbound";
    const staff = staffForExtension(outbound ? r.caller : r.extension);
    const customer = toE164(outbound ? r.dialled : r.caller);
    db.query(
      "INSERT OR IGNORE INTO calls(vonage_call_id, direction, customer_number, staff_id, started_at, answered_at, ended_at, duration_s, result, source) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(r.vonage_call_id, outbound ? "outbound" : "inbound", customer, staff?.id ?? null, r.started_at, r.started_at, r.started_at, r.duration_s, "answered", "recording");
  }

  fillLines(new Date(Math.min(since.getTime(), Date.now() - 3 * 86_400_000)).toISOString());

  if (!sharepointEnabled() && !zohoEnabled()) return;
  const pending = db.query("SELECT * FROM recordings WHERE synced_at IS NULL AND sync_attempts < 5 ORDER BY started_at LIMIT 50").all() as any[];
  for (const r of pending) {
    try {
      const call = db.query("SELECT * FROM calls WHERE vonage_call_id = ?").get(r.vonage_call_id) as any;
      const staff: Staff | null = call?.staff_id ? (db.query("SELECT * FROM staff WHERE id = ?").get(call.staff_id) as Staff) : null;
      const customer = toE164(r.direction === "outbound" ? r.dialled : r.caller) ?? String(r.dialled ?? r.caller ?? "unknown");
      let url = r.sharepoint_url as string | null;
      if (sharepointEnabled() && !url) {
        const audio = new Uint8Array(await (await vonage.recordingAudio(r.id)).arrayBuffer());
        const d = new Date(r.started_at);
        const ist = new Date(d.getTime() + 330 * 60_000).toISOString();
        const folder = `${ist.slice(0, 4)}/${ist.slice(5, 7)}/${(staff?.name ?? "Unassigned").replace(/[\\/:*?"<>|#%]/g, "")}`;
        const file = `${ist.slice(0, 10)}_${ist.slice(11, 19).replace(/:/g, "")}_${r.direction}_${customer.replace(/\D/g, "")}.mp3`;
        const up = await uploadRecording(`${folder}/${file}`, audio);
        url = up.webUrl;
        db.query("UPDATE recordings SET sharepoint_url = ?, sharepoint_item_id = ? WHERE id = ?").run(up.webUrl, up.id, r.id);
      }
      if (zohoEnabled() && !r.zoho_record_id) {
        const zid = await logCall({
          customer,
          direction: r.direction === "outbound" ? "outbound" : "inbound",
          startedAt: r.started_at,
          durationS: r.duration_s ?? 0,
          staffName: staff?.name,
          recordingUrl: url ?? undefined,
        });
        db.query("UPDATE recordings SET zoho_record_id = ? WHERE id = ?").run(zid, r.id);
      }
      db.query("UPDATE recordings SET synced_at = datetime('now'), last_error = NULL WHERE id = ?").run(r.id);
    } catch (e) {
      const attempts = r.sync_attempts + 1;
      db.query("UPDATE recordings SET sync_attempts = ?, last_error = ? WHERE id = ?").run(attempts, String(e).slice(0, 500), r.id);
      if (attempts >= 5) addLog("error", `Recording ${r.id} failed to sync 5 times: ${e}`);
    }
  }
}

/** Missed calls not returned in time: any later outbound call to the same customer counts as returned. */
export function missedNotReturned() {
  const cutoff = new Date(Date.now() - config.sync.missedReturnMinutes * 60_000).toISOString();
  return db
    .query(
      `SELECT c.*, s.name staff_name FROM calls c LEFT JOIN staff s ON s.id = c.staff_id
       WHERE c.result = 'missed' AND c.started_at < ? AND c.started_at > datetime('now','-3 days')
       AND NOT EXISTS (SELECT 1 FROM calls o WHERE o.direction = 'outbound' AND o.customer_number = c.customer_number AND o.started_at > c.started_at)
       ORDER BY c.started_at DESC`,
    )
    .all(cutoff);
}

export function startSync() {
  if (!vonage.configured()) return;
  const run = async () => {
    try {
      await syncRecordings();
      syncState.lastError = null;
      await pushToWorkDrive().catch((e) => addLog("error", `WorkDrive upload failed: ${e}`));
    } catch (e) {
      syncState.lastError = String(e);
      addLog("error", `Recording sync failed: ${e}`);
    }
    syncState.lastRunAt = new Date().toISOString();
    setTimeout(run, config.sync.recordingsEveryMs);
  };
  setTimeout(run, 5000);
}
