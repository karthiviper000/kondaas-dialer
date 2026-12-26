import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
process.env.SWITCH_DATA_DIR ??= mkdtempSync(`${tmpdir()}/sw-`);
const { config } = await import("../src/config");
(config as any).dataDir = process.env.SWITCH_DATA_DIR;
const { db, unlockNumbers } = await import("../src/db");
const { seal, open } = await import("../src/secret");
const { handle, setIpResolver } = await import("../src/server");
const { createSession } = await import("../src/auth");
const { ruleMembers } = await import("../src/routing");

const rawMobile = (id: number) => (new (require("bun:sqlite").Database)(db.filename).query("SELECT mobile FROM staff WHERE id = ?").get(id) as any).mobile;
let ip = 0, admin = "";
const post = (path: string, body: any, t?: string, method = "POST") => handle(new Request("http://x" + path, { method, headers: t ? { authorization: `Bearer ${t}` } : {}, body: JSON.stringify(body) }));
const code = async (who: any) => { const r = await post("/api/app-code", who, admin); return { status: r.status, ...((await r.json()) as any) }; };
const reg = async (mobile: string, c: string) => { const r = await post("/api/login", { kind: "app", mobile, code: c }); return { status: r.status, ...((await r.json()) as any) }; };

beforeEach(() => {
  setIpResolver(() => `10.0.0.${++ip}`);
  for (const t of ["app_codes", "forwards", "no_answer", "rule_staff", "calls", "recordings", "rules", "rollout", "customers", "staff"]) db.exec(`DELETE FROM ${t}`);
  db.exec("INSERT INTO staff(id,name,username,password_hash,role) VALUES (1,'boss','boss','x','admin')");
  db.exec("INSERT INTO rollout(extension,name,number) VALUES ('501','ANU','+914400000501'),('502','BALA','+914400000502'),('503','NONUM',NULL)");
  admin = createSession(1, "dashboard");
});

test("IT makes a code, staff enter their number, it is linked and encrypted", async () => {
  const c = await code({ extension: "501" });
  expect(c.code).toMatch(/^501-\d{6}$/);
  const r = await reg("90000 11111", c.code.replace("-", " "));
  expect(r.status).toBe(200);
  expect(r.user.mobile).toBe("+919000011111"); expect(r.user.vonage_number).toBe("+914400000501");
  expect(rawMobile(r.user.id)).toStartWith("enc1:");
  const files = [db.filename, db.filename + "-wal"].map((f) => readFileSync(f, "latin1")).join("");
  expect(files.includes("9000011111")).toBe(false);
  const rule = db.query("SELECT id, enabled FROM rules WHERE match_number='501'").get() as any;
  expect(rule.enabled).toBe(0); expect(ruleMembers(rule.id)[0]!.mobile).toBe("+919000011111");
  const roll = (await (await handle(new Request("http://x/api/rollout", { headers: { authorization: `Bearer ${admin}` } }))).json()) as any;
  expect(roll.rows[0].staff.mobile).toBe("+919000011111"); expect(roll.rows[0].seen.app).toBe(true);
  const call = await post("/api/app/call", { customer: "9000099999" }, r.token);
  expect(((await call.json()) as any).dial).toBe("+914400000501");
});
test("a code works once; a new code cancels the old one", async () => {
  const a = await code({ extension: "501" }), b = await code({ extension: "501" });
  expect((await reg("9000011111", a.code)).status).toBe(401);
  expect((await reg("9000011111", b.code)).status).toBe(200);
  expect((await reg("9000011111", b.code)).status).toBe(401);
});
test("five wrong tries cancel the code; expired codes don't work", async () => {
  const c = await code({ extension: "501" }), wrong = `501-${c.code.endsWith("000000") ? "111111" : "000000"}`;
  for (let i = 0; i < 5; i++) expect((await reg("9000011111", wrong)).status).toBe(401);
  expect((await reg("9000011111", c.code)).status).toBe(401);
  const d = await code({ extension: "501" });
  db.exec("UPDATE app_codes SET expires_at = '2020-01-01T00:00:00.000Z'");
  expect((await reg("9000011111", d.code)).status).toBe(401);
});
test("refuses someone else's number, a company number and a landline; the code survives", async () => {
  expect((await reg("9000011111", (await code({ extension: "501" })).code)).status).toBe(200);
  const c = await code({ extension: "502" });
  expect((await reg("9000011111", c.code)).status).toBe(409);
  expect((await reg("04400000501", c.code)).status).toBe(400);
  db.exec("UPDATE rollout SET number = '+919111100000' WHERE extension = '503'");
  expect((await reg("9111100000", c.code)).status).toBe(400);
  expect((await reg("9000022222", c.code)).status).toBe(200);
});
test("new SIM: number replaced, old phone signed out", async () => {
  const a = await reg("9000011111", (await code({ extension: "501" })).code);
  const b = await reg("9000033333", (await code({ staff_id: a.user.id })).code);
  expect(b.user.id).toBe(a.user.id); expect(b.user.mobile).toBe("+919000033333");
  expect((await post("/api/app/ping", {}, a.token)).status).toBe(401);
  expect((await post("/api/app/ping", {}, b.token)).status).toBe(200);
});
test("only admins make codes; no company number, no code; guessing is slowed", async () => {
  db.exec("INSERT INTO staff(id,name,username,password_hash,role,extension) VALUES (7,'lead','lead','x','lead','501')");
  expect((await post("/api/app-code", { extension: "501" }, createSession(7, "dashboard"))).status).toBe(403);
  expect((await code({ extension: "503" })).status).toBe(400);
  setIpResolver(() => "9.9.9.9");
  for (let i = 0; i < 15; i++) await reg("9000011111", "501-000000");
  expect((await reg("9000011111", "501-000000")).status).toBe(429);
});
test("numbers typed on the web are encrypted too, duplicates refused, and can be unlocked", async () => {
  const mk = (n: string, mobile: string) => post("/api/staff", { name: n, username: n, mobile }, admin);
  const id = ((await (await mk("asha", "9000044444")).json()) as any).id;
  expect(rawMobile(id)).toStartWith("enc1:"); expect((await mk("ravi", "9000044444")).status).toBe(409);
  expect(open(seal("+919000044444"))).toBe("+919000044444"); expect(open("enc1:AAAA")).toBe(null);
  unlockNumbers(); expect(rawMobile(id)).toBe("+919000044444");
});
