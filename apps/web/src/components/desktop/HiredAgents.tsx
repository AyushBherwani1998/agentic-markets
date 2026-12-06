"use client";

import { useState } from "react";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { AgentAvatar } from "@/components/retro/AgentAvatar";
import { useBuyerMandates } from "@/hooks/useBuyerMandates";
import { useBuyerOrders } from "@/hooks/useBuyerOrders";
import { formatAmount } from "@/lib/bazaar";
import { BUDDY_GROUPS, buddyGroup, focusOrder, timeLeft, type BuddyGroup } from "@/lib/jobhook/buddy";
import { focusMandate, mandatesBySeller, type MandateView } from "@/lib/jobhook/mandates";
import { groupBySeller, type OrderView } from "@/lib/jobhook/orders";
import type { BuyerSmartAccount } from "@/lib/smart-account";
import { useDesktopWindows } from "./windows";

/** One line under the agent's name: what it's doing for you right now. */
function buddyLine(o: OrderView): string {
  const vault = o.outcome === 1;
  const swap = vault ? `${formatAmount(o.amountIn, o.tokenIn)} → vault` : `${formatAmount(o.amountIn, o.tokenIn)} → ${o.tokenOut.symbol}`;
  const got = `${vault ? "vault worth " : ""}${formatAmount(o.amountOut, o.tokenOut)}`;
  switch (o.status) {
    case "Open":
      return `${vault ? "Finding a vault" : "Watching"} · ${swap} · ${timeLeft(o.deadline)}`;
    case "Filled": {
      const left = timeLeft(o.challengeEnds);
      return `Done: ${got} · ${left === "passed" ? "fee ready to settle" : `fee settles in ${left.replace(" left", "")}`}`;
    }
    case "Disputed":
      return `Disputed · ${swap}`;
    case "Settled":
      return `Settled · got ${got}`;
    case "Refunded":
      return `Refunded · ${swap}`;
    case "Cancelled":
      return `Cancelled · ${swap}`;
    case "Expired":
      return `Expired unfilled · ${swap}`;
    default:
      return swap;
  }
}

/** The buddy line for a mandate: managing the position over time. */
function mandateLine(m: MandateView): string {
  const runs = `${m.runs} run${m.runs === 1 ? "" : "s"}`;
  if (m.status === "Active") return `Managing ≤ ${formatAmount(m.cap, m.asset)} per run · ${runs} · ${timeLeft(m.ends)}`;
  return `Mandate ${m.status === "Cancelled" ? "cancelled" : "ended"} · ${runs}`;
}

const DOT = { working: "#5bb867", hold: "#f2c14e" } as const;

/** A live order or mandate shown under its agent in the tree. */
type TreeItem =
  | { kind: "order"; key: string; order: OrderView; dot: string; rank: number }
  | { kind: "mandate"; key: string; mandate: MandateView; dot: string; rank: number };

/** Orders and mandates still in progress (working or fee on hold), open ones first. */
function liveItems(orders: OrderView[], mandates: MandateView[]): TreeItem[] {
  const items: TreeItem[] = [];
  for (const o of orders) {
    if (o.status === "Open") items.push({ kind: "order", key: o.orderId, order: o, dot: DOT.working, rank: 0 });
    else if (o.status === "Filled" || o.status === "Disputed")
      items.push({ kind: "order", key: o.orderId, order: o, dot: DOT.hold, rank: 2 });
  }
  for (const m of mandates) {
    if (m.status === "Active") items.push({ kind: "mandate", key: m.mandateId, mandate: m, dot: DOT.working, rank: 1 });
  }
  return items.sort((a, b) => a.rank - b.rank);
}

/** Two lines for one tree row: what it is, then time left or the fee state. */
function itemLines(item: TreeItem): [string, string] {
  if (item.kind === "mandate") {
    const m = item.mandate;
    return [`≤ ${formatAmount(m.cap, m.asset)} a run`, `${m.runs} run${m.runs === 1 ? "" : "s"} · ${timeLeft(m.ends)}`];
  }
  const o = item.order;
  const vault = o.outcome === 1;
  const swap = vault ? `${formatAmount(o.amountIn, o.tokenIn)} → vault` : `${formatAmount(o.amountIn, o.tokenIn)} → ${o.tokenOut.symbol}`;
  if (o.status === "Open") return [`${vault ? "Finding a vault" : "Watching"} · ${swap}`, timeLeft(o.deadline)];
  if (o.status === "Disputed") return [`Disputed · ${swap}`, "waiting on the outcome"];
  const left = timeLeft(o.challengeEnds);
  return [
    `Done · got ${vault ? "vault worth " : ""}${formatAmount(o.amountOut, o.tokenOut)}`,
    left === "passed" ? "fee ready to settle" : `fee settles in ${left.replace(" left", "")}`,
  ];
}

/** "3 orders · 2 working", "1 mandate · 1 order". */
function treeSummary(items: TreeItem[]): string {
  const orders = items.filter((i) => i.kind === "order").length;
  const mandates = items.length - orders;
  const working = items.filter((i) => i.dot === DOT.working).length;
  const parts = [
    mandates ? `${mandates} mandate${mandates === 1 ? "" : "s"}` : "",
    orders ? `${orders} order${orders === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  if (!mandates && working && working < items.length) parts.push(`${working} working`);
  return parts.join(" · ");
}

/**
 * The agents this buyer hired, as an IM buddy list: grouped into Working for you,
 * Fee on hold and Finished, each with a status dot. Clicking one opens its window.
 * An agent with more than one live order or mandate gets a [+]/[−] box that shows
 * them as a tree (like Device Manager); clicking one opens it in the agent's window.
 */
export function HiredAgents({ smartAccount }: { smartAccount?: BuyerSmartAccount }) {
  const buyer = smartAccount?.address;
  const orders = useBuyerOrders(buyer);
  const mandates = useBuyerMandates(buyer);
  const { openAgent } = useDesktopWindows();
  const [collapsed, setCollapsed] = useState<Record<BuddyGroup, boolean>>({ working: false, hold: false, done: true });
  // Agents whose order tree is folded; every tree starts open.
  const [folded, setFolded] = useState<Record<string, boolean>>({});

  if (!buyer || orders.isPending) {
    return (
      <div className="rt-inset flex min-h-[120px] items-center justify-center p-4 text-sm text-ink-soft">
        Loading your agents…
      </div>
    );
  }
  if (orders.isError) {
    return (
      <div role="alert" className="rt-inset p-3 text-sm text-ink">
        Couldn&apos;t read your orders from JobMarket: {(orders.error as Error).message} It retries every 30 seconds.
      </div>
    );
  }
  const mandateList = mandates.data ?? [];
  if (!orders.data.length && !mandateList.length) {
    return (
      <div className="rt-inset flex min-h-[220px] flex-col items-center justify-center gap-3 p-4 text-center">
        <PixelIcon name="robot" size={48} className="text-[#a7a49a]" />
        <p className="m-0 text-base leading-6 text-ink">No agents yet.</p>
        <p className="m-0 text-sm leading-5 text-ink-soft">
          Agents you hire show up here with what they&apos;re doing right now.
        </p>
      </div>
    );
  }

  const byOrders = new Map(groupBySeller(orders.data).map((g) => [g.seller.toLowerCase(), g]));
  const byMandates = mandatesBySeller(mandateList);
  const names = new Map<string, string>();
  for (const o of orders.data) names.set(o.seller.toLowerCase(), o.seller);
  for (const m of mandateList) names.set(m.seller.toLowerCase(), m.seller);
  const buddies = [...names.entries()].map(([key, seller]) => {
    const list = byOrders.get(key)?.orders ?? [];
    const ms = byMandates.get(key) ?? [];
    const top = focusOrder(list);
    const mandate = focusMandate(ms);
    // An active mandate leads unless an order is open; with no orders, the mandate always does.
    const showMandate = Boolean(mandate && (!top || (mandate.status === "Active" && top.status !== "Open")));
    const items = liveItems(list, ms);
    return { seller, list, ms, items, group: buddyGroup(list, ms), top, mandate, showMandate, agentId: (top?.agentId ?? mandate?.agentId)! };
  });

  return (
    <div className="rt-inset flex flex-col pb-1">
      {BUDDY_GROUPS.map((g) => {
        const members = buddies.filter((b) => b.group === g.id);
        if (!members.length) return null;
        const open = !collapsed[g.id];
        return (
          <div key={g.id} className="flex flex-col">
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setCollapsed((c) => ({ ...c, [g.id]: !c[g.id] }))}
              className="flex min-h-11 items-center gap-1.5 px-2.5 text-left text-sm font-bold text-[#0b3fb5] hover:bg-[#f4f2e8]"
            >
              <span aria-hidden className="w-3">{open ? "▾" : "▸"}</span>
              {g.label} ({members.length})
            </button>
            {open ? (
              <ul className="m-0 flex list-none flex-col p-0">
                {members.map((b) => {
                  const tree = b.items.length > 1;
                  const treeOpen = tree && !folded[b.seller];
                  return (
                    <li key={b.seller}>
                      <div className="flex items-stretch">
                        {tree ? (
                          <button
                            type="button"
                            aria-expanded={treeOpen}
                            aria-label={`${treeOpen ? "Hide" : "Show"} ${b.seller}'s orders`}
                            onClick={() => setFolded((f) => ({ ...f, [b.seller]: !f[b.seller] }))}
                            className="group grid w-[30px] shrink-0 place-items-center"
                          >
                            <span className="grid h-[13px] w-[13px] place-items-center border border-[#7f9db9] bg-white text-[#1d1d1d] group-hover:border-[#0b3fb5]">
                              <PixelIcon name={treeOpen ? "minus" : "plus"} size={9} />
                            </span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() =>
                            b.showMandate
                              ? openAgent(b.seller, b.agentId, { tab: "mandates", mandateId: b.mandate!.mandateId })
                              : openAgent(b.seller, b.agentId, { tab: "orders", orderId: b.top!.orderId })
                          }
                          title={b.showMandate ? `Open ${b.seller}'s mandates` : `Open ${b.seller}'s orders`}
                          className={`rt-press flex min-h-[52px] min-w-0 flex-1 items-center gap-2.5 py-1.5 pr-2.5 text-left text-ink hover:bg-[#dbe6fb] ${tree ? "pl-0.5" : "pl-2.5"}`}
                        >
                          <span className="relative shrink-0">
                            <AgentAvatar name={b.seller} size={32} />
                            <span
                              aria-hidden
                              className="absolute -right-1 -bottom-1 h-3 w-3 border-2 border-[#1d1d1d]"
                              style={{ background: g.dot }}
                            />
                          </span>
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate text-[15px] font-semibold">{b.seller}</span>
                            <span className="text-sm leading-[17px] text-ink-soft">
                              {tree ? (
                                treeSummary(b.items)
                              ) : (
                                <>
                                  {b.showMandate ? mandateLine(b.mandate!) : buddyLine(b.top!)}
                                  {b.list.length > 1 ? ` · ${b.list.length} orders` : ""}
                                  {b.ms.length > 1 || (b.ms.length === 1 && !b.showMandate)
                                    ? ` · ${b.ms.length} mandate${b.ms.length === 1 ? "" : "s"}`
                                    : ""}
                                </>
                              )}
                            </span>
                          </span>
                        </button>
                      </div>
                      {treeOpen ? (
                        <ul className="m-0 mb-1 ml-6 list-none border-l border-dotted border-[#6a6a6a] p-0">
                          {b.items.map((item) => {
                            const [main, sub] = itemLines(item);
                            return (
                              <li key={item.key} className="relative">
                                <span aria-hidden className="absolute top-1/2 left-0 w-3 border-t border-dotted border-[#6a6a6a]" />
                                <button
                                  type="button"
                                  onClick={() =>
                                    item.kind === "mandate"
                                      ? openAgent(b.seller, b.agentId, { tab: "mandates", mandateId: item.mandate.mandateId })
                                      : openAgent(b.seller, b.agentId, { tab: "orders", orderId: item.order.orderId })
                                  }
                                  className="rt-press flex min-h-11 w-full items-center gap-2 py-1 pr-2 pl-[18px] text-left text-sm leading-[17px] text-ink hover:bg-[#dbe6fb]"
                                >
                                  <span aria-hidden className="h-3 w-3 shrink-0 border-2 border-[#1d1d1d]" style={{ background: item.dot }} />
                                  <span className="flex min-w-0 flex-col">
                                    <span className="break-words">
                                      {item.kind === "mandate" ? (
                                        <span className="mr-1 border border-current px-1 text-[11px] font-bold">MANDATE</span>
                                      ) : null}
                                      {main}
                                    </span>
                                    <span className="text-[13px] text-ink-soft">{sub}</span>
                                  </span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        );
      })}
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 border-t-2 border-[#e3e0d2] px-2.5 pt-2 text-xs text-ink-soft">
        {BUDDY_GROUPS.map((g) => (
          <span key={g.id} className="flex items-center gap-1">
            <span aria-hidden className="inline-block h-2.5 w-2.5 border border-[#1d1d1d]" style={{ background: g.dot }} />
            {g.legend}
          </span>
        ))}
      </div>
    </div>
  );
}
