import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
process.env.SWITCH_DATA_DIR ??= mkdtempSync(`${tmpdir()}/sw-`);
const { config } = await import("../src/config");
(config as any).dataDir = process.env.SWITCH_DATA_DIR;
const { db } = await import("../src/db");
const { seal } = await import("../src/secret");
const { handle, setIpResolver } = await import("../src/server");
const { createSession } = await import("../src/auth");
let T: Record<string, string> = {};
const go = async (who: string, method: string, path: string, body?: any) => {
  const r = await handle(new Request("http://localhost" + path, { method, headers: { authorization: `Bearer ${T[who]}` }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  return { status: r.status, ...((await r.json()) as any) };
};
beforeEach(() => {
  setIpResolver(() => "127.0.0.1");
  for (const t of ["messages", "chat_delivered", "chat_members", "reactions", "media", "media_got", "stories", "story_seen", "chat_reads", "chats", "app_presence", "forwards", "no_answer", "rule_staff", "calls", "recordings", "rules", "rollout", "customers", "staff"]) db.exec(`DELETE FROM ${t}`);
  db.exec("INSERT INTO chats(key,kind,name) VALUES ('news','news','Announcements')");
  const add = db.query("INSERT INTO staff(id,name,username,password_hash,role,team,extension,vonage_number,mobile,created_at) VALUES (?,?,?,'x',?,?,?,?,?,'2026-01-01 00:00:00')");
  add.run(1, "Boss", "boss", "admin", null, null, null, null);
  add.run(2, "Anu", "anu", "staff", "Sales", "501", "+914400000501", seal("+919000000001"));
  add.run(3, "Bala", "bala", "staff", "sales ", null, null, null);
  add.run(4, "Chitra", "chitra", "staff", "Service", null, null, seal("+919000000004"));
  add.run(5, "Lead", "lead", "lead", "Service", "505", "+914400000505", null);
  T = { boss: createSession(1, "dashboard"), anu: createSession(2, "app"), bala: createSession(3, "app"), chitra: createSession(4, "app"), lead: createSession(5, "app") };
});

test("private chat: the two people and the admin can read it, nobody else", async () => {
  const { id } = await go("anu", "POST", "/api/app/chat/open", { staff_id: 3 });
  expect((await go("bala", "POST", "/api/app/chat/open", { staff_id: 2 })).id).toBe(id);
  const a = await go("anu", "POST", `/api/app/chat/${id}`, { text: "Hello Bala", nonce: "n1" });
  expect((await go("anu", "POST", `/api/app/chat/${id}`, { text: "Hello Bala", nonce: "n1" })).id).toBe(a.id); // sent twice, kept once
  const list = await go("bala", "GET", "/api/app/chat");
  expect(list.chats.find((c: any) => c.id === id)).toMatchObject({ name: "Anu", unread: 1 });
  expect((await go("bala", "GET", `/api/app/chat/${id}`)).messages).toHaveLength(1);
  expect((await go("bala", "GET", "/api/app/chat/wait")).unread).toBe(0);
  expect((await go("anu", "GET", `/api/app/chat/${id}`)).messages[0].state).toBe("read");
  for (const who of ["chitra", "lead"]) {
    expect((await go(who, "GET", `/api/app/chat/${id}`)).status).toBe(404);
    expect((await go(who, "POST", `/api/app/chat/${id}`, { text: "x" })).status).toBe(404);
    expect((await go(who, "GET", "/api/chats")).status).toBe(403);
    expect(JSON.stringify(await go(who, "GET", "/api/app/chat"))).not.toContain("Hello");
  }
  const seen = await go("boss", "GET", `/api/chats/${id}`);
  expect(seen).toMatchObject({ name: "Anu and Bala", canWrite: false }); expect(seen.messages[0].text).toBe("Hello Bala");
  expect((await go("boss", "POST", `/api/app/chat/${id}`, { text: "x" })).status).toBe(404);
  expect((db.query("SELECT COUNT(*) n FROM log WHERE message LIKE 'Opened the private chat of Anu and Bala'").get() as any).n).toBeGreaterThan(0);
});
test("team chat and announcements reach the right people", async () => {
  const team = (await go("anu", "GET", "/api/app/chat")).chats.find((c: any) => c.kind === "team");
  await go("anu", "POST", `/api/app/chat/${team.id}`, { text: "team hi" });
  expect((await go("bala", "GET", "/api/app/chat/wait")).news[0]).toMatchObject({ title: "Sales: Anu", text: "team hi" });
  expect((await go("chitra", "GET", "/api/app/chat/wait")).news).toEqual([]);
  const news = (await go("boss", "GET", "/api/app/chat")).chats[0].id;
  expect((await go("anu", "POST", `/api/app/chat/${news}`, { text: "x" })).status).toBe(403);
  await go("boss", "POST", `/api/app/chat/${news}`, { text: "all hands" });
  await go("lead", "POST", `/api/app/chat/${news}`, { text: "service only", team: "Service" });
  const texts = async (w: string) => (await go(w, "GET", `/api/app/chat/${news}`)).messages.map((m: any) => m.text);
  expect(await texts("anu")).toEqual(["all hands"]); expect(await texts("chitra")).toEqual(["all hands", "service only"]);
  await go("boss", "PUT", "/api/teams", { name: "Sales TN", was: "Sales", exts: ["501"] });
  expect((await go("anu", "GET", "/api/app/chat")).chats.find((c: any) => c.kind === "team")).toMatchObject({ id: team.id, name: "Sales TN" });
});
test("a waiting phone hears about a message at once", async () => {
  const { id } = await go("anu", "POST", "/api/app/chat/open", { staff_id: 4 }), t0 = Date.now();
  const w = go("chitra", "GET", "/api/app/chat/wait?since=0&seconds=10");
  await Bun.sleep(100); await go("anu", "POST", `/api/app/chat/${id}`, { text: "quick" });
  expect((await w).news[0].text).toBe("quick"); expect(Date.now() - t0).toBeLessThan(1500);
});
test("own SIM numbers never leave the switch, also when calling a colleague", async () => {
  const p = await go("anu", "GET", "/api/app/people");
  expect(JSON.stringify(p)).not.toContain("9000000004");
  expect(p.people.map((x: any) => [x.name, x.call])).toEqual([["Bala", null], ["Boss", null], ["Chitra", "switch"], ["Lead", "switch"]]);
  const c = await go("anu", "POST", "/api/app/call", { staff_id: 4 });
  expect(c).toMatchObject({ dial: "+914400000501", name: "Chitra" }); expect(JSON.stringify(c)).not.toContain("9000000004");
  db.exec("INSERT INTO recordings(id,vonage_call_id,direction,caller,dialled,extension,started_at) VALUES ('r1','c1','outbound','501','919000000004','501','2026-12-30T05:00:00.000Z')");
  db.exec("INSERT INTO calls(vonage_call_id,direction,customer_number,staff_id,line,started_at,source) VALUES ('c1','outbound','+919000000004',2,'501','2026-12-30T05:00:00.000Z','tap')");
  const r = await go("anu", "GET", "/api/app/recordings"); expect(r.recordings[0].dialled).toBe("Chitra"); expect(JSON.stringify(r)).not.toContain("9000000004");
  db.exec("UPDATE staff SET own_history = 1 WHERE id = 2"); T.anuweb = createSession(2, "dashboard");
  const h = await go("anuweb", "GET", "/api/history"); expect(h.rows[0].customer_name).toBe("Chitra"); expect(JSON.stringify(h)).not.toContain("9000000004");
});
test("people without a number: added from a list, chat works, customers stay closed", async () => {
  db.exec("INSERT INTO rollout(extension,name,number) VALUES ('510','Divya R','+914400000510')"); db.exec("INSERT INTO customers(phone,name) VALUES ('+919111111111','Cust')");
  const r = await go("boss", "POST", "/api/people/add", { team: "Stores", text: "Ravi Kumar\t9000000021\nRavi Shankar\n\nanu\nDivya R\nMeena, 12345678901\nDup, 9000000021\nRavi kumar" });
  expect(r.added.map((x: any) => x.username)).toEqual(["ravi", "ravi2"]); expect(r.skipped).toHaveLength(5);
  expect((await go("anu", "POST", "/api/people/add", { text: "x y" })).status).toBe(403);
  const l = await handle(new Request("http://localhost/api/login", { method: "POST", headers: { host: "a.ts.net", "x-forwarded-for": "8.8.8.8" }, body: JSON.stringify({ ...r.added[0], kind: "app" }) })), j = (await l.json()) as any;
  expect(l.status).toBe(200); expect(j.customers).toEqual([]); expect(j.user.team).toBe("Stores"); T.ravi = j.token;
  expect((await go("ravi", "POST", "/api/app/customers", { phone: "9222222222", name: "z" })).status).toBe(403);
  expect((await go("ravi", "POST", "/api/app/call", { customer: "9222222222" })).status).toBe(403);
  expect((await go("ravi", "GET", "/api/app/people")).people.find((x: any) => x.name === "Anu")).toMatchObject({ call: "phone", number: "+914400000501" });
  const id = (db.query("SELECT id FROM staff WHERE username='ravi'").get() as any).id;
  expect((await go("boss", "POST", "/api/app-login", { staff_id: id })).password).toBeTruthy();
  T.ravi = createSession(id, "app");
  await go("boss", "PUT", `/api/staff/${id}`, { extension: "510", vonage_number: "+914400000510" }); // the number arrives
  expect((await go("ravi", "POST", "/api/app/ping", {})).number).toBe("+914400000510");
  expect((await go("ravi", "GET", "/api/app/bootstrap")).customers).toHaveLength(1);
});
const chat = await import("../src/chat");
const { existsSync, readdirSync } = await import("node:fs");
const files = () => readdirSync(`${(config as any).dataDir}/chat-media`).length;
const put = async (who: string, name: string, mime: string, data: Uint8Array | string) => {
  const r = await handle(new Request(`http://localhost/api/app/media?name=${encodeURIComponent(name)}&mime=${mime}&w=10&h=8`, { method: "POST", headers: { authorization: `Bearer ${T[who]}` }, body: data as any }));
  return { status: r.status, ...((await r.json()) as any) };
};
test("ticks: sent, delivered, read; replies, reactions and deleting", async () => {
  const { id } = await go("anu", "POST", "/api/app/chat/open", { staff_id: 3 });
  const m = (await go("anu", "POST", `/api/app/chat/${id}`, { text: "one" })).id;
  const state = async () => (await go("anu", "GET", `/api/app/chat/${id}`)).messages.at(-1);
  expect((await state()).state).toBe("sent");
  const w0 = await go("anu", "GET", "/api/app/chat/wait?since=0&rev=1");
  const w = go("anu", "GET", `/api/app/chat/wait?since=${w0.last}&rev=${w0.rev}&seconds=5`); // the sender hears that ticks changed
  await Bun.sleep(30); await go("bala", "GET", "/api/app/chat/wait"); expect((await w).rev).toBeGreaterThan(w0.rev);
  expect((await state()).state).toBe("delivered");
  await go("bala", "GET", `/api/app/chat/${id}`); expect((await state()).state).toBe("read");
  expect((await go("anu", "GET", `/api/app/message/${m}/info`)).people).toEqual([{ name: "Bala", state: "read" }]);
  await go("bala", "POST", `/api/app/chat/${id}`, { text: "two", reply: m });
  expect((await state()).reply).toMatchObject({ from: "Anu", text: "one" });
  expect((await go("bala", "POST", `/api/app/message/${m}/react`, { emoji: "👍🏽" })).ok).toBe(true);
  for (const bad of ["abc", "5", "<b>"]) expect((await go("bala", "POST", `/api/app/message/${m}/react`, { emoji: bad })).status).toBe(400);
  expect((await go("chitra", "POST", `/api/app/message/${m}/react`, { emoji: "👍" })).status).toBe(404);
  expect((await go("anu", "GET", `/api/app/chat/${id}`)).messages[0].reactions).toEqual([{ e: "👍🏽", n: 1, mine: false }]);
  expect((await go("bala", "DELETE", `/api/app/message/${m}`)).status).toBe(403);
  await go("anu", "DELETE", `/api/app/message/${m}`);
  expect((await go("bala", "GET", `/api/app/chat/${id}`)).messages[0]).toMatchObject({ deleted: true, text: "", reactions: [] });
});
test("groups: invitation, accept, earlier messages stay closed, leaving", async () => {
  const { id } = await go("anu", "POST", "/api/app/groups", { name: "Tea club", ids: [3, 4, 99] });
  await go("anu", "POST", `/api/app/chat/${id}`, { text: "before" });
  expect((await go("bala", "GET", `/api/app/chat/${id}`)).status).toBe(404); // invited is not in
  const w = await go("bala", "GET", "/api/app/chat/wait"); expect(w.news[0]).toMatchObject({ kind: "invite", text: "Tea club" }); expect(w.unread).toBe(1);
  expect((await go("bala", "GET", `/api/app/chat/wait?since=${w.last}&inv=${w.inv}`)).news).toEqual([]);
  await go("bala", "POST", `/api/app/groups/${id}/answer`, { yes: true }); await go("chitra", "POST", `/api/app/groups/${id}/answer`, { yes: false });
  await go("anu", "POST", `/api/app/chat/${id}`, { text: "after" });
  expect((await go("bala", "GET", `/api/app/chat/${id}`)).messages.map((m: any) => m.text)).toEqual(["Bala joined", "after"]);
  expect((await go("chitra", "GET", `/api/app/chat/${id}`)).status).toBe(404); expect((await go("lead", "POST", `/api/app/groups/${id}/invite`, { ids: [5] })).status).toBe(404);
  expect((await go("bala", "POST", `/api/app/groups/${id}/leave`, { staff_id: 2 })).status).toBe(403);
  await go("anu", "POST", `/api/app/groups/${id}/leave`, {}); expect((await go("bala", "GET", `/api/app/groups/${id}`)).owner).toBe(true);
  expect((await go("boss", "GET", `/api/chats/${id}`)).messages.map((m: any) => m.text)).toContain("before");
});
test("a photo is passed on and removed from the switch once the other phone has it", async () => {
  const n = files(), { id } = await go("anu", "POST", "/api/app/chat/open", { staff_id: 3 });
  const f = await put("anu", "p.jpg", "image/jpeg", new Uint8Array([1, 2, 3])); expect(files()).toBe(n + 1);
  await go("anu", "PUT", `/api/app/media/${f.id}/preview`, { thumb: "QUJD" });
  expect((await go("bala", "GET", `/api/app/media/${f.id}`)).status).toBe(404); // not sent yet
  expect((await go("bala", "POST", `/api/app/chat/${id}`, { media: f.id })).status).toBe(400); // someone else's upload
  await go("anu", "POST", `/api/app/chat/${id}`, { media: f.id });
  expect((await go("bala", "GET", `/api/app/chat/${id}`)).messages[0].media).toMatchObject({ kind: "image", thumb: "QUJD", here: true });
  expect((await go("chitra", "GET", `/api/app/media/${f.id}`)).status).toBe(404);
  const d = await handle(new Request(`http://localhost/api/app/media/${f.id}`, { headers: { authorization: `Bearer ${T.bala}` } }));
  expect(new Uint8Array(await d.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3])); expect(d.headers.get("content-security-policy")).toContain("sandbox");
  await go("bala", "POST", `/api/app/media/${f.id}/got`); expect(files()).toBe(n);
  expect((await go("anu", "GET", `/api/app/media/${f.id}`)).status).toBe(410);
  expect((await go("anu", "GET", `/api/app/chat/${id}`)).messages[0].media).toMatchObject({ here: false, thumb: "QUJD" });
  expect((await put("anu", "a.exe", "x/y", "hi")).status).toBe(400); expect((await put("anu", "x.html", "text/html", "<script>")).id).toBeTruthy();
  const h = db.query("SELECT kind, mime FROM media WHERE name = 'x.html'").get(); expect(h).toEqual({ kind: "file", mime: "application/octet-stream" });
  chat.tidyMedia(Date.now() + 2 * 3600_000); expect(files()).toBe(n);
});
test("stories last one day and show who saw them", async () => {
  const f = await put("anu", "s.jpg", "image/jpeg", "xx"); await go("anu", "POST", "/api/app/stories", { media: f.id, text: "On site" }); await go("bala", "POST", "/api/app/stories", { text: "A write-up", bg: 2 });
  const l = (await go("chitra", "GET", "/api/app/stories")).stories; expect(l.map((x: any) => x.name).sort()).toEqual(["Anu", "Bala"]); expect(l[0].items[0].viewers).toBeUndefined();
  const s = l.find((x: any) => x.name === "Anu").items[0]; await go("chitra", "POST", `/api/app/stories/${s.id}/seen`);
  expect((await go("anu", "GET", "/api/app/stories")).stories[0]).toMatchObject({ mine: true, items: [{ viewers: ["Chitra"] }] });
  expect((await go("chitra", "DELETE", `/api/app/stories/${s.id}`)).status).toBe(404);
  chat.tidyMedia(Date.now() + 25 * 3600_000); expect((await go("chitra", "GET", "/api/app/stories")).stories).toEqual([]);
  await go("anu", "POST", "/api/app/about", { text: "In a meeting 🤝" }); expect((await go("bala", "GET", "/api/app/people")).people[0].about).toBe("In a meeting 🤝");
});
