import { afterEach, beforeEach, expect, test } from "bun:test";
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
let live: any[] = [], moves: any[] = [], refuse = false, T = "", S = "", A = "";
const api = async (t: string, method: string, p: string, body?: any) => { const r = await handle(new Request("http://localhost" + p, { method, headers: { authorization: `Bearer ${t}` }, ...(body ? { body: JSON.stringify(body) } : {}) })); return { status: r.status, ...((await r.json()) as any) }; };
beforeEach(async () => {
  setIpResolver(() => "127.0.0.1"); live = []; moves = []; refuse = false;
  (vonage as any).liveCalls = async () => live; (vonage as any).legs = async () => []; (vonage as any).redirect = async (id: string, to: any, from: any) => { if (refuse) throw new Error("no"); moves.push([id, to, from]); return "direct"; };
  for (const t of ["desk_sip", "forwards", "no_answer", "rule_staff", "calls", "rules", "rollout", "customers", "staff"]) db.exec(`DELETE FROM ${t}`); db.exec("DELETE FROM kv WHERE k = 'sip'");
  db.exec("INSERT INTO rollout(extension,name,number) VALUES ('464','YAZ','+918925871393'),('415','REEGAN','+918925873547')"); db.exec("INSERT INTO customers(phone,name) VALUES ('+916379653963','Ravi Textiles')");
  const add = db.query("INSERT INTO staff(id,name,username,password_hash,role,extension,vonage_number,mobile,status) VALUES (?,?,?,'x',?,?,?,?,'available')");
  add.run(1, "Boss", "boss", "admin", null, null, null); add.run(2, "Yazhini", "y", "staff", "464", "+918925871393", seal("+919245805131")); add.run(3, "Reegan", "r", "staff", "415", "+918925873547", null);
  A = createSession(1, "dashboard"); T = createSession(2, "app"); S = createSession(3, "app"); await pollOnce();
});
afterEach(async () => { live = []; await pollOnce(); });
const ring = (o: any = {}) => ({ call_id: "D1", direction: "INBOUND", status: "ringing", from_number: "916379653963", to_number: "918925871393", extension: "464", ...o });
test("the PC hears about a ringing call at once, and only the person called", async () => {
  const a = await api(T, "GET", "/api/app/desk/wait?rev=0"), w = api(T, "GET", `/api/app/desk/wait?rev=${a.rev}&seconds=5`), t0 = Date.now();
  await Bun.sleep(30); live = [ring()]; await pollOnce(); const r = await w;
  expect(Date.now() - t0).toBeLessThan(1000); expect(r.calls).toMatchObject([{ id: "D1", state: "ringing", number: "+916379653963", name: "Ravi Textiles", colleague: false, line: "+918925871393" }]);
  expect((await api(S, "GET", "/api/app/desk/wait?rev=0")).calls).toEqual([]); expect((await api(S, "POST", "/api/app/desk/call/D1/move", { extension: "464" })).status).toBe(404);
  live = [ring({ status: "on-call" })]; await pollOnce(); expect((await api(T, "GET", "/api/app/desk/wait?rev=0")).calls[0].state).toBe("talking");
  live = []; await pollOnce(); expect((await api(T, "GET", "/api/app/desk/wait?rev=0")).calls).toEqual([]);
});
test("colleagues: name only, never a private number; own app calls don't pop up", async () => {
  live = [ring({ call_id: "D2", from_number: "919245805131", to_number: "918925873547", extension: "415" }), ring({ call_id: "D3", from_number: "919245805131" }), ring({ call_id: "D4", direction: "INTRA_PBX", from_number: "464", to_number: "415", extension: undefined })]; await pollOnce();
  const r = await api(S, "GET", "/api/app/desk/wait?rev=0"); expect(JSON.stringify(r)).not.toContain("9245805131");
  expect(r.calls.map((c: any) => [c.id, c.name, c.number])).toEqual([["D2", "Yazhini", null], ["D4", "YAZ", "464"]]); expect((await api(T, "GET", "/api/app/desk/wait?rev=0")).calls).toEqual([]);
});
test("send a ringing call to my mobile or to a colleague; the switch's rules then leave it alone", async () => {
  ensureRuleForStaff(2, "t"); db.exec("UPDATE rules SET enabled = 1, when_mode = 'desk_first'");
  live = [ring({ call_id: "D5" })]; await pollOnce();
  expect((await api(T, "POST", "/api/app/desk/call/D5/move", {})).ok).toBe(true); expect(moves).toEqual([["D5", { type: "pstn", destination: "+919245805131" }, "+918925871393"]]);
  expect((await api(T, "GET", "/api/app/incoming")).call.number).toBe("+916379653963"); await pollOnce(); await pollOnce(); expect(moves).toHaveLength(1); expect((await api(T, "GET", "/api/app/desk/wait?rev=0")).calls).toEqual([]);
  live = [ring({ call_id: "D6" })]; await pollOnce(); await api(T, "POST", "/api/app/desk/call/D6/move", { extension: "415" }); await pollOnce();
  expect(moves[1]).toEqual(["D6", { type: "extension", destination: "415" }, "+918925871393"]); expect((await api(S, "GET", "/api/app/desk/wait?rev=0")).calls[0].id).toBe("D6");
  live = [ring({ call_id: "D7" })]; await pollOnce(); refuse = true; expect((await api(T, "POST", "/api/app/desk/call/D7/move", { extension: "415" })).status).toBe(502); expect((await api(T, "GET", "/api/app/desk/wait?rev=0")).calls[0].id).toBe("D7");
  expect((await api(T, "POST", "/api/app/desk/call/D7/move", { extension: "999" })).status).toBe(400); expect((await api(S, "POST", "/api/app/desk/call/D7/move", {})).status).toBe(404);
});
test("SIP details: only IT sets them, passwords stay encrypted and go only to that person's PC", async () => {
  expect((await api(T, "PUT", "/api/desk", { server: "x.y" })).status).toBe(403); expect((await api(T, "GET", "/api/app/desk/setup")).sip).toBe(null);
  const r = await api(A, "PUT", "/api/desk", { server: "sip.example.com", transport: "tls", lines: "464, u464, pa ss-1\n999, a, b\n415,only" });
  expect(r).toMatchObject({ saved: 1, server: { port: 5061 } }); expect(r.skipped).toHaveLength(2); expect(JSON.stringify(r)).not.toContain("pa ss-1");
  expect((db.query("SELECT secret FROM desk_sip").get() as any).secret).toStartWith("enc1:");
  expect((await api(T, "GET", "/api/app/desk/setup")).sip).toMatchObject({ server: "sip.example.com", username: "u464", auth: "u464", password: "pa ss-1" }); expect((await api(S, "GET", "/api/app/desk/setup")).sip).toBe(null);
  expect((await api(A, "PUT", "/api/desk", { server: "http://bad host" })).status).toBe(400);
});
