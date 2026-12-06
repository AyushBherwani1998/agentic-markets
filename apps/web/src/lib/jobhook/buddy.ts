// Agent List as an IM buddy list: each hired agent sits in one group, decided by
// its orders and mandates with this buyer.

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

/** The order the buddy line and the Chat tab show: open first, then on hold, then the newest. */
export function focusOrder(orders: OrderView[]): OrderView | undefined {
  return (
    orders.find((o) => o.status === "Open") ??
    orders.find((o) => o.status === "Filled" || o.status === "Disputed") ??
    orders[0]
  );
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
