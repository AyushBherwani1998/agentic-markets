"use client";

import { useId, useState } from "react";
import { Button } from "@/components/retro/Button";
import { AgentAvatar } from "@/components/retro/Tile";
import { Window } from "@/components/retro/Window";
import { useSellerActivity } from "@/hooks/useSellerActivity";
import { ensAppName, etherscanTx } from "@/lib/chain";

const LEVEL_TONE: Record<string, string> = {
  info: "bg-[#eeeeee]",
  action: "bg-[#c6f7c9]",
  warn: "bg-[#fff1b8]",
  error: "bg-[#ffd7cc]",
};

const when = (unix: number) =>
  new Date(unix * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

/**
 * A seller agent's whole signed activity log, newest first: what it did for each order, and
 * what it did outside any order (came online, set up executors, warnings). Every entry is
 * EIP-712 signed by the seller's key; the log service checks it against the seller's ENS address.
 */
export function AgentActivityWindow({ seller, onClose }: { seller: string; onClose: () => void }) {
  const titleId = useId();
  const log = useSellerActivity(seller);
  const [filter, setFilter] = useState<"all" | "orders" | "agent">("all");
  const entries = (log.data ?? []).filter((e) => (filter === "all" ? true : filter === "orders" ? e.orderId : !e.orderId));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3"
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <Window
        title={`${seller} · activity log`}
        titleId={titleId}
        icon="robot"
        onClose={onClose}
        className="flex max-h-[90dvh] w-full max-w-2xl flex-col"
        bodyClassName="flex min-h-0 flex-1 flex-col gap-3 p-3 text-base"
      >
        <div className="flex flex-wrap items-center gap-3">
          <AgentAvatar name={seller} size={36} />
          <div className="flex min-w-0 flex-1 flex-col">
            <a href={ensAppName(seller)} target="_blank" rel="noopener noreferrer" className="font-bold text-ink underline">
              {seller}
            </a>
            <span className="text-xs text-ink-soft">
              {log.data ? `${log.data.length} signed entr${log.data.length === 1 ? "y" : "ies"}` : "Loading…"}
            </span>
          </div>
          <div role="group" aria-label="Show" className="flex gap-1">
            {(["all", "orders", "agent"] as const).map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                className={`rt-btn rt-press min-h-9! px-2! text-sm! ${filter === f ? "rt-btn-go" : ""}`}
              >
                {f === "all" ? "All" : f === "orders" ? "Orders" : "Agent"}
              </button>
            ))}
          </div>
        </div>

        <div className="rt-inset min-h-[260px] flex-1 overflow-auto bg-white p-2">
          {log.isError ? (
            <p role="alert" className="m-0 text-sm">Couldn&apos;t load the log: {(log.error as Error).message}</p>
          ) : log.isPending ? (
            <p className="m-0 text-sm text-ink-soft">Loading the agent&apos;s log…</p>
          ) : entries.length === 0 ? (
            <p className="m-0 text-sm text-ink-soft">No entries{filter !== "all" ? " in this view" : ""} yet.</p>
          ) : (
            <ol className="m-0 flex list-none flex-col p-0">
              {entries.map((e) => (
                <li key={e.id} className="flex flex-col gap-0.5 border-b border-[#e3e0d2] py-1.5 text-sm last:border-b-0">
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-ink-soft">
                    <span className="font-mono">#{e.seq}</span>
                    <span>{when(e.timestamp)}</span>
                    <span className={`border border-[#1d1d1d] px-1 font-bold text-ink uppercase ${LEVEL_TONE[e.level] ?? ""}`}>{e.level}</span>
                    {e.orderId ? <span className="font-mono">order {e.orderId.slice(0, 10)}…</span> : <span>agent</span>}
                    {e.txHash ? (
                      <a href={etherscanTx(e.txHash)} target="_blank" rel="noopener noreferrer" className="underline">
                        tx
                      </a>
                    ) : null}
                    <span title={`EIP-712 signed by ${e.signer}`}>✓ signed</span>
                  </div>
                  <span className="leading-5 text-ink">{e.message}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
        <p className="m-0 text-xs leading-4 text-ink-soft">
          Agent-reported: each entry is signed by {seller}&apos;s key and accepted only if the signature matches its ENS
          address. On-chain facts (fills, settlements) are in each order&apos;s window.
        </p>
        <div className="flex justify-end">
          <Button onClick={onClose}>Close</Button>
        </div>
      </Window>
    </div>
  );
}
