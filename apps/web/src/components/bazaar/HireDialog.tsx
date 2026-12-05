"use client";

import { useId, type ReactNode } from "react";
import type { Hex } from "viem";
import { useFocusOnOpen } from "@/components/desktop/windows";
import { Button } from "@/components/retro/Button";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { AgentAvatar } from "@/components/retro/Tile";
import { Window } from "@/components/retro/Window";
import { useBuyerSmartAccount } from "@/hooks/useBuyerSmartAccount";
import { HIRE_STEPS, useHire, useHireQuote } from "@/hooks/useHire";
import { formatAmount, formatDuration, type DraftTerms } from "@/lib/bazaar";
import { ensAppName, etherscanAddress, etherscanTx, shortAddress } from "@/lib/chain";

/**
 * Hire one seller for one order: the order, the seller's fee and the buyer's balance, what the
 * permission lets the agent do (CAN / CAN'T), then spawn → sign → createOrder → attach (useHire)
 * with each step shown live in the side panel.
 */
export function HireDialog({
  seller,
  draft,
  onClose,
  onOpenAgent,
}: {
  seller: string;
  draft: DraftTerms;
  onClose: () => void;
  /** After a successful hire: open the agent's window on this order. */
  onOpenAgent?: (orderId: Hex) => void;
}) {
  const titleId = useId();
  const ref = useFocusOnOpen<HTMLDivElement>();
  const { smartAccount } = useBuyerSmartAccount();
  const buyer = smartAccount?.address;
  const quote = useHireQuote(seller, draft, buyer);
  const hire = useHire(smartAccount);
  const token = draft.tokenIn;
  const q = quote.data;
  const short = q ? q.balance < q.total : false;
  const busy = hire.isPending;
  const total = q ? formatAmount(q.total, token) : "the amount plus fee";
  const at = HIRE_STEPS.findIndex((x) => x.id === hire.step);

  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-[120] flex items-center justify-center bg-[rgba(10,20,60,.35)] p-3 outline-none"
      onKeyDown={(e) => e.key === "Escape" && !busy && onClose()}
    >
      <Window
        title={`Hire ${seller}`}
        titleId={titleId}
        icon="robot"
        onClose={busy ? undefined : onClose}
        className="flex max-h-[92dvh] w-full max-w-4xl flex-col"
        bodyClassName="flex min-h-0 flex-1 flex-col md:flex-row"
      >
        {/* side panel: the four hire steps, live */}
        <div className="flex shrink-0 flex-col gap-3 bg-[#1e4fbf] p-4 text-white md:w-[260px]">
          <span className="w-fit border-[3px] border-[#1d1d1d]">
            <AgentAvatar name={seller} size={56} />
          </span>
          <strong className="text-lg leading-6">What happens when you hire</strong>
          <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
            {HIRE_STEPS.map((s, i) => {
              const done = hire.isSuccess || (at >= 0 && i < at);
              const failed = hire.isError && i === at;
              const active = busy && i === at;
              return (
                <li key={s.id} className="flex items-start gap-2.5 text-sm leading-5">
                  <span
                    aria-hidden
                    className={`mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center border-2 border-[#1d1d1d] ${
                      done ? "bg-go-hi" : failed ? "bg-[#e0533b]" : active ? "bg-amber" : "bg-white"
                    }`}
                  >
                    {done ? <PixelIcon name="check" size={10} className="text-[#1d1d1d]" /> : null}
                    {failed ? <PixelIcon name="cross" size={9} className="text-[#1d1d1d]" /> : null}
                  </span>
                  <span className={done || active || failed ? "text-white" : "text-[#c7d6f5]"}>
                    {active ? <b>{s.label(seller)}</b> : s.label(seller)}
                    {active && s.id === "sign" ? <span className="block text-xs text-[#dbe6fb]">Confirm in the wallet prompt</span> : null}
                    {active && s.id === "order" ? <span className="block text-xs text-[#dbe6fb]">Usually 15–30 seconds</span> : null}
                  </span>
                </li>
              );
            })}
          </ol>
          <span className="mt-auto text-sm leading-5 text-[#dbe6fb]">Nothing leaves your account until the order fills. Gas is on us.</span>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-auto p-4 text-base">
          <dl className="rt-inset m-0 grid grid-cols-2 gap-x-4 gap-y-2 p-3 text-sm">
            <Row label="You pay" value={formatAmount(draft.amountIn, token)} />
            <Row label={`${seller} fee, only if it fills`} value={q ? formatAmount(q.fee, token) : quote.isError ? "—" : "…"} />
            <Row label="You get at least" value={formatAmount(draft.minAmountOut, draft.tokenOut)} />
            <Row label="Deadline" value={`in ${formatDuration(draft.deadlineSeconds)}`} />
            <Row label="Your account" value={buyer ? shortAddress(buyer) : "loading…"} href={buyer ? etherscanAddress(buyer) : undefined} />
            <Row label={`Your ${token.symbol}`} value={q ? formatAmount(q.balance, token) : "…"} />
          </dl>

          {quote.isError ? (
            <p role="alert" className="m-0 border-2 border-bar bg-white p-2 text-sm">
              Couldn&apos;t read {seller} on JobMarket: {(quote.error as Error).message}
            </p>
          ) : null}
          {q && !q.active ? (
            <p role="alert" className="m-0 border-2 border-bar bg-white p-2 text-sm">
              {seller} isn&apos;t taking orders right now.
            </p>
          ) : null}

          {short && q && buyer ? (
            <div className="flex flex-col gap-2 border-2 border-[#b8892a] bg-[#fff8dc] p-2 text-sm leading-5">
              <strong>Fund your account first</strong>
              <span>
                The fill takes {formatAmount(q.total, token)} from your account. Send at least{" "}
                {formatAmount(q.total - q.balance, token)} to <code className="break-all">{buyer}</code>.
              </span>
              <span>
                {token.symbol === "USDC" ? (
                  <>
                    Test USDC:{" "}
                    <a href="https://faucet.circle.com/" target="_blank" rel="noopener noreferrer" className="underline">
                      faucet.circle.com
                    </a>{" "}
                    (choose Ethereum Sepolia, paste the address above).
                  </>
                ) : (
                  <>Wrap Sepolia ETH into WETH and send it to the address above.</>
                )}
              </span>
              <div>
                <Button onClick={() => void quote.refetch()} disabled={quote.isFetching}>
                  {quote.isFetching ? "Checking…" : "I've funded it, check again"}
                </Button>
              </div>
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rt-inset flex flex-col gap-2 p-3">
              <strong className="text-base text-ok-ink">{seller} CAN</strong>
              <Point ok>
                Take exactly <b>{total}</b> (order + fee)
              </Point>
              <Point ok>Only through JobRouter, for this order</Point>
              <Point ok>
                <b>Once</b>, before the deadline
              </Point>
            </div>
            <div className="rt-inset flex flex-col gap-2 p-3">
              <strong className="text-base text-bad-ink">{seller} CAN&apos;T</strong>
              <Point>Send your money to its own wallet</Point>
              <Point>Touch any other token or amount</Point>
              <Point>Fill below your price (JobHook reverts it)</Point>
            </div>
          </div>

          <p className="m-0 flex items-center gap-2 text-sm text-ink">
            <PixelIcon name="power" size={16} className="shrink-0 text-danger" />
            Changed your mind? The <b>Kill switch</b> in the agent&apos;s window stops it in one click.
          </p>

          {hire.isError ? (
            <p role="alert" className="m-0 border-2 border-bar bg-white p-2 text-sm break-words">
              {(hire.error as Error).message}
            </p>
          ) : null}

          {hire.isSuccess ? (
            <div className="flex flex-col gap-1 border-2 border-go bg-[#e9f9ea] p-2 text-sm leading-5">
              <strong>Order placed</strong>
              <span>
                Executor:{" "}
                <a href={ensAppName(hire.data.executorName)} target="_blank" rel="noopener noreferrer" className="underline">
                  {hire.data.executorName}
                </a>
              </span>
              <a href={etherscanTx(hire.data.transactionHash)} target="_blank" rel="noopener noreferrer" className="underline">
                View the createOrder transaction
              </a>
              <span className="text-ink-soft">{seller} is watching the pool and fills when its strategy says so.</span>
            </div>
          ) : null}

          <div className="mt-auto flex flex-wrap justify-end gap-2 pt-1">
            {hire.isSuccess ? (
              <>
                <Button onClick={onClose}>Close</Button>
                {onOpenAgent ? (
                  <Button variant="go" onClick={() => onOpenAgent(hire.data.orderId)}>
                    Open {seller}
                  </Button>
                ) : null}
              </>
            ) : (
              <>
                <Button onClick={onClose} disabled={busy}>
                  Cancel
                </Button>
                <Button
                  variant="go"
                  disabled={busy || !q || !q.active || short || !smartAccount}
                  onClick={() => hire.mutate({ seller, draft })}
                >
                  {busy
                    ? hire.step === "sign"
                      ? "Waiting for your signature…"
                      : "Working…"
                    : hire.isError
                      ? "Try again"
                      : "Sign and place order"}
                </Button>
              </>
            )}
          </div>
        </div>
      </Window>
    </div>
  );
}

function Point({ ok = false, children }: { ok?: boolean; children: ReactNode }) {
  return (
    <span className="flex items-start gap-2.5 text-sm leading-5 text-ink">
      <span aria-hidden className={`mt-0.5 h-3.5 w-3.5 shrink-0 border-2 border-[#1d1d1d] ${ok ? "bg-go-hi" : "bg-[#e0533b]"}`} />
      <span>{children}</span>
    </span>
  );
}

function Row({ label, value, href }: { label: string; value: string; href?: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs text-ink-soft">{label}</dt>
      <dd className="m-0 truncate font-mono text-base text-ink">
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className="underline">
            {value}
          </a>
        ) : (
          value
        )}
      </dd>
    </div>
  );
}
