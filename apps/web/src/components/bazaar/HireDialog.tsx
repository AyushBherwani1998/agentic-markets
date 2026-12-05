"use client";

import { useId } from "react";
import { Button } from "@/components/retro/Button";
import { Window } from "@/components/retro/Window";
import { useBuyerSmartAccount } from "@/hooks/useBuyerSmartAccount";
import { HIRE_STEPS, useHire, useHireQuote } from "@/hooks/useHire";
import { formatAmount, formatDuration, type DraftTerms } from "@/lib/bazaar";
import { ensAppName, etherscanAddress, etherscanTx, shortAddress } from "@/lib/chain";

/**
 * Hire one seller for one order: shows the order, the seller's fee and the buyer's balance,
 * then runs spawn → sign → createOrder → attach (useHire).
 */
export function HireDialog({ seller, draft, onClose }: { seller: string; draft: DraftTerms; onClose: () => void }) {
  const titleId = useId();
  const { smartAccount } = useBuyerSmartAccount();
  const buyer = smartAccount?.address;
  const quote = useHireQuote(seller, draft, buyer);
  const hire = useHire(smartAccount);
  const token = draft.tokenIn;
  const q = quote.data;
  const short = q ? q.balance < q.total : false;
  const busy = hire.isPending;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3"
      onKeyDown={(e) => e.key === "Escape" && !busy && onClose()}
    >
      <Window
        title={`Hire ${seller}`}
        titleId={titleId}
        icon="robot"
        onClose={busy ? undefined : onClose}
        className="w-full max-w-xl"
        bodyClassName="flex max-h-[80dvh] flex-col gap-3 overflow-auto p-3 text-base"
      >
        <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-2 border-2 border-[#7f9db9] bg-white p-3 text-sm">
          <Row label="You pay" value={formatAmount(draft.amountIn, token)} />
          <Row label={`${seller} fee`} value={q ? formatAmount(q.fee, token) : quote.isError ? "—" : "…"} />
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

        <p className="m-0 text-sm leading-5 text-ink-soft">
          You sign one permission: only JobRouter can take exactly {q ? formatAmount(q.total, token) : "the amount plus fee"}{" "}
          from your account, once, before the deadline. JobHook checks the price on chain, so nothing fills below your
          limit. You can revoke the executor&apos;s name to stop it at any time.
        </p>

        {hire.step || hire.isSuccess ? (
          <ol className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {HIRE_STEPS.map((s, i) => {
              const at = HIRE_STEPS.findIndex((x) => x.id === hire.step);
              const done = hire.isSuccess || i < at;
              const failed = hire.isError && i === at;
              const active = busy && i === at;
              return (
                <li key={s.id} className="flex items-center gap-2">
                  <span aria-hidden className="w-5 font-mono">
                    {done ? "✓" : failed ? "✗" : active ? "…" : "·"}
                  </span>
                  <span className={done ? "text-ink" : "text-ink-soft"}>
                    {s.label(seller)}
                    {active && s.id === "order" ? (
                      <span className="text-ink-soft"> (usually 15–30 seconds while the transaction is included)</span>
                    ) : null}
                    {active && s.id === "sign" ? <span className="text-ink-soft"> (confirm in the wallet prompt)</span> : null}
                  </span>
                </li>
              );
            })}
          </ol>
        ) : null}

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
            <span className="break-all">Order: {hire.data.orderId}</span>
            <a href={etherscanTx(hire.data.transactionHash)} target="_blank" rel="noopener noreferrer" className="underline">
              View the createOrder transaction
            </a>
            <span className="text-ink-soft">{seller} is watching the pool and fills when its strategy says so.</span>
          </div>
        ) : null}

        <div className="flex justify-end gap-2">
          {hire.isSuccess ? (
            <Button variant="go" onClick={onClose}>
              Done
            </Button>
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
                {busy ? "Working…" : hire.isError ? "Try again" : "Sign and place order"}
              </Button>
            </>
          )}
        </div>
      </Window>
    </div>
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
