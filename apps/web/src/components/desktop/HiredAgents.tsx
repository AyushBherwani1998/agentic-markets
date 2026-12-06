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

/**
 * The agents this buyer hired, as an IM buddy list: grouped into Working for you,
 * Fee on hold and Finished, each with a status dot. Clicking one opens its window.
 */
export function HiredAgents({ smartAccount }: { smartAccount?: BuyerSmartAccount }) {
  const buyer = smartAccount?.address;
  const orders = useBuyerOrders(buyer);
  const mandates = useBuyerMandates(buyer);
  const { openAgent } = useDesktopWindows();
  const [collapsed, setCollapsed] = useState<Record<BuddyGroup, boolean>>({ working: false, hold: false, done: true });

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
    return { seller, list, ms, group: buddyGroup(list, ms), top, mandate, showMandate, agentId: (top?.agentId ?? mandate?.agentId)! };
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
                {members.map((b) => (
                  <li key={b.seller}>
                    <button
                      type="button"
                      onClick={() =>
                        b.showMandate
                          ? openAgent(b.seller, b.agentId, { tab: "mandates", mandateId: b.mandate!.mandateId })
                          : openAgent(b.seller, b.agentId, { tab: "orders", orderId: b.top!.orderId })
                      }
                      title={b.showMandate ? `Open ${b.seller}'s mandates` : `Open ${b.seller}'s orders`}
                      className="rt-press flex min-h-[52px] w-full items-center gap-2.5 px-2.5 py-1.5 text-left text-ink hover:bg-[#dbe6fb]"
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
                          {b.showMandate ? mandateLine(b.mandate!) : buddyLine(b.top!)}
                          {b.list.length > 1 ? ` · ${b.list.length} orders` : ""}
                          {b.ms.length > 1 || (b.ms.length === 1 && !b.showMandate) ? ` · ${b.ms.length} mandate${b.ms.length === 1 ? "" : "s"}` : ""}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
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
