"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/retro/Button";
import { AgentAvatar } from "@/components/retro/Tile";
import { Window } from "@/components/retro/Window";
import { useExecutorState, useOrderActions, useOrderTimeline } from "@/hooks/useOrderActivity";
import { formatAmount } from "@/lib/bazaar";
import { ensAppName, etherscanAddress, etherscanTx, shortAddress } from "@/lib/chain";
import type { TimelineItem } from "@/lib/jobhook/activity";
import type { OrderView } from "@/lib/jobhook/orders";
import type { BuyerSmartAccount } from "@/lib/smart-account";

/** What each buyer action says while it's in flight and once it landed. */
const ACTION_TEXT = {
  cancel: { pending: "Cancelling the order…", done: "Order cancelled. The agent can't fill it." },
  settle: { pending: "Settling: releasing the fee to the seller…", done: "Settled: the fee went to the seller." },
  revoke: { pending: "Revoking the executor's ENS name…", done: "Executor revoked: every order with this seller stops filling." },
} as const;

const time = (unix: number) =>
  unix ? new Date(unix * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

/**
 * One order's activity: the agent's signed messages and JobMarket's on-chain events in one
 * chat-style timeline, with the buyer's actions (cancel, settle, revoke the executor).
 */
export function OrderWindow({
  order,
  buyerLabel,
  smartAccount,
  onClose,
}: {
  order: OrderView;
  buyerLabel?: string;
  smartAccount?: BuyerSmartAccount;
  onClose: () => void;
}) {
  const titleId = useId();
  const timeline = useOrderTimeline(order);
  const executor = useExecutorState(order, buyerLabel);
  const actions = useOrderActions(smartAccount, order);
  const bottom = useRef<HTMLDivElement>(null);
  const count = timeline.items.length;
  // Block body on purpose: scrollIntoView returns a Promise in current browsers, and an
  // effect that returns a non-function makes React call it as a cleanup and crash.
  useEffect(() => {
    void bottom.current?.scrollIntoView({ block: "end" });
  }, [count]);

  const now = useNowSeconds();
  const canCancel = order.status === "Open";
  const canSettle = order.status === "Filled" && now >= order.challengeEnds;
  const ex = executor.data;
  const canRevoke = Boolean(ex?.live) && (order.status === "Open" || order.status === "Filled");
  const busy = actions.isPending;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3"
      onKeyDown={(e) => e.key === "Escape" && !busy && onClose()}
    >
      <Window
        title={`${order.seller} · order ${order.orderId.slice(0, 10)}…`}
        titleId={titleId}
        icon="robot"
        onClose={busy ? undefined : onClose}
        className="flex max-h-[90dvh] w-full max-w-2xl flex-col"
        bodyClassName="flex min-h-0 flex-1 flex-col gap-3 p-3 text-base"
      >
        {/* order summary */}
        <div className="flex items-center gap-3 border-2 border-[#7f9db9] bg-white p-2 text-sm">
          <AgentAvatar name={order.seller} size={40} />
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
            <Field label="Order" value={`${formatAmount(order.amountIn, order.tokenIn)} → ≥ ${formatAmount(order.minAmountOut, order.tokenOut)}`} />
            <Field label="Status" value={order.status} />
            <Field label="Deadline" value={time(order.deadline)} />
            <Field label="Fee" value={formatAmount(order.fee, order.tokenIn)} />
            <Field
              label="Executor"
              value={ex?.name ?? shortAddress(order.executor)}
              href={ex?.name ? ensAppName(ex.name) : etherscanAddress(order.executor)}
            />
            <Field label="Kill switch" value={!ex ? "…" : ex.live ? "Executor live" : "Revoked: fills stop"} />
          </div>
        </div>

        {/* timeline */}
        <div className="rt-inset min-h-[240px] flex-1 overflow-auto bg-white p-3" aria-live="polite">
          {timeline.isPending ? (
            <p className="m-0 text-sm text-ink-soft">Loading the order&apos;s history…</p>
          ) : count === 0 ? (
            <p className="m-0 text-sm text-ink-soft">No activity yet.</p>
          ) : (
            <ol className="m-0 flex list-none flex-col gap-2 p-0">
              {timeline.items.map((item, i) => (
                <TimelineRow key={`${item.source}-${i}`} item={item} />
              ))}
            </ol>
          )}
          {timeline.isError ? <p className="m-0 mt-2 text-xs text-ink-soft">Couldn&apos;t read on-chain events; retrying.</p> : null}
          <div ref={bottom} />
        </div>
        <p className="m-0 text-xs leading-4 text-ink-soft">
          Agent messages are EIP-712 signed by {order.seller}&apos;s key and checked against its ENS address. On-chain lines are
          JobMarket events.
        </p>

        {busy && actions.variables ? (
          <p role="status" className="m-0 border-2 border-[#7f9db9] bg-white p-2 text-sm">
            {ACTION_TEXT[actions.variables.kind].pending}{" "}
            <span className="text-ink-soft">(usually 15–30 seconds while the transaction is included)</span>
          </p>
        ) : null}
        {actions.isSuccess && actions.variables ? (
          <p role="status" className="m-0 border-2 border-go bg-[#e9f9ea] p-2 text-sm">
            {ACTION_TEXT[actions.variables.kind].done}{" "}
            <a href={etherscanTx(actions.data.transactionHash)} target="_blank" rel="noopener noreferrer" className="underline">
              tx
            </a>
          </p>
        ) : null}
        {actions.isError ? (
          <p role="alert" className="m-0 border-2 border-bar bg-white p-2 text-sm break-words">
            {(actions.error as Error).message}
          </p>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2">
          {canRevoke && ex ? (
            <Button
              disabled={busy}
              title="Unregister the executor's ENS name. Every order with this seller stops filling."
              onClick={() => {
                if (window.confirm(`Revoke ${ex.name ?? "the executor"}? Every order you have with ${order.seller} stops filling.`)) {
                  actions.mutate({ kind: "revoke", registry: ex.registry });
                }
              }}
            >
              Revoke executor
            </Button>
          ) : null}
          {canCancel ? (
            <Button disabled={busy} onClick={() => actions.mutate({ kind: "cancel" })}>
              Cancel order
            </Button>
          ) : null}
          {canSettle ? (
            <Button variant="go" disabled={busy} onClick={() => actions.mutate({ kind: "settle" })}>
              Settle
            </Button>
          ) : null}
          <Button onClick={onClose} disabled={busy}>
            Close
          </Button>
        </div>
      </Window>
    </div>
  );
}

/** Unix seconds, ticking every 15 s (keeps render pure). */
function useNowSeconds() {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 15_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function TimelineRow({ item }: { item: TimelineItem }) {
  if (item.source === "chain") {
    return (
      <li className="flex justify-center">
        <span className="max-w-[90%] border-2 border-[#c9c5b2] bg-[#f4f2e8] px-2 py-1 text-center text-xs leading-5 text-ink">
          <strong className="mr-1">On-chain</strong>
          {item.text}{" "}
          <a href={etherscanTx(item.txHash)} target="_blank" rel="noopener noreferrer" className="underline">
            tx
          </a>
          <span className="ml-1 text-ink-soft">{time(item.timestamp)}</span>
        </span>
      </li>
    );
  }
  const tone = item.level === "error" ? "border-bar" : item.level === "warn" ? "border-[#b8892a]" : "border-[#7f9db9]";
  return (
    <li className="flex items-end gap-2">
      <AgentAvatar name={item.seller} size={28} />
      <div className={`max-w-[85%] border-2 ${tone} bg-[#dbe6fb] px-2 py-1 text-sm leading-5`}>
        <div className="text-ink">{item.text}</div>
        <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-ink-soft">
          <span>{time(item.timestamp)}</span>
          <span title="EIP-712 signed by the seller's key">✓ signed</span>
          {item.txHash ? (
            <a href={etherscanTx(item.txHash)} target="_blank" rel="noopener noreferrer" className="underline">
              tx
            </a>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function Field({ label, value, href }: { label: string; value: string; href?: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="text-xs text-ink-soft">{label}</span>
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className="truncate font-mono text-ink underline">
          {value}
        </a>
      ) : (
        <span className="truncate font-mono text-ink">{value}</span>
      )}
    </div>
  );
}
