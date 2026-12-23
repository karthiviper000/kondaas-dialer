import { describe, expect, test } from "bun:test";
import type { Staff } from "../src/db";
import { pickStaff, withinOfficeHours } from "../src/strategy";

const s = (id: number, extra: Partial<Staff> = {}): Staff => ({
  id,
  name: `S${id}`,
  username: `s${id}`,
  password_hash: "",
  role: "staff",
  team: "sales",
  extension: String(400 + id),
  vonage_number: null,
  mobile: `+9190000000${String(id).padStart(2, "0")}`,
  status: "available",
  leave_until: null,
  active: 1,
  ...extra,
});

const base = {
  rule: { strategy: "in_turn" as const, team: null, owner_staff_id: null, rr_pointer: 0 },
  busyIds: new Set<number>(),
  triedIds: [] as number[],
  lastStaffIdForCustomer: null,
  callsToday: new Map<number, number>(),
};

describe("pickStaff", () => {
  test("in_turn goes round in id order and wraps", () => {
    const staff = [s(3), s(1), s(2)];
    let p = 0;
    const got: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = pickStaff({ ...base, staff, rule: { ...base.rule, rr_pointer: p } });
      got.push(r.staff!.id);
      p = r.nextPointer;
    }
    expect(got).toEqual([1, 2, 3, 1]);
  });

  test("skips busy, on leave, offline, no mobile, inactive, tried and other teams", () => {
    const staff = [
      s(1, { status: "on_leave", leave_until: "2999-01-01" }),
      s(2, { status: "offline" }),
      s(3, { mobile: null }),
      s(4, { active: 0 }),
      s(5),
      s(6, { team: "service" }),
      s(7),
      s(8),
    ];
    const r = pickStaff({ ...base, staff, busyIds: new Set([5]), triedIds: [7], rule: { ...base.rule, team: "sales" } });
    expect(r.staff!.id).toBe(8);
  });

  test("leave that has ended no longer blocks", () => {
    const r = pickStaff({ ...base, staff: [s(1, { status: "on_leave", leave_until: "2000-01-01" })] });
    expect(r.staff!.id).toBe(1);
  });

  test("nobody eligible returns null", () => {
    const r = pickStaff({ ...base, staff: [s(1)], busyIds: new Set([1]) });
    expect(r.staff).toBeNull();
  });

  test("least_busy picks the fewest calls today", () => {
    const r = pickStaff({ ...base, staff: [s(1), s(2), s(3)], rule: { ...base.rule, strategy: "least_busy" }, callsToday: new Map([[1, 5], [2, 1], [3, 3]]) });
    expect(r.staff!.id).toBe(2);
  });

  test("sticky returns the last staff for this customer if free, else in turn", () => {
    const rule = { ...base.rule, strategy: "sticky_then_in_turn" as const };
    expect(pickStaff({ ...base, staff: [s(1), s(2)], rule, lastStaffIdForCustomer: 2 }).staff!.id).toBe(2);
    expect(pickStaff({ ...base, staff: [s(1), s(2)], rule, lastStaffIdForCustomer: 2, busyIds: new Set([2]) }).staff!.id).toBe(1);
  });

  test("owner_first rings the number's owner first", () => {
    const rule = { ...base.rule, strategy: "owner_first" as const, owner_staff_id: 3 };
    expect(pickStaff({ ...base, staff: [s(1), s(3)], rule }).staff!.id).toBe(3);
    expect(pickStaff({ ...base, staff: [s(1), s(3)], rule, triedIds: [3] }).staff!.id).toBe(1);
  });
});

describe("withinOfficeHours", () => {
  const hours = JSON.stringify({ mon: ["09:30", "18:30"], tue: ["09:30", "18:30"], sun: null });
  test("inside and outside (IST)", () => {
    expect(withinOfficeHours(hours, new Date("2026-12-22T05:00:00Z"), "Asia/Kolkata")).toBe(true); // Tue 10:30 IST
    expect(withinOfficeHours(hours, new Date("2026-12-22T13:30:00Z"), "Asia/Kolkata")).toBe(false); // Tue 19:00 IST
    expect(withinOfficeHours(hours, new Date("2026-12-27T05:00:00Z"), "Asia/Kolkata")).toBe(false); // Sun
  });
  test("empty means always open", () => {
    expect(withinOfficeHours(null, new Date(), "Asia/Kolkata")).toBe(true);
  });
});
