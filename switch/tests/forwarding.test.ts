import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
process.env.SWITCH_DATA_DIR = mkdtempSync(`${tmpdir()}/sw-`);
const { config } = await import("../src/config");
(config as any).dataDir = process.env.SWITCH_DATA_DIR;
(config.switching as any).enabled = true;
const { db } = await import("../src/db");
const { vonage } = await import("../src/vonage");
const { ensureRuleForStaff } = await import("../src/routing");
const fw = await import("../src/forwarding");
const { pollOnce } = await import("../src/engine");

let live: any[] = [], moves: string[] = [], n = 0;
(vonage as any).liveCalls = async () => live;
(vonage as any).legs = async () => [];
(vonage as any).redirect = async (_id: string, to: any) => (moves.push(to.type === "pstn" ? to.destination.slice(-1) : `x${to.destination}`), "direct");
const admin = { id: 99, role: "admin", username: "admin" } as any;
const call = (ext = "464") => { live = [{ call_id: `T${++n}`, direction: "inbound", status: "ringing", from_number: "916379653963", to_number: ext }]; };
const get = (id: number) => db.query("SELECT * FROM staff WHERE id = ?").get(id) as any;
const fast = () => { db.exec("UPDATE rules SET ring_seconds = 1, desk_seconds = 1"); db.exec("UPDATE no_answer SET seconds = 1"); };
const wait = async () => { await Bun.sleep(1100); await pollOnce(); };
const card = (ext: string, on: number, mode = "always") => db.query("UPDATE rules SET enabled = ?, when_mode = ? WHERE match_number = ?").run(on, mode, ext);

// 1 yazhini 464, 2 nivetha 457, 3 lead sasi 408 (service), 4 mahesh 404 (service). Mobile ends in the id.
beforeEach(async () => {
  live = []; await pollOnce(); moves = [];
  for (const t of ["forwards", "no_answer", "rule_staff", "calls", "rules", "rollout", "customers", "staff"]) db.exec(`DELETE FROM ${t}`);
  [["yazhini", "464", "tn", "staff"], ["nivetha", "457", "tn", "staff"], ["sasi", "408", "service", "lead"], ["mahesh", "404", "Service ", "staff"]].forEach(([name, ext, team, role], i) => {
    db.query("INSERT INTO staff(id,name,username,password_hash,role,team,extension,mobile,status) VALUES (?,?,?,?,?,?,?,?,'available')").run(i + 1, name!, name!, "x", role!, team!, ext!, `+91900000000${i + 1}`);
    ensureRuleForStaff(i + 1);
  });
});

test("leave cover works with the card Off, and marks the person on leave", async () => {
  fw.startForward(admin, { staff_id: 1, target: "s:2" });
  expect(get(1).status).toBe("on_leave");
  call(); await pollOnce();
  expect(moves).toEqual(["2"]);
});
test("without any rule, a card that is Off is left alone", async () => {
  call(); await pollOnce(); await wait();
  expect(moves).toEqual([]);
});
test("cover of cover is followed; a circle never loops", async () => {
  fw.startForward(admin, { staff_id: 1, target: "s:2" });
  fw.startForward(admin, { staff_id: 2, target: "s:3" });
  expect(fw.coverFor(1)!.name).toBe("sasi");
  fw.startForward(admin, { staff_id: 3, target: "s:1" });
  call(); await pollOnce(); fast(); await wait();
  expect(moves.at(-1)).toBe("x464"); // everyone away: back to the extension
});
test("forward to a Vonage extension, then back to the own extension if nobody answers", async () => {
  fw.startForward(admin, { staff_id: 1, target: "x:457" });
  fast(); call(); await pollOnce(); await wait();
  expect(moves).toEqual(["x457", "x464"]);
});
test("leave ends on its date and when the person is available again", () => {
  fw.startForward(admin, { staff_id: 1, target: "s:2", ends_at: new Date(Date.now() + 60_000).toISOString() });
  fw.forwardingTick(new Date(Date.now() + 61_000).toISOString());
  expect(fw.coverFor(1)).toBeNull(); expect(get(1).status).toBe("available");
  fw.startForward(admin, { staff_id: 1, target: "s:2" });
  db.exec("UPDATE staff SET status = 'available' WHERE id = 1"); fw.forwardingTick();
  expect(fw.coverFor(1)).toBeNull();
});
test("planned leave starts only on its date", () => {
  fw.startForward(admin, { staff_id: 1, target: "s:2", starts_at: new Date(Date.now() + 3600_000).toISOString() });
  expect(fw.coverFor(1)).toBeNull(); expect(get(1).status).toBe("available");
  fw.forwardingTick(new Date(Date.now() + 3601_000).toISOString());
  expect(fw.coverFor(1)!.name).toBe("nivetha");
});
test("no answer: X's mobile, then Y, then Y's own rule, then the extension", async () => {
  card("464", 1);
  fw.setNoAnswer(admin, { staff_id: 1, target: "s:2" }); fw.setNoAnswer(admin, { staff_id: 2, target: "s:4" }); fast();
  call(); await pollOnce(); await wait(); await wait(); await wait();
  expect(moves).toEqual(["1", "2", "4", "x464"]);
});
test("no answer with the card Off: the desk rings first, then Y", async () => {
  fw.setNoAnswer(admin, { staff_id: 1, target: "s:2" }); fast();
  call(); await pollOnce(); expect(moves).toEqual([]);
  await wait(); expect(moves).toEqual(["2"]);
});
test("answered at the desk: nothing moves", async () => {
  fw.setNoAnswer(admin, { staff_id: 1, target: "s:2" }); fast();
  call(); await pollOnce(); live[0].status = "on-call"; await wait();
  expect(moves).toEqual([]);
});
test("X busy: goes to Y at once", async () => {
  card("464", 1); fw.setNoAnswer(admin, { staff_id: 1, target: "s:2" });
  db.exec("UPDATE staff SET status = 'busy' WHERE id = 1");
  call(); await pollOnce(); expect(moves).toEqual(["2"]);
});
test("two people pointing at each other stop after both are tried", async () => {
  card("464", 1); fw.setNoAnswer(admin, { staff_id: 1, target: "s:2" }); fw.setNoAnswer(admin, { staff_id: 2, target: "s:1" }); fast();
  call(); await pollOnce(); await wait(); await wait(); await wait();
  expect(moves).toEqual(["1", "2", "x464"]);
});
test("answered by Y: stops moving", async () => {
  card("464", 1); fw.setNoAnswer(admin, { staff_id: 1, target: "s:2" }); fast();
  call(); await pollOnce(); await wait(); live[0].status = "on-call"; await Bun.sleep(1600); await pollOnce(); await wait();
  expect(moves).toEqual(["1", "2"]);
});
test("card list still rings in order without rules", async () => {
  card("464", 1); const id = (db.query("SELECT id FROM rules WHERE match_number='464'").get() as any).id;
  const { setMembers } = await import("../src/routing"); setMembers(id, [1, 4]); fast();
  call(); await pollOnce(); await wait(); await wait();
  expect(moves).toEqual(["1", "4", "x464"]);
});
test("team leads: own team only; nobody can cover themselves", () => {
  const lead = get(3);
  fw.startForward(lead, { staff_id: 4, target: "s:1" });
  expect(() => fw.startForward(lead, { staff_id: 1, target: "s:2" })).toThrow("own team");
  expect(() => fw.setNoAnswer(admin, { staff_id: 1, target: "s:1" })).toThrow("someone else");
  expect(fw.forwardingView(lead).people.map((p) => p.name)).toEqual(["mahesh", "sasi"]);
});
