// Agent List as an IM buddy list. Each order and mandate belongs to one group (working,
// fee on hold, finished); an agent shows once in every group it has something in, so
// finished work stays visible while the agent is also working on something else.

import type { MandateView } from "./mandates.ts";
import type { OrderView } from "./orders.ts";

export type BuddyGroup = "working" | "hold" | "done";

export const BUDDY_GROUPS: { id: BuddyGroup; label: string; dot: string; legend: string }[] = [
  { id: "working", label: "Working for you", dot: "#5bb867", legend: "working" },
  { id: "hold", label: "Fee on hold", dot: "#f2c14e", legend: "fee on hold" },
  { id: "done", label: "Finished", dot: "#6cadf0", legend: "done" },
];

/** Disputed orders count as "on hold": money is still waiting on an outcome. An active mandate is working. */
export function buddyGroup(orders: OrderView[], mandates: MandateView[] = []): BuddyGroup {
  if (orders.some((o) => o.status === "Open") || mandates.some((m) => m.status === "Active")) return "working";
  if (orders.some((o) => o.status === "Filled" || o.status === "Disputed")) return "hold";
  return "done";
}

/** The group one order belongs to. */
export function orderGroup(o: OrderView): BuddyGroup {
  if (o.status === "Open") return "working";
  if (o.status === "Filled" || o.status === "Disputed") return "hold";
  return "done";
}

/** The group one mandate belongs to. */
export function mandateGroup(m: MandateView): BuddyGroup {
  return m.status === "Active" ? "working" : "done";
}

/**
 * The order the buddy line and the Chat tab show: open first, then on hold, then the best
 * finished outcome (settled, refunded, then the newest expired or cancelled one).
 */
export function focusOrder(orders: OrderView[]): OrderView | undefined {
  return (
    orders.find((o) => o.status === "Open") ??
    orders.find((o) => o.status === "Filled" || o.status === "Disputed") ??
    orders.find((o) => o.status === "Settled") ??
    orders.find((o) => o.status === "Refunded") ??
    orders[0]
  );
}

/**
 * One Agent List row per (agent, group): the agent's orders and mandates in that group. An
 * agent with an open order and a settled one shows under Working for you and under Finished.
 */
export function buddyRows<O extends OrderView, M extends MandateView>(
  orders: O[],
  mandates: M[],
): { seller: string; group: BuddyGroup; orders: O[]; mandates: M[] }[] {
  const rows = new Map<string, { seller: string; group: BuddyGroup; orders: O[]; mandates: M[] }>();
  const row = (seller: string, group: BuddyGroup) => {
    const key = `${seller.toLowerCase()}|${group}`;
    let r = rows.get(key);
    if (!r) rows.set(key, (r = { seller, group, orders: [], mandates: [] }));
    return r;
  };
  for (const o of orders) row(o.seller, orderGroup(o)).orders.push(o);
  for (const m of mandates) row(m.seller, mandateGroup(m)).mandates.push(m);
  return [...rows.values()];
}

/** "2h 40m left", "5 min left", "passed". */
export function timeLeft(unix: number, now = Math.floor(Date.now() / 1000)): string {
  const s = unix - now;
  if (s <= 0) return "passed";
  if (s < 3600) return `${Math.ceil(s / 60)} min left`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h < 24) return m ? `${h}h ${m}m left` : `${h}h left`;
  return `${Math.round(s / 86400)} d left`;
}

/** Progress steps for one order, with the index of the current one (-1: stopped early). */
export const PROGRESS = ["Hired · permission signed", "Working on it", "Done · checked by your delegation", "Fee on hold", "Settled · fee bought the agent token"];

export function progressIndex(status: OrderView["status"]): number {
  switch (status) {
    case "Open":
      return 1;
    case "Filled":
    case "Disputed":
      return 3;
    case "Settled":
    case "Refunded":
      return 5;
    default:
      return -1;
  }
}
