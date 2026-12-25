import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
process.env.SWITCH_DATA_DIR ??= mkdtempSync(`${tmpdir()}/sw-`);
const { config } = await import("../src/config");
(config as any).dataDir = process.env.SWITCH_DATA_DIR;
const { db } = await import("../src/db");
const { vonage } = await import("../src/vonage");
const { handle } = await import("../src/server");
const { fillLines } = await import("../src/history");
const { createSession, hashPassword } = await import("../src/auth");
(vonage as any).recordingAudio = async (id: string) => new Response("mp3 " + id, { headers: { "content-type": "audio/mpeg" } });

for (const t of ["forwards", "no_answer", "rule_staff", "calls", "recordings", "rules", "rollout", "customers", "staff"]) db.exec(`DELETE FROM ${t}`);
const hash = await hashPassword("pass12345");
const add = (id: number, name: string, role: string, ext: string | null, own: number, num: string | null = null, team = "tn") =>
  db.query("INSERT INTO staff(id,name,username,password_hash,role,team,extension,vonage_number,mobile,own_history) VALUES (?,?,?,?,?,?,?,?,?,?)").run(id, name, name, hash, role, team, ext, num, `+91900000000${id}`, own);
add(1, "boss", "admin", null, 0); add(2, "yaz", "staff", "464", 1, "+918925871393"); add(3, "niv", "staff", "457", 0, "+918925871394"); add(4, "lead", "lead", "408", 0, null, "service");
const now = Date.now(), at = (m: number) => new Date(now - m * 60_000).toISOString();
const call = (id: string, dir: string, cust: string | null, m: number, x: any = {}) => db.query("INSERT INTO calls(vonage_call_id,direction,company_number,customer_number,staff_id,started_at,duration_s,result,source) VALUES (?,?,?,?,?,?,?,?,?)").run(id, dir, x.co ?? null, cust, x.staff ?? null, at(m), x.d ?? null, x.res ?? "answered", x.src ?? "recording");
const rec = (id: string, cid: string, dir: string, caller: string, dialled: string, ext: string | null = null) => db.query("INSERT INTO recordings(id,vonage_call_id,direction,caller,dialled,extension,started_at,duration_s) VALUES (?,?,?,?,?,?,?,60)").run(id, cid, dir, caller, dialled, ext, at(1));
call("in1", "inbound", "+919111111111", 10); rec("r1", "in1", "inbound", "919111111111", "918925871393"); rec("r1b", "in1", "inbound", "919111111111", "918925871393");
call("out1", "outbound", "+919222222222", 20, { staff: 3 }); rec("r2", "out1", "outbound", "457", "+919222222222", "457");
call("tap1", "outbound", "+919333333333", 30, { staff: 2, src: "tap", res: "in_progress" }); rec("r3", "tap1", "inbound", "919000000002", "918925871393");
call("miss", "inbound", "+919444444444", 40, { co: "457", res: "missed", src: "switch" });
call("intra", "inbound", null, 50); rec("r4", "intra", "intra_pbx", "464", "457", "464");
call("stuck", "outbound", "+919555555555", 600, { staff: 2, src: "tap", res: "in_progress" });
fillLines();

const tok = (id: number, kind: any = "dashboard") => createSession(id, kind);
const get = (path: string, t: string, method = "GET", body?: any) => handle(new Request("http://x" + path, { method, headers: { authorization: `Bearer ${t}` }, body: body && JSON.stringify(body) }));
const list = async (t: string, q = "") => ((await (await get("/api/history" + q, t)).json()) as any);

test("one row per call, with all its recordings and the right line", async () => {
  const r = await list(tok(1));
  expect(r.total).toBe(6);
  const in1 = r.rows.find((x: any) => x.other === "+919111111111");
  expect(in1.recordings.length).toBe(2); expect(in1.line).toBe("464"); expect(in1.who).toBe("yaz");
  expect(r.rows.find((x: any) => x.kind === "internal").other).toBe("457");
  expect(r.rows.find((x: any) => x.other === "+919333333333").result).toBe("answered");
  expect(r.rows.find((x: any) => x.other === "+919555555555").result).toBe("not_connected");
});
test("filters and search", async () => {
  const a = tok(1);
  expect((await list(a, "?show=missed")).total).toBe(1);
  expect((await list(a, "?show=in")).total).toBe(2);
  expect((await list(a, "?show=out")).total).toBe(3);
  expect((await list(a, "?show=rec")).total).toBe(4);
  expect((await list(a, "?line=457")).total).toBe(2);
  expect((await list(a, "?q=092222%2022222")).total).toBe(1);
  expect((await list(a, `?from=${encodeURIComponent(at(15))}`)).total).toBe(1);
});
test("staff only see and play their own", async () => {
  const y = tok(2), r = await list(y);
  expect(r.rows.map((x: any) => x.other).sort()).toEqual(["+919111111111", "+919333333333", "+919555555555", "457"]);
  expect((await list(y, "?line=457")).total).toBe(0);
  expect((await get("/api/history/audio/r1", y)).status).toBe(200);
  expect((await get("/api/history/audio/r2", y)).status).toBe(404);
  const csv = await (await get("/api/history/export", y)).text();
  expect(csv).toContain("091111 11111"); expect(csv).not.toContain("22222 22222");
  for (const p of ["/api/overview", "/api/calls", "/api/missed", "/api/app/recordings", "/api/staff", "/api/app/bootstrap"]) expect((await get(p, y)).status).toBe(403);
});
test("sign-in follows the switch, and turning it off works at once", async () => {
  const login = (username: string) => handle(new Request("http://x/api/login", { method: "POST", body: JSON.stringify({ username, password: "pass12345" }) }));
  expect((await login("niv")).status).toBe(403);
  const t = ((await (await login("yaz")).json()) as any).token;
  expect((await get("/api/history", t)).status).toBe(200);
  expect((await get("/api/staff/2", tok(4), "PUT", { own_history: 1 })).status).toBe(403); // leads can't
  expect((await get("/api/staff/2", tok(1), "PUT", { own_history: "0" })).status).toBe(200);
  expect((await get("/api/history", t)).status).toBe(401);
  expect((await get("/api/app/recordings", tok(2, "app"))).status).toBe(200); // phone app unchanged
});
test("removing someone who spoke to a customer works", async () => {
  db.query("INSERT INTO customers(phone,name,last_staff_id) VALUES ('+919111111111','Ravi',2)").run();
  db.query("INSERT OR REPLACE INTO rollout(extension,staff_id) VALUES ('464',2)").run();
  expect((await get("/api/rollout/464", tok(1), "DELETE")).status).toBe(200);
  expect(db.query("SELECT COUNT(*) n FROM staff WHERE id=2").get()).toEqual({ n: 0 });
});
