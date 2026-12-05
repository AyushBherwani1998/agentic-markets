"use client";

import { useState } from "react";
import { ErrorBoundary } from "@/components/retro/ErrorBoundary";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { AgentAvatar } from "@/components/retro/Tile";
import { useBuyerOrders, useOrderActivity } from "@/hooks/useBuyerOrders";
import { formatAmount } from "@/lib/bazaar";
import { etherscanTx } from "@/lib/chain";
import { groupBySeller, type OrderView } from "@/lib/jobhook/orders";
import type { BuyerSmartAccount } from "@/lib/smart-account";
import { AgentActivityWindow } from "./AgentActivityWindow";
import { AgentProfileWindow } from "./AgentProfileWindow";
import { OrderWindow } from "./OrderWindow";

/** What each status means for the buyer, and its chip colour. */
const STATUS: Record<OrderView["status"], { label: string; tone: string }> = {
  None: { label: "Unknown", tone: "bg-[#eeeeee]" },
  Open: { label: "Watching", tone: "bg-[#fff1b8]" },
  Filled: { label: "Filled", tone: "bg-[#c6f7c9]" },
  Settled: { label: "Settled", tone: "bg-[#c6f7c9]" },
  Refunded: { label: "Refunded", tone: "bg-[#dbe6fb]" },
  Cancelled: { label: "Cancelled", tone: "bg-[#eeeeee]" },
  Disputed: { label: "Disputed", tone: "bg-[#ffd7cc]" },
  Expired: { label: "Expired", tone: "bg-[#eeeeee]" },
};

const timeLeft = (unix: number) => {
  const s = unix - Math.floor(Date.now() / 1000);
  if (s <= 0) return "passed";
  if (s < 3600) return `${Math.ceil(s / 60)} min left`;
  if (s < 86400) return `${Math.round(s / 3600)} h left`;
  return `${Math.round(s / 86400)} d left`;
};

/**
 * The agents this buyer hired, from JobMarket's OrderCreated events, with each order's
 * status and the agent's latest signed log line ("what they're doing right now").
 */
export function HiredAgents({ smartAccount, buyerLabel }: { smartAccount?: BuyerSmartAccount; buyerLabel?: string }) {
  const buyer = smartAccount?.address;
  const orders = useBuyerOrders(buyer);
  const [open, setOpen] = useState<OrderView | null>(null);
  const [activity, setActivity] = useState<string | null>(null);
  const [profile, setProfile] = useState<{ name: string; agentId: bigint } | null>(null);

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
        Couldn&apos;t read your orders from JobMarket. It retries every 30 seconds.
      </div>
    );
  }
  if (!orders.data.length) {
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

  // Keep the open window in step with refreshed data.
  const openOrder = open ? (orders.data.find((o) => o.orderId === open.orderId) ?? open) : null;
  return (
    <>
    {profile ? (
      <ErrorBoundary label="The agent profile" onReset={() => setProfile(null)}>
        <AgentProfileWindow
          name={profile.name}
          agentId={profile.agentId}
          onClose={() => setProfile(null)}
          onActivity={() => {
            setActivity(profile.name);
            setProfile(null);
          }}
        />
      </ErrorBoundary>
    ) : null}
    {activity ? (
      <ErrorBoundary label="The activity log" onReset={() => setActivity(null)}>
        <AgentActivityWindow seller={activity} onClose={() => setActivity(null)} />
      </ErrorBoundary>
    ) : null}
    {openOrder ? (
      <ErrorBoundary label="The order window" onReset={() => setOpen(null)}>
        <OrderWindow order={openOrder} buyerLabel={buyerLabel} smartAccount={smartAccount} onClose={() => setOpen(null)} />
      </ErrorBoundary>
    ) : null}
    <ul className="m-0 flex list-none flex-col gap-3 p-0">
      {groupBySeller(orders.data).map(({ seller, orders: list }) => (
        <li key={seller} className="rt-inset flex flex-col gap-2 p-2">
          <div className="flex items-center gap-2">
            <AgentAvatar name={seller} size={36} />
            <div className="flex min-w-0 flex-col">
              <button
                type="button"
                onClick={() => setProfile({ name: seller, agentId: list[0].agentId })}
                className="cursor-pointer truncate text-left font-bold text-ink underline"
                title={`${seller}'s profile`}
              >
                {seller}
              </button>
              <span className="text-xs text-ink-soft">
                {list.length} order{list.length === 1 ? "" : "s"}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setActivity(seller)}
              className="rt-btn rt-press ml-auto min-h-8! px-2! text-xs!"
              title={`Everything ${seller} has logged`}
            >
              Activity
            </button>
          </div>
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {list.map((o) => (
              <OrderRow key={o.orderId} order={o} onOpen={() => setOpen(o)} />
            ))}
          </ol>
        </li>
      ))}
    </ul>
    </>
  );
}

function OrderRow({ order: o, onOpen }: { order: OrderView; onOpen: () => void }) {
  const activity = useOrderActivity(o.orderId, o.seller);
  const latest = activity.data?.at(-1);
  const status = STATUS[o.status];
  return (
    <li
      role="button"
      tabIndex={0}
      title="Open the order's activity"
      onClick={onOpen}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onOpen())}
      className="flex cursor-pointer flex-col gap-1 border-t-2 border-[#c9c5b2] pt-2 text-sm hover:bg-[#f4f2e8] focus:outline-2 focus:outline-[#0b3fb5]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-ink">
          {formatAmount(o.amountIn, o.tokenIn)} → {o.amountOut ? formatAmount(o.amountOut, o.tokenOut) : `≥ ${formatAmount(o.minAmountOut, o.tokenOut)}`}
        </span>
        <span className={`shrink-0 border-2 border-[#1d1d1d] px-1 text-xs font-bold text-ink ${status.tone}`}>{status.label}</span>
      </div>
      <span className="text-xs text-ink-soft">
        {o.status === "Open"
          ? `Deadline ${timeLeft(o.deadline)}`
          : o.status === "Filled"
            ? `Fee settles ${timeLeft(o.challengeEnds) === "passed" ? "any time now" : `in ${timeLeft(o.challengeEnds).replace(" left", "")}`}`
            : `Fee ${formatAmount(o.fee, o.tokenIn)}`}
        {" · "}
        <a
          href={etherscanTx(o.transactionHash)}
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
          onClick={(e) => e.stopPropagation()}
        >
          order tx
        </a>
      </span>
      {latest ? (
        <span className="leading-5 text-ink" title={new Date(latest.timestamp * 1000).toLocaleString()}>
          <span aria-hidden>▸ </span>
          {latest.message}
        </span>
      ) : (
        <span className="text-xs text-ink-soft">No activity from {o.seller} yet.</span>
      )}
    </li>
  );
}
