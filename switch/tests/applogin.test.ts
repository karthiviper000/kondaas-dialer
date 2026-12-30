import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
process.env.SWITCH_DATA_DIR ??= mkdtempSync(`${tmpdir()}/sw-`);
const { config } = await import("../src/config");
(config as any).dataDir = process.env.SWITCH_DATA_DIR;
const { db, unlockNumbers } = await import("../src/db");
const { seal, open } = await import("../src/secret");
const { handle, setIpResolver, origin } = await import("../src/server");
const { createSession, hashPassword } = await import("../src/auth");
const { vonage } = await import("../src/vonage");
const { syncRecordings } = await import("../src/sync");
const short = await hashPassword("short1"), long = await hashPassword("a-long-password-1");
const raw = (id: number) => (new (require("bun:sqlite").Database)(db.filename).query("SELECT mobile FROM staff WHERE id = ?").get(id) as any).mobile;
let n = 0, admin = "";
const NET = (ip = `8.8.${++n >> 8}.${n & 255}`) => ({ host: "x.ts.net", "x-forwarded-for": ip });
const post = async (path: string, body: any, t?: string, h: any = {}, method = "POST") => {
  const r = await handle(new Request("http://localhost" + path, { method, headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), ...h }, body: JSON.stringify(body) }));
  return { status: r.status, h: r.headers, ...((await r.json()) as any) };
};
beforeEach(() => {
  setIpResolver(() => "127.0.0.1");
  for (const t of ["forwards", "no_answer", "rule_staff", "calls", "recordings", "rules", "rollout", "customers", "staff"]) db.exec(`DELETE FROM ${t}`);
  db.query("INSERT INTO staff(id,name,username,password_hash,role) VALUES (1,'boss','boss',?,'admin'),(2,'old','old',?,'admin')").run(long, short);
  db.exec("INSERT INTO rollout(extension,name,number) VALUES ('501','ANU','+914400000501'),('502','BALA','+914400000502'),('503','NONUM',NULL)");
  admin = createSession(1, "dashboard");
});
const login = (u: string, p: string, h: any = NET(), kind = "app") => post("/api/login", { username: u, password: p, kind }, undefined, h);

test("IT makes a login; staff sign in over the internet, then give their number once", async () => {
  const c = await post("/api/app-login", { extension: "501" }, admin);
  expect(c.password).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  const s = await login(c.username, c.password);
  expect(s.status).toBe(200); expect(s.user.mobile).toBe(null); expect(s.h.get("strict-transport-security")).toBeTruthy();
  const m = await post("/api/app/mobile", { mobile: "90000 11111" }, s.token, NET());
  expect(m.user.mobile).toBe("+919000011111"); expect(raw(m.user.id)).toStartWith("enc1:");
  expect([db.filename, db.filename + "-wal"].map((f) => readFileSync(f, "latin1")).join("").includes("9000011111")).toBe(false);
  expect((await post("/api/app/mobile", { mobile: "9000022222" }, s.token)).status).toBe(409); // only IT changes it
  expect((await post("/api/app/call", { customer: "9000099999" }, s.token, NET())).dial).toBe("+914400000501");
  const again = await post("/api/app-login", { staff_id: m.user.id }, admin); // new phone
  expect((await post("/api/app/ping", {}, s.token)).status).toBe(401);
  expect((await login(c.username, c.password)).status).toBe(401);
  expect((await login(again.username, again.password)).user.mobile).toBe("+919000011111");
});
test("numbers that are refused", async () => {
  const a = await post("/api/app-login", { extension: "501" }, admin), b = await post("/api/app-login", { extension: "502" }, admin);
  const A = (await login(a.username, a.password)).token, B = (await login(b.username, b.password)).token;
  await post("/api/app/mobile", { mobile: "9000011111" }, A);
  expect((await post("/api/app/mobile", { mobile: "9000011111" }, B)).status).toBe(409);
  expect((await post("/api/app/mobile", { mobile: "04400000501" }, B)).status).toBe(400);
  expect((await post("/api/app/mobile", { mobile: "12345" }, B)).status).toBe(400);
  expect((await post("/api/app-login", { extension: "503" }, admin)).status).toBe(400);
  expect((await post("/api/app-login", { staff_id: 1 }, admin)).status).toBe(400);
  expect((await post("/api/app-login", { extension: "501" }, A)).status).toBe(403);
});
test("short passwords work in the office but not from the internet", async () => {
  expect((await login("old", "short1", {}, "dashboard")).status).toBe(200);
  expect((await login("old", "short1", NET(), "dashboard")).status).toBe(403);
  expect((await login("boss", "a-long-password-1", NET(), "dashboard")).status).toBe(200);
});
test("guessing is stopped, also when every try comes from another address", async () => {
  for (let i = 0; i < 10; i++) expect((await login("boss", "nope")).status).toBe(401);
  expect((await login("boss", "a-long-password-1")).status).toBe(429);
  expect((await login("boss", "a-long-password-1", {}, "dashboard")).status).toBe(200); // the office is not locked out
  for (let i = 0; i < 15; i++) await login("x" + i, "nope", NET("7.7.7.7"));
  expect((await login("old", "short1", NET("7.7.7.7"))).status).toBe(429);
});
test("a phone on the office network can't pretend to be another address", () => {
  setIpResolver(() => "192.168.3.77");
  expect(origin(new Request("http://192.168.3.51:8080/", { headers: { "x-forwarded-for": "1.2.3.4" } }))).toEqual({ ip: "192.168.3.77", remote: false });
  setIpResolver(() => "127.0.0.1");
  expect(origin(new Request("http://x/", { headers: { host: "a.ts.net", "x-forwarded-for": "9.9.9.9, 1.2.3.4" } }))).toEqual({ ip: "1.2.3.4", remote: true });
  expect(origin(new Request("http://localhost:8080/", { headers: { host: "localhost:8080" } })).remote).toBe(false);
});
test("web-typed numbers are encrypted and can be unlocked", async () => {
  const id = (await post("/api/staff", { name: "asha", username: "asha", mobile: "9000044444" }, admin)).id;
  expect(raw(id)).toStartWith("enc1:"); expect(open(seal("+919000044444"))).toBe("+919000044444");
  unlockNumbers(); expect(raw(id)).toBe("+919000044444");
});
test("after a long stop every recording is fetched, in order", async () => {
  const H = 3600_000, now = Date.now(), all = Array.from({ length: 6000 }, (_, i) => ({ id: "g" + i, call_id: "c" + i, call_direction: "INBOUND", caller_id: "919000000001", dnis: "914400000501", start: new Date(now - 92 * H + i * 55_000).toISOString(), duration: 60000 }));
  db.query("INSERT INTO recordings(id,vonage_call_id,direction,caller,dialled,started_at) VALUES ('first','f','inbound','1','2',?)").run(new Date(now - 93 * H).toISOString());
  (vonage as any).recordings = async (a: Date, b: Date) => all.filter((r) => r.start >= a.toISOString() && r.start <= b.toISOString()).reverse().slice(0, 2000); // newest first, capped
  await syncRecordings();
  expect((db.query("SELECT COUNT(*) n FROM recordings").get() as any).n).toBe(6001);
  expect((db.query("SELECT COUNT(*) n FROM calls WHERE line='501'").get() as any).n).toBe(6000);
});

test("the app shows only the person's own recordings, never numbers that merely end like the extension", async () => {
  const c = await post("/api/app-login", { extension: "501" }, admin), s = await login(c.username, c.password), id = s.user.id;
  const rec = db.query("INSERT INTO recordings(id,vonage_call_id,direction,caller,dialled,extension,started_at) VALUES (?,?,?,?,?,?,'2026-12-30T05:00:00.000Z')");
  const call = db.query("INSERT INTO calls(vonage_call_id,direction,staff_id,line,started_at,source) VALUES (?,?,?,?,'2026-12-30T05:00:00.000Z','recording')");
  const add = (k: string, dir: string, from: string, to: string, ext: string | null, line: string | null, staff: number | null) => { rec.run(k, "c-" + k, dir, from, to, ext); call.run("c-" + k, dir, staff, line); };
  add("mine-out", "outbound", "501", "919000000009", "501", "501", null);
  add("mine-in", "inbound", "919000000009", "914400000501", null, "501", null);
  add("mine-other-line", "inbound", "919000011111", "914400000502", null, "502", id);
  add("other-out", "outbound", "502", "919999999501", "502", "502", null); // customer number ends in 501
  add("other-in", "inbound", "919999999501", "914400000502", null, "502", null);
  const get = (p: string) => handle(new Request("http://localhost" + p, { headers: { authorization: `Bearer ${s.token}` } }));
  const list = ((await (await get("/api/app/recordings")).json()) as any).recordings.map((r: any) => r.id).sort();
  expect(list).toEqual(["mine-in", "mine-other-line", "mine-out"]);
  expect((await get("/api/app/recordings/other-out/audio")).status).toBe(404);
});
