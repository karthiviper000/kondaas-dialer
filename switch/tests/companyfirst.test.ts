import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
process.env.SWITCH_DATA_DIR ??= mkdtempSync(`${tmpdir()}/sw-`);
const { config } = await import("../src/config");
(config as any).dataDir = process.env.SWITCH_DATA_DIR; (config.switching as any).enabled = true;
const { db } = await import("../src/db");
const { seal } = await import("../src/secret");
const { handle, setIpResolver } = await import("../src/server");
const { createSession } = await import("../src/auth");
const { vonage } = await import("../src/vonage");
const { pollOnce } = await import("../src/engine");
const { ensureRuleForStaff } = await import("../src/routing");
let live: any[] = [], legs: any[] = [], moves: any[] = [], started: any[] = [], hung: string[] = [], refuse = false, k = 0, T = "", A = "";
const api = async (t: string, method: string, p: string, body?: any) => { const r = await handle(new Request("http://localhost" + p, { method, headers: { authorization: `Bearer ${t}` }, ...(body ? { body: JSON.stringify(body) } : {}) })); return { status: r.status, ...((await r.json()) as any) }; };
beforeEach(async () => {
  setIpResolver(() => "127.0.0.1"); live = []; (vonage as any).liveCalls = async () => live; await pollOnce();
  (vonage as any).legs = async () => legs; (vonage as any).hangup = async (id: string) => { hung.push(id); };
  (vonage as any).redirect = async (id: string, to: any, from: any) => { if (refuse) throw new Error("400 no"); moves.push([id, to.destination, from]); return "direct"; };
  (vonage as any).click2dial = async (from: any, to: string) => { started.push([from, to]); return `F${++k}`; };
  legs = []; moves = []; started = []; hung = []; refuse = false;
  for (const t of ["forwards", "no_answer", "rule_staff", "calls", "rules", "rollout", "customers", "staff"]) db.exec(`DELETE FROM ${t}`); db.exec("DELETE FROM kv WHERE k = 'companyfirst'");
  db.exec("INSERT INTO rollout(extension,name,number) VALUES ('464','YAZ','+918925871393'),('415','REEGAN','+918925873547'),('408','SASI','+918925855484')");
  const add = db.query("INSERT INTO staff(id,name,username,password_hash,role,extension,vonage_number,mobile,status) VALUES (?,?,?,'x',?,?,?,?,'available')");
  add.run(1, "Boss", "boss", "admin", null, null, null); add.run(2, "Yazhini", "y", "staff", "464", "+918925871393", seal("+919245805131")); add.run(3, "Sasi", "s", "staff", "408", "+918925855484", seal("+919244415551"));
  ensureRuleForStaff(2, "t"); db.exec("UPDATE rules SET enabled = 1, when_mode = 'always'"); A = createSession(1, "dashboard"); T = createSession(2, "app");
});
const end = async () => { live = []; await pollOnce(); await Bun.sleep(2600); await pollOnce(); };

test("typing a colleague's company number goes to their SIM when they have the app", async () => {
  const r = await api(T, "POST", "/api/app/call", { customer: "08925855484" });
  expect(r).toMatchObject({ mode: "dialin", dial: "+918925871393", name: "Sasi" }); expect(JSON.stringify(r)).not.toContain("9244415551");
  live = [{ call_id: "S1", direction: "INBOUND", status: "ringing", from_number: "919245805131", to_number: "918925871393", extension: "464" }]; await pollOnce();
  expect(moves).toEqual([["S1", "+919244415551", "+918925871393"]]);
  expect((await api(T, "POST", "/api/app/call", { customer: "8925871393" })).status).toBe(400); // own number
});
test("a Vonage-only user: as before while the switch is off, company side first when it is on", async () => {
  expect((await api(T, "POST", "/api/app/call", { customer: "8925873547" })).mode).toBe("dialin"); expect(started).toEqual([]);
  expect((await api(T, "PUT", "/api/company-first", { on: true })).status).toBe(403);
  await api(A, "PUT", "/api/company-first", { on: true }); live = []; await pollOnce();
  expect(await api(T, "POST", "/api/app/call", { customer: "8925873547" })).toMatchObject({ mode: "callback", name: "REEGAN" });
  expect(started).toEqual([[{ type: "extension", destination: "415" }, "+918925871393"]]); // no SIM number anywhere
  const id = `F${k}`; live = [{ call_id: id, direction: "OUTBOUND", status: "ringing", from_number: "415", to_number: "918925871393" }];
  legs = [{ extension: "415", status: "ringing" }]; await pollOnce(); expect(moves).toEqual([]); // the other person hasn't answered
  legs = [{ extension: "415", status: "answered" }, { extension: "464", status: "ringing" }]; await pollOnce();
  expect(moves).toEqual([[id, "+919245805131", "+918925871393"]]);
  expect((await api(T, "GET", "/api/app/incoming")).call).toMatchObject({ name: "REEGAN", colleague: true, number: null });
  await Bun.sleep(1600); live[0].status = "on-call"; await pollOnce(); expect(moves).toHaveLength(1); await end();
  expect((await api(A, "GET", "/api/company-first")).last).toMatchObject({ result: "ok", moved: true, done: true });
  expect(db.query("SELECT result FROM calls WHERE vonage_call_id = ?").get(id)).toEqual({ result: "answered" });
}, 15000);
test("also when Vonage shows the second side as a new incoming call", async () => {
  await api(A, "POST", "/api/company-first/try", { staff_id: 2, extension: "415" });
  live = [{ call_id: `F${k}`, direction: "OUTBOUND", status: "ringing", from_number: "415", to_number: "918925871393" }, { call_id: "N1", direction: "INBOUND", status: "ringing", from_number: "918925873547", to_number: "918925871393", extension: "464" }];
  await pollOnce(); expect(moves).toEqual([["N1", "+919245805131", "+918925871393"]]); await end();
}, 15000);
test("a refused move ends the call and says so", async () => {
  await api(A, "POST", "/api/company-first/try", { staff_id: 2, extension: "415" }); refuse = true;
  live = [{ call_id: `F${k}`, direction: "OUTBOUND", status: "on-call", from_number: "415", to_number: "918925871393" }]; legs = [{ extension: "415", status: "answered" }, { extension: "464", status: "ringing" }];
  for (let i = 0; i < 7; i++) await pollOnce();
  const s = (await api(A, "GET", "/api/company-first")).last; expect(s).toMatchObject({ result: "failed", done: true }); expect(hung).toContain(`F${k}`);
  expect(JSON.stringify(s)).not.toContain("9245805131"); expect((await api(A, "POST", "/api/company-first/try", { staff_id: 2, extension: "408" })).status).toBe(400);
});
