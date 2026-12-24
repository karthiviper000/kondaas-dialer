/**
 * Who gets the call. Pure functions, no I/O, so they can be tested.
 *
 * Strategies:
 *   in_turn              round robin over eligible staff, continuing where the last call left off
 *   least_busy           fewest calls handled today, ties broken by name order
 *   sticky_then_in_turn  the staff member who last spoke to this customer, else in_turn
 *   owner_first          the number's own staff member (e.g. Yazhini for her 393 number), else in_turn
 */
import type { Rule, Staff } from "./db";

export type PickInput = {
  rule: Pick<Rule, "strategy" | "team" | "owner_staff_id" | "rr_pointer">;
  staff: Staff[];
  busyIds: Set<number>;
  triedIds: number[];
  lastStaffIdForCustomer: number | null;
  callsToday: Map<number, number>;
  now?: Date;
};

export type PickResult = { staff: Staff | null; nextPointer: number; reason: string };

export function isEligible(s: Staff, input: Pick<PickInput, "rule" | "busyIds" | "triedIds" | "now">): string | null {
  const now = input.now ?? new Date();
  if (!s.active) return "inactive";
  if (!s.mobile) return "no mobile number";
  if (input.rule.team && s.team !== input.rule.team) return "other team";
  if (input.triedIds.includes(s.id)) return "already tried for this call";
  if (s.status === "on_leave" && (!s.leave_until || new Date(s.leave_until) > now)) return "on leave";
  if (s.status === "busy" || s.status === "offline") return s.status;
  if (input.busyIds.has(s.id)) return "on another call";
  return null;
}

export function pickStaff(input: PickInput): PickResult {
  // "ordered": ring the people in the list order given (the rule's list in the dashboard).
  if (input.rule.strategy === "ordered") {
    const first = input.staff.find((s) => isEligible(s, input) === null);
    return first
      ? { staff: first, nextPointer: input.rule.rr_pointer, reason: `next in the list (${input.staff.indexOf(first) + 1} of ${input.staff.length})` }
      : { staff: null, nextPointer: input.rule.rr_pointer, reason: "nobody on the list is free" };
  }
  const ordered = [...input.staff].sort((a, b) => a.id - b.id);
  const eligible = ordered.filter((s) => isEligible(s, input) === null);
  const pointer = input.rule.rr_pointer;
  if (!eligible.length) return { staff: null, nextPointer: pointer, reason: "nobody eligible" };

  const byId = (id: number | null) => (id == null ? undefined : eligible.find((s) => s.id === id));

  if (input.rule.strategy === "owner_first") {
    const owner = byId(input.rule.owner_staff_id);
    if (owner) return { staff: owner, nextPointer: pointer, reason: "number owner" };
  }
  if (input.rule.strategy === "sticky_then_in_turn") {
    const last = byId(input.lastStaffIdForCustomer);
    if (last) return { staff: last, nextPointer: pointer, reason: "last spoke to this customer" };
  }
  if (input.rule.strategy === "least_busy") {
    const sorted = [...eligible].sort((a, b) => (input.callsToday.get(a.id) ?? 0) - (input.callsToday.get(b.id) ?? 0) || a.id - b.id);
    return { staff: sorted[0]!, nextPointer: pointer, reason: `least busy today (${input.callsToday.get(sorted[0]!.id) ?? 0} calls)` };
  }
  // in_turn (also the fallback for owner_first / sticky): first eligible staff with id > pointer, wrapping around.
  const next = eligible.find((s) => s.id > pointer) ?? eligible[0]!;
  return { staff: next, nextPointer: next.id, reason: "next in turn" };
}

/** Office hours as {"mon":["09:30","18:30"], ...} in the given time zone. Empty or invalid = always open. */
export function withinOfficeHours(json: string | null, now: Date, timeZone: string): boolean {
  if (!json) return true;
  let hours: Record<string, [string, string] | null>;
  try {
    hours = JSON.parse(json);
  } catch {
    return true;
  }
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(now)
    .reduce<Record<string, string>>((acc, p) => ((acc[p.type] = p.value), acc), {});
  const day = parts.weekday!.slice(0, 3).toLowerCase();
  const span = hours[day];
  if (!span) return false;
  const hm = `${parts.hour}:${parts.minute}`;
  return hm >= span[0] && hm < span[1];
}
