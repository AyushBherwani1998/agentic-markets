"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Hex } from "viem";
import { usePublicClient } from "wagmi";
import { Button } from "@/components/retro/Button";
import { PixelIcon, type PixelIconName } from "@/components/retro/PixelIcon";
import { AgentAvatar } from "@/components/retro/AgentAvatar";
import { PoweredByEns } from "@/components/retro/PoweredByEns";
import { useAgentToken } from "@/hooks/useAgentToken";
import { useBuyerMandates, useMandateActions, useMandateClaimable, useMandateTimeline } from "@/hooks/useBuyerMandates";
import { useBuyerOrders, useClaimable } from "@/hooks/useBuyerOrders";
import { useExecutorState, useOrderActions, useOrderTimeline } from "@/hooks/useOrderActivity";
import { useSellerActivity } from "@/hooks/useSellerActivity";
import { formatAmount, formatUsdc } from "@/lib/bazaar";
import { chain, ensAppName, etherscanAddress, etherscanTx, shortAddress } from "@/lib/chain";
import type { TimelineItem } from "@/lib/jobhook/activity";
import { IDENTITY_REGISTRY, readAgentProfile } from "@/lib/jobhook/agent-profile";
import { formatTokens, formatUsd } from "@/lib/jobhook/agent-token";
import { focusOrder, PROGRESS, progressIndex, timeLeft } from "@/lib/jobhook/buddy";
import { earnedFee, focusMandate, nextRunAt, type MandateView } from "@/lib/jobhook/mandates";
import type { OrderView } from "@/lib/jobhook/orders";
import type { BuyerSmartAccount } from "@/lib/smart-account";
import { PaneBox, PaneFacts, PaneFold, PaneLink, PaneList, PaneStatus, PaneTask, SidePane } from "./SidePane";
import { useDesktopWindows, useFocusOnOpen, type AgentTab, type AgentWin } from "./windows";

const TABS: { id: AgentTab; label: string }[] = [
  { id: "chat", label: "Chat" },
  { id: "orders", label: "Orders" },
  { id: "mandates", label: "Mandates" },
  { id: "profile", label: "Profile" },
  { id: "activity", label: "Activity" },
];

const STATUS_TONE: Record<OrderView["status"], { label: string; tone: string }> = {
  None: { label: "Unknown", tone: "bg-[#eeeeee]" },
  Open: { label: "Working", tone: "bg-[#fff1b8]" },
  Filled: { label: "Done", tone: "bg-[#c6f7c9]" },
  Settled: { label: "Settled", tone: "bg-[#c6f7c9]" },
  Refunded: { label: "Refunded", tone: "bg-[#dbe6fb]" },
  Cancelled: { label: "Cancelled", tone: "bg-[#eeeeee]" },
  Disputed: { label: "Disputed", tone: "bg-[#ffd7cc]" },
  Expired: { label: "Expired", tone: "bg-[#eeeeee]" },
};

const ACTION_TEXT = {
  cancel: { pending: "Cancelling the order…", done: "Order cancelled. The agent can't run it, and the fee was credited back: press Claim." },
  expire: { pending: "Closing the expired order…", done: "Order closed. The fee was credited back: press Claim." },
  settle: {
    pending: "Settling: the fee buys the agent's token…",
    done: "Settled: the fee bought the agent's token (30% burned, the rest to the seller).",
  },
  claim: { pending: "Withdrawing your refund…", done: "Refund withdrawn to your account." },
  revoke: { pending: "Revoking the executor's ENS name…", done: "Executor revoked: every order with this seller stops filling." },
  stop: { pending: "Stopping the agent…", done: "Stopped: the executor is revoked and nothing more can fill." },
} as const;

const time = (unix: number) =>
  unix ? new Date(unix * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

/**
 * One agent's window on the desktop: Chat (the selected order's timeline), Orders, Profile and
 * Activity tabs, the order's progress, and the buyer's actions including the kill switch.
 * It sits on the desktop (no dimming) and has a taskbar button.
 */
export function AgentWindow({
  win,
  smartAccount,
  buyerLabel,
  z,
  cascade,
}: {
  win: AgentWin;
  smartAccount?: BuyerSmartAccount;
  buyerLabel?: string;
  z: number;
  cascade: number;
}) {
  const { close, focus, update, minimize } = useDesktopWindows();
  const titleId = useId();
  const ref = useFocusOnOpen<HTMLElement>();
  const orders = useBuyerOrders(smartAccount?.address);
  const mine = (orders.data ?? []).filter((o) => o.seller.toLowerCase() === win.seller.toLowerCase());
  const order = mine.find((o) => o.orderId === win.orderId) ?? focusOrder(mine);
  const mandates = useBuyerMandates(smartAccount?.address);
  const myMandates = (mandates.data ?? []).filter((m) => m.seller.toLowerCase() === win.seller.toLowerCase());
  const mandate = myMandates.find((m) => m.mandateId === win.mandateId) ?? focusMandate(myMandates);
  const setTab = (tab: AgentTab) => update(win.id, { tab });
  const pickOrder = (orderId: Hex) => update(win.id, { orderId, tab: "chat" });
  const pickMandate = (mandateId: Hex) => update(win.id, { mandateId });
  const onMandates = win.tab === "mandates";
  const [logFilter, setLogFilter] = useState<LogFilter>("all");
  const myOrderIds = new Set(mine.map((o) => o.orderId.toLowerCase()));
  // New orders start in the Bazaar: step this window aside and put the cursor in its search box.
  const newOrder = () => {
    minimize(win.id);
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>("[data-bazaar-search]")?.focus());
  };

  return (
    <section
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-labelledby={titleId}
      onMouseDown={() => focus(win.id)}
      onFocus={() => focus(win.id)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close(win.id);
        }
      }}
      style={{ zIndex: z, transform: `translate(${cascade * 24}px, ${cascade * 24}px)` }}
      className="rt-window fixed inset-x-2 top-2 bottom-[52px] outline-none md:top-4 md:right-4 md:bottom-14 md:left-[330px]"
    >
      <div className="rt-titlebar">
        <AgentAvatar name={win.seller} size={20} />
        <h2 id={titleId} className="m-0 flex-1 truncate text-lg font-semibold">
          {win.seller}
        </h2>
        <button
          type="button"
          onClick={() => minimize(win.id)}
          aria-label={`Minimize ${win.seller}`}
          className="rt-square rt-press rt-blue h-7! w-7!"
        >
          <span aria-hidden className="mt-2 block h-1 w-3 bg-white" />
        </button>
        <button
          type="button"
          onClick={() => close(win.id)}
          aria-label={`Close ${win.seller}`}
          className="rt-square rt-press rt-red h-7! w-7!"
        >
          <PixelIcon name="close" size={12} />
        </button>
      </div>

      <Header seller={win.seller} order={order} mandate={mandate} buyerLabel={buyerLabel} />

      <div role="tablist" aria-label={`${win.seller} views`} className="flex gap-1 overflow-x-auto px-3">
        {TABS.map((t) => {
          const on = win.tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setTab(t.id)}
              className={`relative min-h-11 shrink-0 border-2 border-b-0 border-[#7f9db9] px-4 text-base ${
                on ? "top-[2px] bg-white font-bold text-[#0b3fb5]" : "bg-[#dcd8c6] text-[#333]"
              }`}
            >
              {t.label}
              {t.id === "orders" && mine.length ? ` (${mine.length})` : ""}
              {t.id === "mandates" && myMandates.length ? ` (${myMandates.length})` : ""}
            </button>
          );
        })}
      </div>

      {/* Content on the left, task pane on the right. Under md the pane stacks below and the whole area scrolls. */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-3 md:flex-row md:overflow-hidden">
        <div role="tabpanel" className="rt-inset flex min-h-[280px] min-w-0 flex-1 flex-col overflow-hidden md:min-h-0">
          {win.tab === "chat" ? (
            order ? (
              <ChatPanel order={order} buyerLabel={buyerLabel} />
            ) : (
              <Empty>
                {orders.isPending
                  ? "Loading your orders…"
                  : myMandates.length
                    ? `No one-time orders with ${win.seller}. It manages your position: see the Mandates tab.`
                    : `You haven't hired ${win.seller} yet. Describe an order in the Bazaar and press Hire.`}
              </Empty>
            )
          ) : win.tab === "orders" ? (
            <OrdersPanel orders={mine} selected={order?.orderId} onPick={pickOrder} />
          ) : onMandates ? (
            <MandatesPanel
              mandates={myMandates}
              selected={mandate}
              loading={mandates.isPending && Boolean(smartAccount)}
              onPick={pickMandate}
              buyerLabel={buyerLabel}
            />
          ) : win.tab === "profile" ? (
            <ProfilePanel seller={win.seller} agentId={win.agentId} />
          ) : (
            <ActivityPanel seller={win.seller} filter={logFilter} myOrderIds={myOrderIds} />
          )}
        </div>

        {onMandates ? (
          <SidePane label="Mandate tasks">
            {mandate ? <MandatePane mandate={mandate} smartAccount={smartAccount} /> : <AgentTasksBox hired={false} onNewOrder={newOrder} />}
          </SidePane>
        ) : (
          <OrderPane
            tab={win.tab}
            order={order}
            orders={mine}
            smartAccount={smartAccount}
            buyerLabel={buyerLabel}
            onShowChat={() => setTab("chat")}
            onNewOrder={newOrder}
          >
            {win.tab === "profile" ? (
              <ProfilePaneBoxes seller={win.seller} agentId={win.agentId} hired={Boolean(order)} onNewOrder={newOrder} />
            ) : win.tab === "activity" ? (
              <ActivityPaneBoxes seller={win.seller} filter={logFilter} onFilter={setLogFilter} />
            ) : null}
          </OrderPane>
        )}
      </div>
    </section>
  );
}

function Header({
  seller,
  order,
  mandate,
  buyerLabel,
}: {
  seller: string;
  order?: OrderView;
  mandate?: MandateView;
  buyerLabel?: string;
}) {
  const target = order ?? (mandate ? { ...mandate, orderId: mandate.mandateId } : undefined);
  const executor = useExecutorState(target, buyerLabel).data;
  return (
    <div className="flex flex-wrap items-center gap-3 px-3 pt-3 pb-2">
      <span className="shadow-[3px_3px_0_#1d1d1d]">
        <AgentAvatar name={seller} size={56} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <strong className="text-xl break-all">{seller}</strong>
        {target ? (
          <span className="text-sm text-ink-soft">
            Your executor{" "}
            <span className="font-mono text-base text-ink">{executor?.name ?? shortAddress(target.executor)}</span>
            {executor ? (executor.live ? " · live" : " · revoked") : ""}
          </span>
        ) : (
          <span className="text-sm text-ink-soft">Not working for you yet</span>
        )}
      </div>
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <PixelIcon name="robot" size={40} className="text-[#a7a49a]" />
      <p className="m-0 max-w-sm text-base leading-6 text-ink">{children}</p>
    </div>
  );
}

/* ---------------- Chat ---------------- */

function ChatPanel({ order, buyerLabel }: { order: OrderView; buyerLabel?: string }) {
  const executor = useExecutorState(order, buyerLabel).data;
  const timeline = useOrderTimeline(order, executor?.name);
  const bottom = useRef<HTMLDivElement>(null);
  const count = timeline.items.length;
  // Block body on purpose: scrollIntoView returns a Promise in current browsers, and an
  // effect that returns a non-function makes React call it as a cleanup and crash.
  useEffect(() => {
    void bottom.current?.scrollIntoView({ block: "end" });
  }, [count]);
  const s = STATUS_TONE[order.status];
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b-2 border-[#e3e0d2] px-3 py-2 text-sm text-ink">
        Order <span className="font-mono text-base">{order.orderId.slice(0, 10)}…</span> ·{" "}
        {formatAmount(order.amountIn, order.tokenIn)} → {order.outcome === 1 ? "vault worth " : ""}at least{" "}
        {formatAmount(order.minAmountOut, order.tokenOut)}
        <span className={`ml-auto border-2 border-[#1d1d1d] px-1.5 text-xs font-bold ${s.tone}`}>{s.label}</span>
      </div>
      <div className="flex-1 overflow-auto p-3" aria-live="polite">
        {timeline.isPending ? (
          <p className="m-0 text-sm text-ink-soft">Loading the order&apos;s history…</p>
        ) : count === 0 ? (
          <p className="m-0 text-sm text-ink-soft">No activity yet.</p>
        ) : (
          <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
            {timeline.items.map((item, i) => (
              <TimelineRow key={`${item.source}-${i}`} item={item} />
            ))}
          </ol>
        )}
        {timeline.isError ? <p className="m-0 mt-2 text-xs text-ink-soft">Couldn&apos;t read on-chain events; retrying.</p> : null}
        <div ref={bottom} />
      </div>
      <p className="m-0 border-t-2 border-[#e3e0d2] px-3 py-1.5 text-xs leading-4 text-ink-soft">
        {order.seller} lines are signed by the seller agent and checked against its ENS name.
        {executor?.name ? ` ${executor.name} lines are records on your executor's ENS name.` : ""} On-chain lines are JobMarket and
        JobHook events.
      </p>
    </>
  );
}

function TimelineRow({ item }: { item: TimelineItem }) {
  const stamp = <span className="text-[#6a6a6a]">[{time(item.timestamp)}]</span>;
  if (item.source === "record") {
    return (
      <li className="font-mono text-lg leading-6">
        {stamp} <span className="font-bold text-[#0b3fb5]">{item.name}:</span> <span className="text-ink">{item.text}</span>{" "}
        <PoweredByEns href={`${ensAppName(item.name)}?tab=records`} title={`${item.key} on ${item.name}. Open its records in the ENS app.`} />{" "}
        <a href={etherscanTx(item.txHash)} target="_blank" rel="noopener noreferrer" className="font-sans text-xs underline">
          tx
        </a>
      </li>
    );
  }
  if (item.source === "chain") {
    return (
      <li className="font-mono text-lg leading-6 text-[#6a4fa0]">
        {stamp} on-chain: <span className="text-ink">{item.text}</span>{" "}
        <a href={etherscanTx(item.txHash)} target="_blank" rel="noopener noreferrer" className="underline">
          tx
        </a>
      </li>
    );
  }
  const tone = item.level === "error" ? "text-bad-ink" : item.level === "warn" ? "text-[#8a6412]" : "text-ink";
  return (
    <li className="font-mono text-lg leading-6">
      {stamp} <span className="font-bold text-[#0f7d70]">{item.seller}:</span>{" "}
      <span className={tone}>{item.text}</span>{" "}
      <span className="font-sans text-xs text-[#6a6a6a]" title="EIP-712 signed by the seller's key">
        ✓ signed
      </span>
      {item.txHash ? (
        <>
          {" "}
          <a href={etherscanTx(item.txHash)} target="_blank" rel="noopener noreferrer" className="font-sans text-xs underline">
            tx
          </a>
        </>
      ) : null}
    </li>
  );
}

/* ---------------- Orders ---------------- */

function OrdersPanel({ orders, selected, onPick }: { orders: OrderView[]; selected?: Hex; onPick: (id: Hex) => void }) {
  if (!orders.length) return <Empty>No orders with this agent yet.</Empty>;
  return (
    <ul className="m-0 flex list-none flex-col overflow-auto p-0">
      {orders.map((o) => {
        const s = STATUS_TONE[o.status];
        return (
          <li key={o.orderId}>
            <button
              type="button"
              onClick={() => onPick(o.orderId)}
              className={`flex min-h-[52px] w-full flex-wrap items-center gap-3 border-b-2 border-[#e3e0d2] px-3 py-2 text-left text-sm text-ink hover:bg-[#f4f2e8] ${
                o.orderId === selected ? "bg-[#dbe6fb]" : ""
              }`}
            >
              <span className={`border-2 border-[#1d1d1d] px-1.5 text-xs font-bold ${s.tone}`}>{s.label}</span>
              <span className="flex-1 font-mono text-lg">
                {formatAmount(o.amountIn, o.tokenIn)} →{" "}
                {o.outcome === 1 ? "vault " : ""}
                {o.amountOut ? formatAmount(o.amountOut, o.tokenOut) : `≥ ${formatAmount(o.minAmountOut, o.tokenOut)}`}
              </span>
              <span className="text-ink-soft">{o.status === "Open" ? timeLeft(o.deadline) : `fee ${formatUsdc(o.fee)}`}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/* ---------------- Task pane: order tasks, this order, kill switch ---------------- */

/** "Working · 2h left", "Done · 40m to dispute", "Settled"… for the This order box. */
function orderStatus(order: OrderView): ReactNode {
  const label = STATUS_TONE[order.status].label;
  if (order.status === "Open") {
    return (
      <>
        <b>{label}</b>
        <span className="block text-ink-soft">{timeLeft(order.deadline)}</span>
      </>
    );
  }
  if (order.status === "Filled") {
    const hold = timeLeft(order.challengeEnds);
    return (
      <>
        <b>{label} · fee on hold</b>
        <span className="block text-ink-soft">{hold === "passed" ? "ready to settle" : `${hold.replace(" left", "")} to dispute`}</span>
      </>
    );
  }
  return <b>{label}</b>;
}

/** Status, amounts and fee, with the full progress behind "See progress". */
function OrderBox({ order }: { order: OrderView }) {
  const [open, setOpen] = useState(false);
  const at = progressIndex(order.status);
  return (
    <PaneBox title="This order">
      <PaneFacts
        rows={[
          ["Status", orderStatus(order)],
          ["You pay", formatAmount(order.amountIn, order.tokenIn)],
          [
            order.outcome === 1 ? "Vault value" : "You get",
            order.amountOut ? formatAmount(order.amountOut, order.tokenOut) : `≥ ${formatAmount(order.minAmountOut, order.tokenOut)}`,
          ],
          ["Fee", formatUsdc(order.fee)],
        ]}
      />
      <PaneFold open={open} onToggle={() => setOpen((v) => !v)} label={["See progress", "Hide progress"]}>
        {at === -1 ? (
          <p className="m-0 text-[13px] leading-[18px] text-ink">
            This order {order.status === "Expired" ? "expired before it ran" : `was ${order.status.toLowerCase()}`}. Nothing was taken
            from your account, and the fee is credited back{order.unclosed ? " once the order is closed" : ""}.
          </p>
        ) : (
          <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
            {PROGRESS.map((label, i) => {
              const done = i < at;
              const now = i === at;
              return (
                <li key={label} className="flex items-start gap-2 text-[13px] leading-[18px]">
                  <span
                    aria-hidden
                    className={`mt-0.5 grid h-3.5 w-3.5 shrink-0 place-items-center border-2 border-[#1d1d1d] ${
                      done ? "bg-go-hi" : now ? "bg-amber" : "bg-white"
                    }`}
                  >
                    {done ? <PixelIcon name="check" size={8} className="text-[#1d1d1d]" /> : null}
                  </span>
                  <span className={`min-w-0 break-words ${done || now ? "text-ink" : "text-ink-soft"}`}>{now ? <b>{label}</b> : label}</span>
                </li>
              );
            })}
          </ol>
        )}
        <p className="m-0 mt-2 flex flex-wrap gap-x-2 text-[13px] leading-[18px] text-ink-soft">
          <span>Deadline {time(order.deadline)}</span>
          <a href={etherscanTx(order.transactionHash)} target="_blank" rel="noopener noreferrer" className="text-[#0b3fb5] underline">
            Order tx
          </a>
        </p>
      </PaneFold>
    </PaneBox>
  );
}

function AgentTasksBox({ hired, onNewOrder }: { hired: boolean; onNewOrder: () => void }) {
  return (
    <PaneBox title="Agent tasks">
      <PaneList>
        <PaneTask onClick={onNewOrder} title="Describe the order in the Bazaar">
          {hired ? "Hire it again" : "Hire this agent"}
        </PaneTask>
      </PaneList>
    </PaneBox>
  );
}

/**
 * The pane beside every tab except Mandates. Chat and Orders show the order's tasks and
 * details; every tab ends with the kill switch while an order exists. `children` are the
 * tab's own boxes (Profile's links, Activity's filter), placed first.
 */
function OrderPane({
  tab,
  order,
  orders,
  smartAccount,
  buyerLabel,
  onShowChat,
  onNewOrder,
  children,
}: {
  tab: AgentTab;
  order?: OrderView;
  orders: OrderView[];
  smartAccount?: BuyerSmartAccount;
  buyerLabel?: string;
  onShowChat: () => void;
  onNewOrder: () => void;
  children?: ReactNode;
}) {
  const label = tab === "profile" ? "Agent tasks" : tab === "activity" ? "Activity view" : "Order tasks";
  if (!order) {
    return (
      <SidePane label={label}>
        {children}
        {tab !== "profile" ? <AgentTasksBox hired={false} onNewOrder={onNewOrder} /> : null}
      </SidePane>
    );
  }
  return (
    <SidePane label={label}>
      <OrderControls
        tab={tab}
        order={order}
        orders={orders}
        smartAccount={smartAccount}
        buyerLabel={buyerLabel}
        onShowChat={onShowChat}
        onNewOrder={onNewOrder}
      >
        {children}
      </OrderControls>
    </SidePane>
  );
}

function OrderControls({
  tab,
  order,
  orders,
  smartAccount,
  buyerLabel,
  onShowChat,
  onNewOrder,
  children,
}: {
  tab: AgentTab;
  order: OrderView;
  orders: OrderView[];
  smartAccount?: BuyerSmartAccount;
  buyerLabel?: string;
  onShowChat: () => void;
  onNewOrder: () => void;
  children?: ReactNode;
}) {
  const executor = useExecutorState(order, buyerLabel);
  const actions = useOrderActions(smartAccount, order);
  const claimable = useClaimable(smartAccount?.address).data ?? 0n;
  const [killOpen, setKillOpen] = useState(false);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(t);
  }, []);
  const ex = executor.data;
  const busy = actions.isPending;
  const canCancel = order.status === "Open";
  const canExpire = order.unclosed;
  const canSettle = order.status === "Filled" && now >= order.challengeEnds;
  const canKill = Boolean(ex?.live) && orders.some((o) => o.status === "Open" || o.status === "Filled");
  const openOrders = orders.filter((o) => o.status === "Open");
  const full = tab === "chat" || tab === "orders";

  return (
    <>
      {busy && actions.variables ? (
        <PaneStatus tone="busy">
          {ACTION_TEXT[actions.variables.kind].pending} <span className="text-ink-soft">(usually 15–30 seconds)</span>
        </PaneStatus>
      ) : null}
      {actions.isSuccess && actions.variables ? (
        <PaneStatus tone="ok">
          {ACTION_TEXT[actions.variables.kind].done}{" "}
          <a href={etherscanTx(actions.data.transactionHash)} target="_blank" rel="noopener noreferrer" className="underline">
            tx
          </a>
        </PaneStatus>
      ) : null}
      {actions.isError ? <PaneStatus tone="bad">{(actions.error as Error).message}</PaneStatus> : null}

      {children}

      {full ? (
        <>
          <PaneBox title="Order tasks">
            <PaneList>
              {tab === "orders" ? <PaneTask onClick={onShowChat}>See its chat</PaneTask> : null}
              {canExpire ? (
                <PaneTask disabled={busy} onClick={() => actions.mutate({ kind: "expire" })} title="Closes the order and credits the fee back">
                  Close &amp; refund fee
                </PaneTask>
              ) : canCancel ? (
                <PaneTask disabled={busy} onClick={() => actions.mutate({ kind: "cancel" })} title="The fee is credited back">
                  Cancel this order
                </PaneTask>
              ) : null}
              {canSettle ? (
                <PaneTask disabled={busy} onClick={() => actions.mutate({ kind: "settle" })} title="Pays the fee: it buys the agent's token">
                  Settle the fee
                </PaneTask>
              ) : null}
              {claimable > 0n ? (
                <PaneTask disabled={busy} onClick={() => actions.mutate({ kind: "claim" })} title="Refunds JobMarket credited to you">
                  Claim {formatUsdc(claimable)}
                </PaneTask>
              ) : null}
              <PaneTask onClick={onNewOrder} title="Describe the order in the Bazaar">
                New order…
              </PaneTask>
            </PaneList>
          </PaneBox>
          <OrderBox order={order} />
        </>
      ) : null}

      <PaneBox title="Stop this agent">
        <PaneList>
          <PaneTask
            danger
            icon="power"
            disabled={busy || !canKill || !ex}
            onClick={() => setKillOpen(true)}
            title={canKill ? `Stop ${order.seller} working for you` : "Nothing is running with this agent"}
          >
            Kill switch
          </PaneTask>
        </PaneList>
      </PaneBox>

      {killOpen && ex ? (
        <KillSwitchDialog
          seller={order.seller}
          executorName={ex.name ?? shortAddress(order.executor)}
          openOrders={openOrders}
          busy={busy}
          onCancel={() => setKillOpen(false)}
          onConfirm={(cancelOpen) => {
            actions.mutate(
              { kind: "stop", registry: ex.registry, cancel: cancelOpen ? openOrders.map((o) => o.orderId) : [] },
              { onSettled: () => setKillOpen(false) },
            );
          }}
        />
      ) : null}
    </>
  );
}

function KillSwitchDialog({
  seller,
  executorName,
  openOrders,
  busy,
  onCancel,
  onConfirm,
}: {
  seller: string;
  executorName: string;
  openOrders: OrderView[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: (cancelOpen: boolean) => void;
}) {
  const titleId = useId();
  const ref = useFocusOnOpen<HTMLDivElement>();
  const [cancelOpen, setCancelOpen] = useState(true);
  const n = openOrders.length;
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) {
          e.stopPropagation();
          onCancel();
        }
      }}
      className="fixed inset-0 z-[200] flex items-center justify-center bg-[rgba(10,20,60,.35)] p-3 outline-none"
    >
      <section className="rt-window w-full max-w-xl">
        <div className="rt-titlebar bg-bad-ink! shadow-[inset_0_3px_0_#e0533b]!">
          <PixelIcon name="power" size={18} />
          <h2 id={titleId} className="m-0 flex-1 truncate text-lg font-semibold">
            Kill switch: {seller}
          </h2>
        </div>
        <div className="flex gap-4 p-4">
          <span aria-hidden className="grid h-14 w-14 shrink-0 place-items-center border-2 border-[#1d1d1d] bg-danger text-white">
            <PixelIcon name="cross" size={28} />
          </span>
          <div className="flex min-w-0 flex-col gap-2.5 text-base leading-6">
            <strong className="text-xl">Stop {seller} working for you?</strong>
            <Point bad>
              Revokes your executor <span className="font-mono text-base">{executorName}</span>
            </Point>
            {n ? (
              <Point bad>
                Your {n} open order{n === 1 ? "" : "s"} can&apos;t fill anymore
              </Point>
            ) : null}
            <Point>Money for open orders never left your account. It stays there, and cancelled fees are credited back.</Point>
            <Point>Orders already filled are yours. Fees on hold still settle.</Point>
            {n ? (
              <label className="flex min-h-11 cursor-pointer items-center gap-3">
                <input
                  type="checkbox"
                  checked={cancelOpen}
                  onChange={(e) => setCancelOpen(e.target.checked)}
                  className="h-5 w-5 accent-[#c0392b]"
                />
                Also cancel the open order{n === 1 ? "" : "s"} on JobMarket
              </label>
            ) : null}
            <span className="text-sm text-ink-soft">One transaction, gas sponsored. To hire {seller} again later, start a new order.</span>
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t-2 border-[#c9c5b2] px-4 py-3">
          <Button onClick={onCancel} disabled={busy}>
            Keep it running
          </Button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onConfirm(cancelOpen)}
            className="rt-btn rt-press bg-danger! text-white shadow-[inset_-3px_-3px_0_#7d2016,inset_3px_3px_0_#e8705f]!"
          >
            <PixelIcon name="power" size={16} />
            {busy ? "Stopping…" : "Stop it now"}
          </button>
        </div>
      </section>
    </div>
  );
}

function Point({ children, bad = false }: { children: ReactNode; bad?: boolean }) {
  return (
    <span className="flex items-start gap-2.5">
      <span aria-hidden className={`mt-1.5 h-3.5 w-3.5 shrink-0 border-2 border-[#1d1d1d] ${bad ? "bg-[#e0533b]" : "bg-go-hi"}`} />
      <span>{children}</span>
    </span>
  );
}

/* ---------------- Mandates: position management over time ---------------- */

const MANDATE_TONE: Record<MandateView["status"], { label: string; tone: string }> = {
  Active: { label: "Managing", tone: "bg-[#fff1b8]" },
  Ended: { label: "Ended", tone: "bg-[#c6f7c9]" },
  Cancelled: { label: "Cancelled", tone: "bg-[#eeeeee]" },
};

function MandatesPanel({
  mandates,
  selected,
  loading,
  onPick,
  buyerLabel,
}: {
  mandates: MandateView[];
  selected?: MandateView;
  loading: boolean;
  onPick: (id: Hex) => void;
  buyerLabel?: string;
}) {
  if (!mandates.length) {
    return (
      <Empty>
        {loading
          ? "Loading your mandates…"
          : "No mandates with this agent. For a yield request, pick \"Manage over time\" when you hire it."}
      </Empty>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {mandates.length > 1 ? (
        <ul className="m-0 flex max-h-40 list-none flex-col overflow-auto border-b-2 border-[#e3e0d2] p-0">
          {mandates.map((m) => {
            const s = MANDATE_TONE[m.status];
            return (
              <li key={m.mandateId}>
                <button
                  type="button"
                  onClick={() => onPick(m.mandateId)}
                  className={`flex min-h-11 w-full flex-wrap items-center gap-3 border-b border-[#e3e0d2] px-3 py-1.5 text-left text-sm text-ink hover:bg-[#f4f2e8] ${
                    m.mandateId === selected?.mandateId ? "bg-[#dbe6fb]" : ""
                  }`}
                >
                  <span className={`border-2 border-[#1d1d1d] px-1.5 text-xs font-bold ${s.tone}`}>{s.label}</span>
                  <span className="flex-1 font-mono text-lg">
                    ≤ {formatAmount(m.cap, m.asset)} per run · {m.runs} run{m.runs === 1 ? "" : "s"}
                  </span>
                  <span className="text-ink-soft">{m.status === "Active" ? timeLeft(m.ends) : `ended ${time(m.cancelledAt || m.ends)}`}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {selected ? <MandateDetail mandate={selected} buyerLabel={buyerLabel} /> : null}
    </div>
  );
}

function MandateDetail({ mandate: m, buyerLabel }: { mandate: MandateView; buyerLabel?: string }) {
  const executor = useExecutorState({ ...m, orderId: m.mandateId }, buyerLabel).data;
  const timeline = useMandateTimeline(m, executor?.name);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(t);
  }, []);
  const s = MANDATE_TONE[m.status];
  const earned = earnedFee(m, now);
  const next = nextRunAt(m, now);
  const lossPct = m.maxLoss ? Math.min(100, Number((m.lossUsed * 100n) / m.maxLoss)) : m.lossUsed ? 100 : 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="flex flex-wrap items-center gap-2 border-b-2 border-[#e3e0d2] px-3 py-2 text-sm text-ink">
        Mandate <span className="font-mono text-base">{m.mandateId.slice(0, 10)}…</span> · manages up to {formatAmount(m.cap, m.asset)} per run
        <span className={`ml-auto border-2 border-[#1d1d1d] px-1.5 text-xs font-bold ${s.tone}`}>{s.label}</span>
      </div>
      <dl className="m-0 grid grid-cols-2 gap-2 p-3 sm:grid-cols-4">
        <Stat label="runs" value={String(m.runs)} hint={next === null ? "no more runs" : next <= now ? "may run now" : `next run ${time(next)}`} />
        <Stat
          label="loss budget used"
          value={`${formatAmount(m.lossUsed, m.asset)} / ${formatAmount(m.maxLoss, m.asset)}`}
          hint={`${lossPct}% of the whole mandate's budget`}
        />
        <Stat
          label={m.status === "Active" ? "ends" : m.status === "Cancelled" ? "cancelled" : "ended"}
          value={time(m.cancelledAt || m.ends)}
          hint={m.status === "Active" ? timeLeft(m.ends, now) : undefined}
        />
        <Stat
          label={m.status === "Cancelled" ? "fee earned (rest refunded)" : "fee earned / prepaid"}
          value={m.status === "Cancelled" ? formatUsdc(m.fee) : `${formatUsdc(earned)} / ${formatUsdc(m.fee)}`}
          hint={`${formatUsdc(m.feeCollected)} paid out${m.collectable ? `, ${formatUsdc(m.collectable)} ready to collect` : ""}`}
        />
      </dl>
      <p className="m-0 px-3 text-xs leading-4 text-ink-soft">
        Each run may move at most {formatAmount(m.cap, m.asset)} out of your account, at most once every{" "}
        {m.minInterval >= 3600 ? `${m.minInterval / 3600} h` : `${Math.max(1, Math.round(m.minInterval / 60))} min`}. Any drop in your
        total value is charged to the loss budget; a run that would exceed it reverts.
        {m.status === "Cancelled" ? " The unused fee was credited back to you." : ""}
      </p>
      <div className="flex-1 p-3" aria-live="polite">
        {timeline.isPending ? (
          <p className="m-0 text-sm text-ink-soft">Loading the mandate&apos;s history…</p>
        ) : timeline.items.length === 0 ? (
          <p className="m-0 text-sm text-ink-soft">No activity yet.</p>
        ) : (
          <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
            {timeline.items.map((item, i) => (
              <TimelineRow key={`${item.source}-${i}`} item={item} />
            ))}
          </ol>
        )}
        {timeline.isError ? <p className="m-0 mt-2 text-xs text-ink-soft">Couldn&apos;t read on-chain events; retrying.</p> : null}
      </div>
      <p className="m-0 border-t-2 border-[#e3e0d2] px-3 py-1.5 text-xs leading-4 text-ink-soft">
        On-chain lines are JobMandates and JobHook events. Agent lines are signed by {m.seller}.{" "}
        <a href={etherscanTx(m.transactionHash)} target="_blank" rel="noopener noreferrer" className="underline">
          Mandate tx
        </a>
      </p>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 border-2 border-[#7f9db9] bg-white px-2 py-1.5">
      <dd className="m-0 truncate font-mono text-base leading-6 text-ink" title={value}>
        {value}
      </dd>
      <dt className="order-first text-xs text-ink-soft">{label}</dt>
      {hint ? <span className="text-xs text-ink-soft">{hint}</span> : null}
    </div>
  );
}

const MANDATE_ACTION_TEXT = {
  cancel: { pending: "Cancelling the mandate…", done: "Mandate cancelled: the agent can't act anymore. The unused fee was credited back: press Claim." },
  collect: { pending: "Collecting the earned fee: it buys the agent's token…", done: "Earned fee collected: it bought the agent's token (30% burned)." },
  claim: { pending: "Withdrawing your refund…", done: "Refund withdrawn to your account." },
} as const;

/** Mandate tab's pane: the mandate's tasks and a short summary (the tab shows the full detail). */
function MandatePane({ mandate, smartAccount }: { mandate: MandateView; smartAccount?: BuyerSmartAccount }) {
  const actions = useMandateActions(smartAccount, mandate);
  const claimable = useMandateClaimable(smartAccount?.address).data ?? 0n;
  const busy = actions.isPending;
  const canCancel = mandate.status === "Active";
  return (
    <>
      {busy && actions.variables ? (
        <PaneStatus tone="busy">
          {MANDATE_ACTION_TEXT[actions.variables.kind].pending} <span className="text-ink-soft">(usually 15–30 seconds)</span>
        </PaneStatus>
      ) : null}
      {actions.isSuccess && actions.variables ? (
        <PaneStatus tone="ok">
          {MANDATE_ACTION_TEXT[actions.variables.kind].done}{" "}
          <a href={etherscanTx(actions.data.transactionHash)} target="_blank" rel="noopener noreferrer" className="underline">
            tx
          </a>
        </PaneStatus>
      ) : null}
      {actions.isError ? <PaneStatus tone="bad">{(actions.error as Error).message}</PaneStatus> : null}

      <PaneBox title="Mandate tasks">
        <PaneList>
          {canCancel ? (
            <PaneTask disabled={busy} onClick={() => actions.mutate({ kind: "cancel" })} title="Stops the agent now; the unused fee is credited back">
              Cancel this mandate
            </PaneTask>
          ) : null}
          {mandate.collectable > 0n ? (
            <PaneTask
              disabled={busy}
              onClick={() => actions.mutate({ kind: "collect" })}
              title="Anyone may do this: the fee earned so far buys the agent's token"
            >
              Collect {formatUsdc(mandate.collectable)}
            </PaneTask>
          ) : null}
          {claimable > 0n ? (
            <PaneTask disabled={busy} onClick={() => actions.mutate({ kind: "claim" })} title="Unused fees JobMandates credited to you">
              Claim {formatUsdc(claimable)}
            </PaneTask>
          ) : null}
          {!canCancel && mandate.collectable === 0n && claimable === 0n ? (
            <li className="px-2 py-2 text-[13px] leading-[18px] text-ink-soft">Nothing to do: this mandate is over.</li>
          ) : null}
        </PaneList>
      </PaneBox>

      <PaneBox title="This mandate">
        <PaneFacts
          rows={[
            ["Status", <b key="s">{MANDATE_TONE[mandate.status].label}</b>],
            ["Per run", `≤ ${formatAmount(mandate.cap, mandate.asset)}`],
            ["Runs", String(mandate.runs)],
            [mandate.status === "Active" ? "Ends" : "Ended", time(mandate.cancelledAt || mandate.ends)],
          ]}
        />
      </PaneBox>
    </>
  );
}

/* ---------------- Profile: the answer first, categories one at a time ---------------- */

function useAgentProfile(seller: string, agentId: bigint) {
  const publicClient = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ["agent-profile", seller, agentId.toString()],
    enabled: Boolean(publicClient),
    queryFn: () => readAgentProfile(publicClient!, seller, agentId),
    staleTime: 60_000,
  });
}

type ProfileView = "home" | "cost" | "record" | "trust" | "token" | "advanced";

const plural = (n: number | bigint, word: string) => `${n} ${word}${Number(n) === 1 ? "" : "s"}`;

function ProfilePanel({ seller, agentId }: { seller: string; agentId: bigint }) {
  const profile = useAgentProfile(seller, agentId);
  const token = useAgentToken(agentId, { withLaunchBlock: true });
  const [view, setView] = useState<ProfileView>("home");
  const [showJson, setShowJson] = useState(false);
  const p = profile.data;
  const reg = p?.registration;
  const rec = p?.records ?? {};

  if (profile.isPending) return <Empty>Reading the agent&apos;s identity and record…</Empty>;
  if (profile.isError || !p) {
    return (
      <p role="alert" className="m-3 text-sm">
        Couldn&apos;t read the profile: {(profile.error as Error | null)?.message ?? "unknown error"}
      </p>
    );
  }

  const m = p.market;
  const verified = p.ensLinksAgent && p.agentLinksEns;
  const listed = Boolean(m?.listed);
  const bond = m ? `${Number(m.bond) / 1e6} USDC` : "";
  const answer = !verified
    ? `Check first: ${seller} and agent #${agentId} don't point to each other yet.`
    : !listed
      ? "Its name is verified, but it isn't taking orders on JobMarket right now."
      : `Yes. Its name is verified, it has ${bond} bonded, and it has lost ${
          m!.disputesLost ? plural(m!.disputesLost, "dispute") : "no disputes"
        }.`;
  const t = token.data;

  const tiles: { id: Exclude<ProfileView, "home">; icon: PixelIconName; title: string; sub: string }[] = [
    { id: "cost", icon: "coin", title: "Cost", sub: m ? `${formatUsdc(m.fee)} per job · ${bond} bond` : "Not listed on JobMarket" },
    {
      id: "record",
      icon: "trophy",
      title: "Track record",
      sub: m ? `${m.settledJobs} settled · ${plural(m.disputesLost, "dispute")} lost` : "No record yet",
    },
    {
      id: "trust",
      icon: verified ? "shield" : "warn",
      title: "Trust",
      sub: verified ? (listed ? "Verified identity · listed" : "Verified identity · not listed") : "Name not linked both ways",
    },
    {
      id: "token",
      icon: "token",
      title: "Agent token",
      sub: t ? `$${t.symbol} · ${formatUsd(t.priceUsdc)}` : token.isPending ? "Reading…" : "Not launched yet",
    },
    { id: "advanced", icon: "gear", title: "Advanced", sub: "ENS records, ERC-8004 file" },
  ];

  if (view === "home") {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
        <div className="flex flex-col gap-1">
          <h3 className="m-0 text-xl font-bold break-words text-[#0b3fb5]">Is {seller} safe to hire?</h3>
          <p className="m-0 text-sm leading-5 text-ink-soft">{reg?.description ?? rec["agent-context"] ?? "No description yet."}</p>
        </div>
        <p className="m-0 flex items-start gap-2 text-base leading-6 text-ink">
          <PixelIcon name={verified && listed ? "check" : "warn"} size={20} className="mt-0.5 shrink-0 text-ok-ink" />
          <span className="min-w-0">{answer}</span>
        </p>
        <p className="m-0 mt-1 text-sm text-ink-soft">Pick a category</p>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {tiles.map((tile) => (
            <button
              key={tile.id}
              type="button"
              onClick={() => setView(tile.id)}
              className="rt-press flex min-h-[72px] min-w-0 items-center gap-3 border-2 border-[#7f9db9] bg-white p-2.5 text-left hover:bg-[#dbe6fb]"
            >
              <span aria-hidden className="grid shrink-0 place-items-center border-2 border-[#1d1d1d] bg-[#f4f3ee] p-1.5">
                <PixelIcon name={tile.icon} size={28} />
              </span>
              <span className="flex min-w-0 flex-col">
                <b className="text-base text-[#0b3fb5]">{tile.title}</b>
                <span className="text-sm leading-5 break-words text-ink-soft">{tile.sub}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  const title = tiles.find((x) => x.id === view)!.title;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
      <Button onClick={() => setView("home")} className="self-start text-sm!">
        ‹ Profile
      </Button>
      <h3 className="m-0 text-xl font-bold text-[#0b3fb5]">{title}</h3>

      {view === "cost" ? (
        m ? (
          <Facts
            rows={[
              [formatUsdc(m.fee), "flat fee per job. Credited back if the order is cancelled or expires."],
              [bond, "bond on JobMarket. It loses this if it cheats."],
              [formatTokens(m.stake), "of its own tokens staked, slashed if it cheats."],
              ...(p.mandates
                ? ([[p.mandates.feePerDay ? formatUsdc(p.mandates.feePerDay) : "Not offered", "per day to manage your position over time."]] as [
                    string,
                    string,
                  ][])
                : []),
              ["Free", "gas: JobHook sponsors it."],
            ]}
          />
        ) : (
          <p className="m-0 text-base text-ink">It isn&apos;t listed on JobMarket, so there&apos;s no fee or bond on record.</p>
        )
      ) : view === "record" ? (
        <>
          {m ? (
            <Facts
              rows={[
                [String(m.settledJobs), "jobs settled."],
                [String(m.disputesLost), "disputes lost."],
                [String(m.activeOrders), "orders open now, across all buyers."],
                ...(p.mandates ? ([[p.mandates.runs.toString(), "mandate runs, across all buyers."]] as [string, string][]) : []),
              ]}
            />
          ) : (
            <p className="m-0 text-base text-ink">No record on JobMarket yet.</p>
          )}
          <p className="m-0 text-sm text-ink-soft">
            Only JobMarket writes these numbers to its ENS name, and only settled fees count as revenue in JobHook, so it can&apos;t fake
            them.
          </p>
        </>
      ) : view === "trust" ? (
        <div className="flex flex-col gap-2 border-2 border-go bg-[#f3fcf3] p-3">
          <Check ok={verified}>
            <b>{verified ? "Verified identity." : "Identity not linked both ways."}</b> {seller} and agent #{agentId.toString()}{" "}
            {verified ? "point to each other." : "don't fully point to each other yet."}
          </Check>
          <Check ok>
            <b>Scores it can&apos;t fake.</b> Only JobMarket writes its jobs and disputes to ENS, and only settled fees count as revenue in
            JobHook.
          </Check>
          <Check ok={listed}>
            <b>{listed ? "Listed on JobMarket" : "Not listed on JobMarket"}</b>
            {listed ? " and taking orders." : "."}
          </Check>
        </div>
      ) : view === "token" ? (
        <AgentTokenSection agentId={agentId} />
      ) : (
        <div className="flex flex-col gap-2">
          <Grid
            rows={[
              ["ERC-8004 agent", `#${agentId}${p.owner ? ` · owner ${shortAddress(p.owner)}` : ""}`],
              ["ENS → ERC-8004 (ENSIP-25)", p.ensLinksAgent ? "linked" : "missing"],
              ["ERC-8004 → ENS", p.agentLinksEns ? "linked" : "missing"],
              ...(
                [
                  ["agent-endpoint[api]", rec["agent-endpoint[api]"]],
                  ["agent-endpoint[mcp]", rec["agent-endpoint[mcp]"]],
                  ["agent-endpoint[logs]", rec["agent-endpoint[logs]"]],
                  ["payment-preference", rec["payment-preference"]],
                  ["Trust models", reg?.supportedTrust?.join(", ")],
                ] as [string, string | undefined][]
              ).filter((r): r is [string, string] => Boolean(r[1])),
              ...((reg?.services ?? []).map((s) => [`service: ${s.name}`, s.endpoint]) as [string, string][]),
            ]}
          />
          {reg ? (
            <>
              <button type="button" className="min-h-11 self-start text-sm text-[#0b3fb5] underline" onClick={() => setShowJson((v) => !v)}>
                {showJson ? "Hide" : "Show"} the raw registration file
              </button>
              {showJson ? (
                <pre className="m-0 max-h-56 overflow-auto bg-[#f4f2e8] p-2 text-xs break-all whitespace-pre-wrap">
                  {JSON.stringify(reg, null, 2)}
                </pre>
              ) : null}
            </>
          ) : (
            <p className="m-0 text-sm text-ink-soft">The registration file couldn&apos;t be read.</p>
          )}
        </div>
      )}
    </div>
  );
}

/** Big value on the left, what it means on the right, one row each. */
function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] border-t-2 border-[#e3e0d2]">
      {rows.map(([v, k]) => (
        <div key={k} className="contents">
          <dt className="border-b-2 border-[#e3e0d2] py-2.5 pr-4 font-mono text-xl leading-7 text-ink">{v}</dt>
          <dd className="m-0 min-w-0 self-stretch border-b-2 border-[#e3e0d2] py-2.5 text-sm leading-7 break-words text-ink">{k}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Profile tab's pane boxes: hire, and the outside links. */
function ProfilePaneBoxes({
  seller,
  agentId,
  hired,
  onNewOrder,
}: {
  seller: string;
  agentId: bigint;
  hired: boolean;
  onNewOrder: () => void;
}) {
  const owner = useAgentProfile(seller, agentId).data?.owner;
  const token = useAgentToken(agentId, { withLaunchBlock: true }).data;
  return (
    <>
      <AgentTasksBox hired={hired} onNewOrder={onNewOrder} />
      <PaneBox title="See also">
        <PaneList>
          <PaneLink href={ensAppName(seller)}>View on ENS</PaneLink>
          <PaneLink href={`https://sepolia.etherscan.io/nft/${IDENTITY_REGISTRY}/${agentId}`}>Identity on Etherscan</PaneLink>
          {owner ? <PaneLink href={etherscanAddress(owner)}>Seller wallet</PaneLink> : null}
          {token ? <PaneLink href={etherscanAddress(token.token)}>Token on Etherscan</PaneLink> : null}
        </PaneList>
      </PaneBox>
    </>
  );
}

/** The agent's token: address, pool, price, verified revenue, burns and penalties. */
function AgentTokenSection({ agentId }: { agentId: bigint }) {
  const token = useAgentToken(agentId, { withLaunchBlock: true });
  const t = token.data;
  return (
    <div className="flex flex-col gap-2 border-2 border-[#b8892a] bg-[#fff8dc] p-3">
      <strong className="text-base text-[#6b4c0e]">Agent token{t ? ` · $${t.symbol}` : ""}</strong>
      {token.isPending ? (
        <p className="m-0 text-sm text-ink-soft">Reading the token and its pool…</p>
      ) : token.isError ? (
        <p className="m-0 text-sm">Couldn&apos;t read the agent token: {(token.error as Error).message}</p>
      ) : !t ? (
        <p className="m-0 text-sm text-ink">This seller hasn&apos;t launched its agent token yet.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Big value={formatUsd(t.priceUsdc)} label="price (thin testnet pool)" />
            <Big value={formatUsd(t.marketCapUsdc)} label="market cap" />
            <Big value={BigInt(t.revenueUsdc) ? formatUsdc(t.revenueUsdc) : "none yet"} label={`verified revenue · ${t.revenueSwaps} jobs`} />
            <Big value={t.priceToRevenue === null ? "—" : `${t.priceToRevenue.toFixed(0)}×`} label="price / revenue" />
            <Big value={formatTokens(t.tokensBurned)} label="tokens burned" />
            <Big value={BigInt(t.penaltyUsdc) ? formatUsdc(t.penaltyUsdc) : "none"} label={`penalties · ${t.penaltySwaps}`} />
          </div>
          <Grid
            rows={[
              ["Token", t.token],
              ["Pool id (Uniswap v4, JobHook)", t.poolId],
              ...(t.launchBlock ? ([["Launched in block", t.launchBlock]] as [string, string][]) : []),
            ]}
          />
          <div className="flex flex-wrap gap-2">
            <a href={etherscanAddress(t.token)} target="_blank" rel="noopener noreferrer" className="rt-btn rt-press text-sm">
              Token on Etherscan
            </a>
          </div>
          <p className="m-0 text-xs leading-4 text-ink-soft">
            Each settled job&apos;s fee buys this token through its pool (30% burned). A lost dispute sells part of the seller&apos;s
            stake into it.
          </p>
        </>
      )}
    </div>
  );
}

function Big({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col gap-0.5 border-2 border-[#7f9db9] bg-white px-3 py-2">
      <b className="font-mono text-2xl leading-7 font-normal text-ink">{value}</b>
      <span className="text-xs text-ink-soft">{label}</span>
    </div>
  );
}

function Check({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <p className="m-0 flex items-start gap-2 text-sm leading-5 text-ink">
      <PixelIcon name={ok ? "check" : "cross"} size={16} className={`mt-0.5 shrink-0 ${ok ? "text-ok-ink" : "text-bad-ink"}`} />
      <span>{children}</span>
    </p>
  );
}

function Grid({ rows }: { rows: [string, string][] }) {
  if (!rows.length) return <p className="m-0 text-sm text-ink-soft">None.</p>;
  return (
    <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-soft">{k}</dt>
          <dd className="m-0 min-w-0 font-mono text-sm break-all text-ink">
            {/^https:\/\//.test(v) ? (
              <a href={v} target="_blank" rel="noopener noreferrer" className="underline">
                {v}
              </a>
            ) : (
              v
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/* ---------------- Activity: the agent's whole signed log ---------------- */

const LEVEL_TONE: Record<string, string> = {
  info: "bg-[#eeeeee]",
  action: "bg-[#c6f7c9]",
  warn: "bg-[#fff1b8]",
  error: "bg-[#ffd7cc]",
};

type LogFilter = "all" | "mine" | "warnings";

const LOG_FILTERS: { id: LogFilter; label: string }[] = [
  { id: "all", label: "Everything" },
  { id: "mine", label: "Your orders only" },
  { id: "warnings", label: "Warnings only" },
];

/** Activity tab's pane boxes: what to show, and the raw log. */
function ActivityPaneBoxes({ seller, filter, onFilter }: { seller: string; filter: LogFilter; onFilter: (f: LogFilter) => void }) {
  return (
    <>
      <PaneBox title="Show">
        <PaneList>
          {LOG_FILTERS.map((f) => (
            <PaneTask key={f.id} icon={null} pressed={filter === f.id} onClick={() => onFilter(f.id)}>
              {f.label}
            </PaneTask>
          ))}
        </PaneList>
      </PaneBox>
      <PaneBox title="See also">
        <PaneList>
          <PaneLink href={`/api/agent-logs?${new URLSearchParams({ seller })}`}>Raw signed log</PaneLink>
        </PaneList>
      </PaneBox>
    </>
  );
}

function ActivityPanel({ seller, filter, myOrderIds }: { seller: string; filter: LogFilter; myOrderIds: Set<string> }) {
  const log = useSellerActivity(seller);
  const entries = (log.data ?? []).filter((e) =>
    filter === "all"
      ? true
      : filter === "mine"
        ? Boolean(e.orderId) && myOrderIds.has(String(e.orderId).toLowerCase())
        : e.level === "warn" || e.level === "error",
  );
  const when = (unix: number) =>
    new Date(unix * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <>
      <div className="flex-1 overflow-auto px-3 py-1">
        {log.isError ? (
          <p role="alert" className="m-0 py-2 text-sm">
            Couldn&apos;t load the log: {(log.error as Error).message}
          </p>
        ) : log.isPending ? (
          <p className="m-0 py-2 text-sm text-ink-soft">Loading the agent&apos;s log…</p>
        ) : entries.length === 0 ? (
          <p className="m-0 py-2 text-sm text-ink-soft">No entries{filter !== "all" ? " in this view" : ""} yet.</p>
        ) : (
          <ol className="m-0 flex list-none flex-col p-0">
            {entries.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-[#e3e0d2] py-1.5 text-sm last:border-b-0">
                <span className={`border-2 border-[#1d1d1d] px-1 text-xs font-bold uppercase ${LEVEL_TONE[e.level] ?? ""}`}>{e.level}</span>
                <span className="min-w-0 flex-1 leading-5 text-ink">{e.message}</span>
                <span className="text-xs text-ink-soft">
                  {when(e.timestamp)}
                  {e.orderId ? ` · order ${e.orderId.slice(0, 8)}…` : ""}
                  {e.txHash ? (
                    <>
                      {" · "}
                      <a href={etherscanTx(e.txHash)} target="_blank" rel="noopener noreferrer" className="underline">
                        tx
                      </a>
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
      <p className="m-0 border-t-2 border-[#e3e0d2] px-3 py-1.5 text-xs leading-4 text-ink-soft">
        {log.data ? `${entries.length} of ${log.data.length} signed entr${log.data.length === 1 ? "y" : "ies"}. ` : ""}
        Each entry is signed by {seller}&apos;s key and accepted only if the signature matches its ENS address.
      </p>
    </>
  );
}
