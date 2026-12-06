"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { useDesktopWindows, useFocusOnOpen } from "@/components/desktop/windows";
import { Button } from "@/components/retro/Button";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { AgentAvatar } from "@/components/retro/Tile";
import { useBuyerSmartAccount } from "@/hooks/useBuyerSmartAccount";
import { useHireQuote } from "@/hooks/useHire";
import { formatAmount, formatDuration, type DraftTerms } from "@/lib/bazaar";
import { shortAddress } from "@/lib/chain";

type Page = "order" | "permission";
const PAGES: { id: Page; label: string }[] = [
  { id: "order", label: "Order" },
  { id: "permission", label: "Permission" },
];

/**
 * Hire one seller for one order, as a two-page wizard so each page asks one thing:
 * 1 Order (terms + account status), 2 Permission (one sentence, Details… for the rest).
 * "Sign & hire" hands the hire to the desktop and closes: it runs in the background with a
 * balloon showing its progress and result. Funding opens its own small dialog.
 */
export function HireDialog({
  seller,
  agentId,
  draft,
  onClose,
}: {
  seller: string;
  agentId: bigint;
  draft: DraftTerms;
  onClose: () => void;
}) {
  const titleId = useId();
  const ref = useFocusOnOpen<HTMLDivElement>();
  const { smartAccount } = useBuyerSmartAccount();
  const { startHire } = useDesktopWindows();
  const buyer = smartAccount?.address;
  const quote = useHireQuote(seller, draft, buyer);
  const [page, setPage] = useState<Page>("order");
  const [funding, setFunding] = useState(false);
  const token = draft.tokenIn;
  const q = quote.data;
  const short = q ? q.balance < q.total : false;
  const ready = Boolean(q && q.active && !short && smartAccount);
  // The deadline as a clock time, fixed when the dialog opens.
  const [deadlineAt] = useState(() => new Date(Date.now() + draft.deadlineSeconds * 1000));

  const hireInBackground = () => {
    startHire(seller, agentId, draft);
    onClose();
  };

  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-[120] flex items-center justify-center bg-[rgba(10,20,60,.35)] p-3 outline-none"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        if (funding) setFunding(false);
        else onClose();
      }}
    >
      <section className="rt-window flex max-h-[92dvh] w-full max-w-[600px] flex-col">
        <div className="rt-titlebar">
          <PixelIcon name="robot" size={18} className="text-amber" />
          <h2 className="m-0 flex-1 truncate text-lg font-semibold">Hire {seller}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rt-square rt-press rt-red h-7! w-7!">
            <PixelIcon name="close" size={12} />
          </button>
        </div>

        {/* wizard header: a title and one line */}
        <div className="flex items-center gap-4 border-b-2 border-[#c9c5b2] bg-white px-5 py-4">
          <div className="min-w-0 flex-1">
            <h3 id={titleId} className="m-0 text-xl text-ink">
              {page === "order" ? "Your order" : "Permission"}
            </h3>
            <p className="m-0 mt-1 pl-4 text-sm text-[#333]">
              {page === "order" ? "Check what you pay and what you get." : "This is what your signature allows. Nothing more."}
            </p>
          </div>
          <span className="border-2 border-[#1d1d1d]">
            <AgentAvatar name={seller} size={44} />
          </span>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto px-6 py-5 text-base text-ink">
          {page === "order" ? (
            <>
              <dl className="m-0 grid grid-cols-[150px_minmax(0,1fr)] gap-x-4 gap-y-3 leading-5">
                <dt className="text-[#333]">You pay:</dt>
                <dd className="m-0 font-bold">{formatAmount(draft.amountIn, token)}</dd>
                <dt className="text-[#333]">You get at least:</dt>
                <dd className="m-0 font-bold">{formatAmount(draft.minAmountOut, draft.tokenOut)}</dd>
                <dt className="text-[#333]">Deadline:</dt>
                <dd className="m-0">in {formatDuration(draft.deadlineSeconds)}</dd>
                <dt className="text-[#333]">Agent fee:</dt>
                <dd className="m-0">{q ? `${formatAmount(q.fee, token)}, only if it fills` : quote.isError ? "—" : "…"}</dd>
              </dl>

              <GroupBox label="Account status">
                <div className="flex items-start gap-2.5 border-2 border-[#7f9db9] bg-white px-3 py-2.5 text-sm leading-5">
                  <PixelIcon
                    name={quote.isError || (q && !q.active) || short ? "question" : "check"}
                    size={18}
                    className={`mt-0.5 shrink-0 ${short || quote.isError || (q && !q.active) ? "text-[#8a6412]" : "text-ok-ink"}`}
                  />
                  <span>
                    {quote.isError ? (
                      <>Couldn&apos;t read {seller} on JobMarket. Try again in a moment.</>
                    ) : !q ? (
                      <>Checking your balance…</>
                    ) : !q.active ? (
                      <>{seller} isn&apos;t taking orders right now.</>
                    ) : short ? (
                      <>
                        You have <b>{formatAmount(q.balance, token)}</b>. Add <b>{formatAmount(q.total - q.balance, token)}</b> to
                        continue.
                      </>
                    ) : (
                      <>
                        You have <b>{formatAmount(q.balance, token)}</b>. That&apos;s enough.
                      </>
                    )}
                  </span>
                </div>
                {short ? (
                  <div className="mt-2.5 flex justify-end">
                    <Button onClick={() => setFunding(true)}>Add funds…</Button>
                  </div>
                ) : null}
              </GroupBox>
            </>
          ) : (
            <PermissionPage seller={seller} total={q ? formatAmount(q.total, token) : "the amount plus fee"} deadlineAt={deadlineAt} />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t-2 border-[#c9c5b2] px-4 py-3">
          <span className="mr-auto hidden text-sm text-ink-soft sm:inline">
            {PAGES.map((p, i) => (
              <span key={p.id}>
                {i ? " › " : ""}
                {p.id === page ? <b className="text-[#0b3fb5]">{`${i + 1} ${p.label}`}</b> : `${i + 1} ${p.label}`}
              </span>
            ))}
          </span>
          <Button disabled={page === "order"} onClick={() => setPage("order")}>
            &lt; Back
          </Button>
          {page === "order" ? (
            <Button variant="go" disabled={!ready} title={ready ? undefined : "Add funds first"} onClick={() => setPage("permission")}>
              Next &gt;
            </Button>
          ) : (
            <Button variant="go" disabled={!ready} onClick={hireInBackground} title="Hires in the background; you can keep using the desktop">
              Sign &amp; hire
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
        </div>
        <div className="flex border-t-2 border-[#c9c5b2] text-xs text-[#333]">
          <span className="border-r-2 border-[#c9c5b2] px-3 py-1">Ethereum Sepolia</span>
          <span className="border-r-2 border-[#c9c5b2] px-3 py-1">Gas: free</span>
          <span className="truncate px-3 py-1">{q ? `${seller} · ${q.active ? "taking orders" : "not taking orders"}` : seller}</span>
        </div>
      </section>

      {funding && buyer && q ? (
        <AddFundsDialog
          buyer={buyer}
          need={formatAmount(q.total - q.balance > 0n ? q.total - q.balance : 0n, token)}
          tokenSymbol={token.symbol}
          funded={!short}
          checking={quote.isFetching}
          onCheck={quote.refetch}
          onClose={() => setFunding(false)}
        />
      ) : null}
    </div>
  );
}

function GroupBox({ label, children }: { label: string; children: ReactNode }) {
  return (
    <fieldset className="m-0 border-2 border-[#b9b5a2] px-4 pt-2 pb-3.5">
      <legend className="px-1.5 text-sm font-semibold text-[#0b3fb5]">{label}</legend>
      {children}
    </fieldset>
  );
}

function PermissionPage({ seller, total, deadlineAt }: { seller: string; total: string; deadlineAt: Date }) {
  const [details, setDetails] = useState(false);
  const when = deadlineAt.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
  return (
    <>
      <GroupBox label={`${seller} may`}>
        <p className="m-0 text-[17px] leading-6">
          Take <b>{total}</b> from your account, <b>once</b>, only to fill this order, before <b>{when}</b>.
        </p>
        <div className="mt-3 flex justify-end">
          <Button aria-expanded={details} onClick={() => setDetails((v) => !v)}>
            {details ? "Hide details" : "Details…"}
          </Button>
        </div>
      </GroupBox>
      {details ? (
        <div className="rt-inset flex flex-col gap-2 p-3">
          <strong className="text-sm text-bad-ink">It can&apos;t</strong>
          <Point>Send your money to its own wallet</Point>
          <Point>Touch any other token or amount</Point>
          <Point>Fill below your price: JobHook reverts it</Point>
          <span className="text-xs leading-4 text-ink-soft">
            Technically: an ERC-7710 delegation to JobRouter, one transfer of the exact amount, expiring at the deadline.
          </span>
        </div>
      ) : null}
      <p className="m-0 mt-auto flex items-center gap-2 text-sm text-[#444]">
        <PixelIcon name="power" size={16} className="shrink-0 text-danger" />
        You can stop it any time with the Kill switch.
      </p>
    </>
  );
}

/** Small child dialog, only when the buyer is short: where to send, how to get test USDC. */
function AddFundsDialog({
  buyer,
  need,
  tokenSymbol,
  funded,
  checking,
  onCheck,
  onClose,
}: {
  buyer: string;
  need: string;
  tokenSymbol: string;
  funded: boolean;
  checking: boolean;
  /** Stable (react-query's refetch), so the 15 s timer isn't reset on every render. */
  onCheck: () => unknown;
  onClose: () => void;
}) {
  const titleId = useId();
  const ref = useFocusOnOpen<HTMLElement>();
  const [copied, setCopied] = useState(false);
  // Check the balance every 15 s while this is open.
  useEffect(() => {
    if (funded) return;
    const t = setInterval(onCheck, 15_000);
    return () => clearInterval(t);
  }, [funded, onCheck]);

  return (
    <div className="fixed inset-0 z-[130] flex items-center justify-center p-3">
      <section ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} className="rt-window w-full max-w-[480px] outline-none">
        <div className="rt-titlebar">
          <h2 id={titleId} className="m-0 flex-1 text-lg font-semibold">
            Add funds
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rt-square rt-press rt-red h-7! w-7!">
            <PixelIcon name="close" size={12} />
          </button>
        </div>
        <div className="flex flex-col gap-5 px-5 py-4 text-base text-ink">
          <dl className="m-0 grid grid-cols-[90px_minmax(0,1fr)] items-center gap-x-3 gap-y-3">
            <dt className="text-[#333]">Send:</dt>
            <dd className="m-0">
              <b>{need}</b> or more
            </dd>
            <dt className="text-[#333]">Network:</dt>
            <dd className="m-0">Ethereum Sepolia</dd>
            <dt className="text-[#333]">To:</dt>
            <dd className="m-0 flex min-w-0 items-center gap-2">
              <span className="rt-inset min-w-0 flex-1 truncate px-2 py-1 font-mono text-xl" title={buyer}>
                {shortAddress(buyer as `0x${string}`)}
              </span>
              <Button
                onClick={() =>
                  void navigator.clipboard.writeText(buyer).then(
                    () => setCopied(true),
                    () => setCopied(false),
                  )
                }
              >
                {copied ? "Copied" : "Copy"}
              </Button>
            </dd>
          </dl>
          {tokenSymbol === "USDC" ? (
            <GroupBox label="Need test USDC?">
              <p className="m-0 text-sm leading-5">Circle gives free test USDC. Pick Ethereum Sepolia and paste your address.</p>
              <div className="mt-2.5 flex justify-end">
                <a href="https://faucet.circle.com/" target="_blank" rel="noopener noreferrer" className="rt-btn rt-press">
                  Open faucet…
                </a>
              </div>
            </GroupBox>
          ) : (
            <p className="m-0 text-sm leading-5">Wrap Sepolia ETH into WETH and send it to the address above.</p>
          )}
          <p role="status" className="m-0 flex items-center gap-2 text-sm text-[#444]">
            {funded ? (
              <>
                <PixelIcon name="check" size={16} className="text-ok-ink" /> Funds arrived. You can continue.
              </>
            ) : checking ? (
              "Checking your balance…"
            ) : (
              `Waiting for ${need}… checks every 15 seconds.`
            )}
          </p>
        </div>
        <div className="flex justify-end gap-2 border-t-2 border-[#c9c5b2] px-4 py-3">
          {funded ? (
            <Button variant="go" onClick={onClose}>
              OK
            </Button>
          ) : (
            <>
              <Button onClick={() => void onCheck()} disabled={checking}>
                Check now
              </Button>
              <Button onClick={onClose}>Close</Button>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

function Point({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-start gap-2.5 text-sm leading-5 text-ink">
      <span aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 border-2 border-[#1d1d1d] bg-[#e0533b]" />
      <span>{children}</span>
    </span>
  );
}
