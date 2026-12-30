import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
process.env.SWITCH_DATA_DIR ??= mkdtempSync(`${tmpdir()}/sw-`);
const { config } = await import("../src/config");
(config as any).dataDir = process.env.SWITCH_DATA_DIR;
const { db } = await import("../src/db");
const { handle } = await import("../src/server");
const { createSession } = await import("../src/auth");
const { engineState } = await import("../src/engine");
for (const t of ["app_codes", "forwards", "no_answer", "rule_staff", "calls", "recordings", "rules", "rollout", "customers", "staff"]) db.exec(`DELETE FROM ${t}`);
db.exec("INSERT INTO staff(id,name,username,password_hash,role,team,extension) VALUES (1,'boss','boss','x','admin',NULL,NULL),(2,'yaz','yaz','x','staff','TN ','464'),(3,'sasi','sasi','x','lead','service','408')");
db.exec("INSERT INTO rollout(extension,name,number,team) VALUES ('464','Y','+914400000464',NULL),('408','S',NULL,NULL),('457','niv','+914400000457','tn'),('404','mah',NULL,NULL)");
const at = (m: number) => new Date(Date.now() - m * 1000).toISOString();
let n = 0;
const call = (line: string | null, staff: number | null, dir: string, d: number, res = "answered", m = 1) => db.query("INSERT INTO calls(vonage_call_id,direction,customer_number,staff_id,started_at,duration_s,result,source,line) VALUES (?,?,?,?,?,?,?,'recording',?)").run(`p${++n}`, dir, "+919000099999", staff, at(m), d || null, res, line);
call("464", null, "inbound", 60); call("464", 2, "outbound", 120); call("464", 3, "inbound", 30); // sasi took one of yaz's calls
call("457", null, "outbound", 100); call("404", null, "inbound", 0, "missed"); call(null, null, "inbound", 10); call("464", 2, "outbound", 50, "answered", 3 * 86400);
const A = createSession(1, "dashboard"), L = createSession(3, "dashboard");
const get = async (p: string, t = A) => { const r = await handle(new Request("http://x" + p, { headers: { authorization: `Bearer ${t}` } })); return (await r.json()) as any; };
const put = (b: any, t = A) => handle(new Request("http://x/api/teams", { method: "PUT", headers: { authorization: `Bearer ${t}` }, body: JSON.stringify(b) }));

test("people and teams; same team typed differently is one", async () => {
  const p = await get("/api/people");
  expect(p.teams.length).toBe(2); expect(p.people.find((x: any) => x.ext === "457").team).toBe(p.people.find((x: any) => x.ext === "464").team);
});
test("report: a call counts for whoever took it, and nothing is lost", async () => {
  const r = await get(`/api/report?from=${encodeURIComponent(at(3600))}`), of = (e: string) => r.rows.find((x: any) => x.ext === e);
  expect([of("464").calls, of("464").talk_s, of("464").inbound]).toEqual([2, 180, 1]);
  expect(of("408").calls).toBe(1); expect(of("404").missed).toBe(1); expect(r.rest.calls).toBe(1);
  expect(r.rows.reduce((a: number, x: any) => a + x.calls, 0) + r.rest.calls).toBe(6);
});
test("dashboard for one person and one team", async () => {
  engineState.liveCalls = [{ call_id: "a", direction: "inbound", from_number: "919000099999", to_number: "464" }, { call_id: "b", direction: "outbound", from_number: "404", to_number: "919000088888" }, { call_id: "c", direction: "inbound", from_number: "919000099999", to_number: "914400000457" }] as any;
  const all = await get("/api/overview"), y = await get("/api/overview?who=line:464"), t = await get("/api/overview?who=team:TN");
  expect([all.kpi.total, y.kpi.total, t.kpi.total]).toEqual([6, 2, 3]);
  expect(y.kpi.avg_talk_s).toBe(90); expect(y.daily.reduce((a: number, d: any) => a + d.total, 0)).toBe(3);
  expect([all.live.length, y.live.length, t.live.length]).toEqual([3, 1, 2]); expect(y.phones.length).toBe(1);
  const d = await get("/api/overview/day?ago=3&who=team:tn"); expect(d.hourly.reduce((a: number, h: any) => a + h.outbound, 0)).toBe(1);
  expect((await get("/api/overview?who=team:none")).kpi.total).toBe(0);
  expect((await get("/api/history?line=team:TN")).total).toBe(4);
  expect((await get("/api/history?line=464")).total).toBe(3);
});
test("editing teams: admins only, move, rename, clear", async () => {
  expect((await put({ name: "X", exts: [] }, L)).status).toBe(403);
  expect((await put({ name: "Service", exts: ["464"] })).status).toBe(400); // exists: must be chosen first
  expect((await put({ name: "Support", was: "service", exts: ["408", "404"] })).status).toBe(200);
  let p = (await get("/api/people")).people, tm = (e: string) => p.find((x: any) => x.ext === e).team;
  expect([tm("408"), tm("404"), tm("464").toUpperCase()]).toEqual(["Support", "Support", "TN"]);
  expect((db.query("SELECT team FROM staff WHERE id=3").get() as any).team).toBe("Support");
  await put({ name: "Support", was: "Support", exts: ["464"] }); p = (await get("/api/people")).people;
  expect([tm("408"), tm("464")]).toEqual([null, "Support"]);
  engineState.liveCalls = [];
});
