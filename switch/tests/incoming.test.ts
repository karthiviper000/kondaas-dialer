import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
process.env.SWITCH_DATA_DIR ??= mkdtempSync(`${tmpdir()}/sw-`);
const { config } = await import("../src/config");
(config as any).dataDir = process.env.SWITCH_DATA_DIR; (config as any).switching = { ...config.switching, enabled: true };
const { db } = await import("../src/db");
const { seal } = await import("../src/secret");
const { handle, setIpResolver } = await import("../src/server");
const { createSession } = await import("../src/auth");
const { vonage } = await import("../src/vonage");
const { pollOnce, addPendingCall } = await import("../src/engine");
const { ensureRuleForStaff } = await import("../src/routing");
test("the app hears the customer's number when a company call is moved to the staff SIM", async () => {
  setIpResolver(() => "127.0.0.1");
  for (const t of ["forwards", "no_answer", "rule_staff", "calls", "rules", "rollout", "customers", "staff"]) db.exec(`DELETE FROM ${t}`);
  db.exec("INSERT INTO rollout(extension,name,number) VALUES ('464','YAZ','+918925871393')"); db.exec("INSERT INTO customers(phone,name) VALUES ('+916379653963','Ravi Textiles')");
  const add = db.query("INSERT INTO staff(id,name,username,password_hash,role,extension,vonage_number,mobile,status) VALUES (?,?,?,'x','staff',?,?,?,'available')");
  add.run(2, "Yazhini", "y", "464", "+918925871393", seal("+919245805131")); add.run(3, "Sasi", "s", "408", "+918925855484", seal("+919244415551"));
  ensureRuleForStaff(2, "t"); db.exec("UPDATE rules SET enabled = 1, when_mode = 'always' WHERE match_number = '464'");
  const T = createSession(2, "app"), T3 = createSession(3, "app");
  const get = async (p: string, t = T) => (await handle(new Request("http://localhost" + p, { headers: { authorization: `Bearer ${t}` } }))).json() as any;
  let live: any[] = []; const moves: any[] = []; let known: any = null;
  (vonage as any).liveCalls = async () => live;
  (vonage as any).redirect = async (id: string, to: any, from: any) => { known = (await get("/api/app/incoming")).call; moves.push({ to, from }); return "direct"; };
  const waiting = get("/api/app/chat/wait?since=0&call=0&seconds=5"), t0 = Date.now();
  await Bun.sleep(20);
  live = [{ call_id: "k1", direction: "INBOUND", status: "ringing", from_number: "916379653963", to_number: "918925871393", extension: "464" }];
  await pollOnce();
  expect(moves).toHaveLength(1); expect(moves[0].from).toBe("+918925871393"); // Vonage still gets the company side
  expect(known).toMatchObject({ number: "+916379653963", name: "Ravi Textiles", line: "+918925871393" }); // known before the call is moved
  expect((await waiting).call.number).toBe("+916379653963"); expect(Date.now() - t0).toBeLessThan(1500);
  expect((await get("/api/app/incoming", T3)).call).toBe(null); // nobody else
  live = []; await pollOnce(); expect((await get("/api/app/incoming")).call).toBe(null);
  // Sasi calls Yazhini through the app: the name, never Sasi's own number
  db.exec("INSERT INTO calls(id,vonage_call_id,direction,customer_number,staff_id,started_at,result,source) VALUES (900,'req-1','outbound','+919245805131',3,'2026-12-31T05:00:00Z','requested','tap')");
  addPendingCall({ staffId: 3, staffName: "Sasi", customer: "+919245805131", callerId: "+918925855484", dbId: 900 }, "+919244415551");
  live = [{ call_id: "k2", direction: "INBOUND", status: "ringing", from_number: "919244415551", to_number: "918925855484", extension: "408" }];
  await pollOnce();
  const c = (await get("/api/app/incoming")).call; expect(c).toMatchObject({ name: "Sasi", colleague: true, number: null }); expect(JSON.stringify(c)).not.toContain("9244415551");
  live = []; await pollOnce();
});
