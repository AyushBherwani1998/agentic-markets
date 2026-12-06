"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { formatUnits, type Hex } from "viem";
import { useFocusOnOpen } from "@/components/desktop/windows";
import { Button } from "@/components/retro/Button";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { AgentAvatar } from "@/components/retro/AgentAvatar";
import { useBuyerSmartAccount } from "@/hooks/useBuyerSmartAccount";
import {
  HIRE_STEPS,
  MANDATE_HIRE_STEPS,
  useHire,
  useHireMandate,
  useHireQuote,
  useMandateQuote,
  useMandateSpawn,
  useSpawn,
  type Shortfall,
  type Spawned,
} from "@/hooks/useHire";
import { formatAmount, formatDuration, formatUsdc, TOKENS, type DraftTerms } from "@/lib/bazaar";
import { ensAppName, etherscanTx, shortAddress } from "@/lib/chain";
import { mandatesDeployed } from "@/lib/jobhook/contracts";
import { DEFAULT_MANDATE_DURATION, DEFAULT_MANDATE_INTERVAL, defaultMaxLoss, parseMandateForm } from "@/lib/jobhook/mandates";
import { MandateForm, MandatePermissionPage, ModeChooser, type HireMode, type MandateFormState } from "./MandateHire";

type Page = "order" | "permission" | "hire";
const PAGES: { id: Page; label: string }[] = [
  { id: "order", label: "Order" },
  { id: "permission", label: "Permission" },
  { id: "hire", label: "Hire" },
];

/** What the progress line says for each hire step while it runs. */
const NOW: Record<string, (seller: string) => string> = {
  spawn: (s) => `${s} is setting up your executor…`,
  sign: () => "Waiting for your signature…",
  order: () => "Placing your order on JobMarket…",
  mandate: () => "Creating your mandate on JobMandates…",
  attach: (s) => `Handing it to ${s}…`,
};

const usdcInput = (units: bigint) => formatUnits(units, TOKENS.USDC.decimals);

/**
 * Hire one seller, as a three-page wizard so each page asks one thing:
 * 1 Order (terms + account status), 2 Permission (one sentence, Details… for the rest),
 * 3 Hire (a progress bar and the step happening now). Funding opens its own small dialog.
 * For a yield request the buyer picks a one-time deposit (a JobMarket order) or managing the
 * position over time (a JobMandates mandate, when the seller lists a price per day).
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
  /** After a successful hire: open the agent's window on this order or mandate. */
  onOpenAgent?: (target: { orderId?: Hex; mandateId?: Hex }) => void;
}) {
  const titleId = useId();
  const ref = useFocusOnOpen<HTMLDivElement>();
  const { smartAccount } = useBuyerSmartAccount();
  const buyer = smartAccount?.address;
  const canManage = draft.outcome === 1 && mandatesDeployed();
  const [mode, setMode] = useState<HireMode>("order");
  const [form, setForm] = useState<MandateFormState>(() => ({
    amount: usdcInput(draft.amountIn),
    maxLoss: usdcInput(defaultMaxLoss(draft.amountIn)),
    lossEdited: false,
    durationSeconds: DEFAULT_MANDATE_DURATION,
    intervalSeconds: DEFAULT_MANDATE_INTERVAL,
  }));
  const parsed = parseMandateForm(form);
  const mandateDraft = parsed.draft;
  const managing = canManage && mode === "mandate";

  const quote = useHireQuote(seller, draft, buyer);
  const mandateQuote = useMandateQuote(seller, mandateDraft, buyer, canManage);
  const spawn = useSpawn();
  const mandateSpawn = useMandateSpawn();
  const hire = useHire(smartAccount);
  const hireMandate = useHireMandate(smartAccount);
  const [page, setPage] = useState<Page>("order");
  const [funding, setFunding] = useState(false);
  const token = draft.tokenIn;
  const q = quote.data;
  const mq = mandateQuote.data;
  const shortfalls = (managing ? mq?.shortfalls : q?.shortfalls) ?? [];
  const short = shortfalls.length > 0;
  const busy = hire.isPending || spawn.isPending || hireMandate.isPending || mandateSpawn.isPending;
  const activeQuote = managing ? mq : q;
  const ready = managing
    ? Boolean(mq && mq.active && mq.feePerDay > 0n && mandateDraft && !short && smartAccount)
    : Boolean(q && q.active && !short && smartAccount);
  const spawned = spawn.data;
  const mSpawned = mandateSpawn.data;
  const haveSpawned = managing ? Boolean(mSpawned) : Boolean(spawned);
  const run = managing ? hireMandate : hire;
  const spawnState = managing ? mandateSpawn : spawn;
  const quoteState = managing ? mandateQuote : quote;

  const updateForm = (patch: Partial<MandateFormState>) =>
    setForm((f) => {
      const next = { ...f, ...patch };
      // The loss budget follows 0.5% of the amount until the buyer types their own.
      if (patch.amount !== undefined && !next.lossEdited) {
        const p = parseMandateForm({ ...next, maxLoss: "0" });
        if (p.draft) next.maxLoss = usdcInput(defaultMaxLoss(p.draft.cap));
      }
      return next;
    });

  // Leaving the order page: the agent sets up (or reuses) the executor, so the permission page can name it.
  const toPermission = () => {
    if (!buyer) return;
    if (managing) mandateSpawn.mutate({ seller, buyer }, { onSuccess: () => setPage("permission") });
    else spawn.mutate({ seller, buyer, draft }, { onSuccess: () => setPage("permission") });
  };
  const startHire = () => {
    if (managing) {
      if (!mSpawned || !mandateDraft) return;
      setPage("hire");
      hireMandate.mutate({ seller, spawned: mSpawned, draft: mandateDraft });
      return;
    }
    if (!spawned) return;
    setPage("hire");
    hire.mutate({ seller, spawned });
  };
  const openAgent = () => {
    if (!onOpenAgent) return;
    if (managing && hireMandate.data) onOpenAgent({ mandateId: hireMandate.data.mandateId });
    else if (hire.data) onOpenAgent({ orderId: hire.data.orderId });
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
        if (e.key !== "Escape" || busy) return;
        e.stopPropagation();
        if (funding) setFunding(false);
        else onClose();
      }}
    >
      <section className="rt-window flex max-h-[92dvh] w-full max-w-[600px] flex-col">
        <div className="rt-titlebar">
          <PixelIcon name="robot" size={18} className="text-amber" />
          <h2 className="m-0 flex-1 truncate text-lg font-semibold">Hire {seller}</h2>
          {!busy ? (
            <button type="button" onClick={onClose} aria-label="Close" className="rt-square rt-press rt-red h-7! w-7!">
              <PixelIcon name="close" size={12} />
            </button>
          ) : null}
        </div>

        {/* wizard header: a title and one line */}
        <div className="flex items-center gap-4 border-b-2 border-[#c9c5b2] bg-white px-5 py-4">
          <div className="min-w-0 flex-1">
            <h3 id={titleId} className="m-0 text-xl text-ink">
              {page === "order"
                ? managing
                  ? "Your mandate"
                  : "Your order"
                : page === "permission"
                  ? "Permission"
                  : run.isSuccess
                    ? `${seller} is hired`
                    : `Hiring ${seller}`}
            </h3>
            <p className="m-0 mt-1 pl-4 text-sm text-[#333]">
              {page === "order"
                ? managing
                  ? "Pick how much it manages, for how long, and the most it may lose."
                  : "Check what you pay and what you get."
                : page === "permission"
                  ? "This is what your signature allows. Nothing more."
                  : run.isSuccess
                    ? managing
                      ? "It's managing your USDC: it deposits in the best vault and moves it when a better one appears."
                      : draft.outcome === 1
                        ? "It's picking the best vault for your deposit."
                        : "It's watching the venues and fills when the price is right."
                    : "This takes about 30 seconds."}
            </p>
          </div>
          <span className="border-2 border-[#1d1d1d]">
            <AgentAvatar name={seller} size={44} />
          </span>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto px-6 py-5 text-base text-ink">
          {page === "order" ? (
            <>
              {canManage ? (
                <ModeChooser
                  mode={mode}
                  onChange={setMode}
                  seller={seller}
                  feePerDay={mq?.feePerDay}
                  checking={mandateQuote.isPending && Boolean(buyer)}
                />
              ) : null}
              {managing ? (
                <MandateForm
                  form={form}
                  onChange={updateForm}
                  draft={mandateDraft}
                  error={parsed.error}
                  fee={mq && mandateDraft ? mq.fee : undefined}
                  feePerDay={mq?.feePerDay}
                />
              ) : (
                <dl className="m-0 grid grid-cols-[150px_minmax(0,1fr)] gap-x-4 gap-y-3 leading-5">
                  <dt className="text-[#333]">You pay:</dt>
                  <dd className="m-0 font-bold">{formatAmount(draft.amountIn, token)}</dd>
                  <dt className="text-[#333]">{draft.outcome === 1 ? "Vault value at least:" : "You get at least:"}</dt>
                  <dd className="m-0 font-bold">{formatAmount(draft.minAmountOut, draft.tokenOut)}</dd>
                  <dt className="text-[#333]">Deadline:</dt>
                  <dd className="m-0">in {formatDuration(draft.deadlineSeconds)}</dd>
                  <dt className="text-[#333]">Agent fee:</dt>
                  <dd className="m-0">
                    {q ? `${formatUsdc(q.fee)} flat, held until the job settles; refunded if it never runs` : quote.isError ? "—" : "…"}
                  </dd>
                </dl>
              )}

              <GroupBox label="Account status">
                <div className="flex items-start gap-2.5 border-2 border-[#7f9db9] bg-white px-3 py-2.5 text-sm leading-5">
                  <PixelIcon
                    name={quoteState.isError || (activeQuote && !activeQuote.active) || short ? "question" : "check"}
                    size={18}
                    className={`mt-0.5 shrink-0 ${short || quoteState.isError || (activeQuote && !activeQuote.active) ? "text-[#8a6412]" : "text-ok-ink"}`}
                  />
                  <span>
                    {quoteState.isError ? (
                      <>Couldn&apos;t read {seller} on chain: {(quoteState.error as Error).message}</>
                    ) : !activeQuote ? (
                      <>Checking your balance…</>
                    ) : !activeQuote.active ? (
                      <>{seller} isn&apos;t taking orders right now.</>
                    ) : short ? (
                      shortfalls.map((f) => (
                        <span key={f.token.symbol} className="block">
                          You have <b>{formatAmount(f.have, f.token)}</b>. Add <b>{formatAmount(f.need - f.have, f.token)}</b> to continue
                          {managing
                            ? " (the amount to manage plus the prepaid fee)"
                            : f.token.symbol === "USDC" && f.token !== token
                              ? " (the fee is paid in USDC)"
                              : ""}
                          .
                        </span>
                      ))
                    ) : managing && mq ? (
                      <>
                        You have <b>{formatUsdc(mq.balance)}</b>. That&apos;s enough to manage the amount and prepay the fee.
                      </>
                    ) : q ? (
                      <>
                        You have <b>{formatAmount(q.balance, token)}</b>
                        {token.symbol !== "USDC" ? <> and <b>{formatUsdc(q.usdcBalance)}</b> for the fee</> : null}. That&apos;s enough.
                      </>
                    ) : null}
                  </span>
                </div>
                {short ? (
                  <div className="mt-2.5 flex justify-end">
                    <Button onClick={() => setFunding(true)}>Add funds…</Button>
                  </div>
                ) : null}
              </GroupBox>
              {spawnState.isPending ? (
                <p role="status" className="m-0 text-sm text-ink-soft">
                  {seller} is setting up your executor (its own ENS name). This can take a few blocks…
                </p>
              ) : spawnState.isError ? (
                <p role="alert" className="m-0 border-2 border-bar bg-white p-2 text-sm break-words">
                  {(spawnState.error as Error).message}
                </p>
              ) : null}
            </>
          ) : page === "permission" && managing && mSpawned && mandateDraft ? (
            <MandatePermissionPage seller={seller} draft={mandateDraft} spawned={mSpawned} fee={mq?.fee} />
          ) : page === "permission" && !managing && spawned ? (
            <PermissionPage seller={seller} draft={draft} spawned={spawned} />
          ) : (
            <HirePage
              seller={seller}
              steps={managing ? MANDATE_HIRE_STEPS : HIRE_STEPS}
              run={run}
              doneText={managing ? "Done. Your mandate is on JobMandates." : "Done. Your order is on JobMarket."}
              result={run.data}
            />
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
          {page === "hire" ? (
            run.isSuccess ? (
              <>
                <Button onClick={onClose}>Close</Button>
                {onOpenAgent ? (
                  <Button variant="go" onClick={openAgent}>
                    Open {seller}
                  </Button>
                ) : null}
              </>
            ) : (
              <>
                <Button disabled={busy} onClick={() => setPage("permission")}>
                  &lt; Back
                </Button>
                <Button variant="go" disabled={busy || !ready} onClick={startHire}>
                  {busy ? "Working…" : "Try again"}
                </Button>
              </>
            )
          ) : (
            <>
              <Button disabled={page === "order" || busy} onClick={() => setPage("order")}>
                &lt; Back
              </Button>
              {page === "order" ? (
                <Button
                  variant="go"
                  disabled={!ready || busy}
                  title={ready ? undefined : short ? "Add funds first" : undefined}
                  onClick={haveSpawned ? () => setPage("permission") : toPermission}
                >
                  {spawnState.isPending ? "Setting up…" : "Next >"}
                </Button>
              ) : (
                <Button variant="go" disabled={!ready || !haveSpawned} onClick={startHire}>
                  Sign &amp; hire &gt;
                </Button>
              )}
              <Button onClick={onClose} disabled={busy}>
                Cancel
              </Button>
            </>
          )}
        </div>
        <div className="flex border-t-2 border-[#c9c5b2] text-xs text-[#333]">
          <span className="border-r-2 border-[#c9c5b2] px-3 py-1">Ethereum Sepolia</span>
          <span className="border-r-2 border-[#c9c5b2] px-3 py-1">Gas: free</span>
          <span className="truncate px-3 py-1">
            {activeQuote ? `${seller} · ${activeQuote.active ? "taking orders" : "not taking orders"}` : seller}
          </span>
        </div>
      </section>

      {funding && buyer && activeQuote ? (
        <AddFundsDialog
          buyer={buyer}
          need={shortfalls.map((f: Shortfall) => formatAmount(f.need - f.have, f.token)).join(" and ") || "nothing more"}
          tokenSymbol={shortfalls.some((f) => f.token.symbol === "USDC") ? "USDC" : token.symbol}
          funded={!short}
          checking={quoteState.isFetching}
          onCheck={quoteState.refetch}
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

function PermissionPage({ seller, draft, spawned }: { seller: string; draft: DraftTerms; spawned: Spawned }) {
  const [details, setDetails] = useState(false);
  const deadlineAt = new Date(Number(spawned.terms.deadline) * 1000);
  const when = deadlineAt.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const spend = formatAmount(draft.amountIn, draft.tokenIn);
  const floor = formatAmount(draft.minAmountOut, draft.tokenOut);
  const executor = spawned.name;
  return (
    <>
      <GroupBox label="Your executor">
        <p className="m-0 text-[17px] leading-6">
          <a href={ensAppName(executor)} target="_blank" rel="noopener noreferrer" className="font-mono underline">
            {executor}
          </a>{" "}
          works for you on behalf of {seller}. Your signature lets it:
        </p>
        <ul className="m-0 mt-2 flex list-none flex-col gap-1.5 p-0 text-[17px] leading-6">
          <Allow>
            spend <b>at most {spend}</b> from your account
          </Allow>
          <Allow>
            {draft.outcome === 1 ? (
              <>
                and must leave you vault shares worth <b>at least {floor}</b>
              </>
            ) : (
              <>
                and must deliver <b>at least {floor}</b> to you
              </>
            )}
          </Allow>
          <Allow>
            before <b>{when}</b>, <b>once</b>
          </Allow>
          <Allow>
            only by <b className="font-mono">{executor}</b>
          </Allow>
        </ul>
        <p className="m-0 mt-2 text-sm text-[#444]">
          The {formatUsdc(spawned.fee)} fee is held by JobMarket and paid only after the job is done and the challenge window ends.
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
          <Point>Move more than {spend} out of your account, or touch any other token</Point>
          <Point>{draft.outcome === 1 ? `Leave your vault value under ${floor}` : `Deliver less than ${floor}`}: the whole job reverts</Point>
          <Point>Send your ETH. It may call any contract, but the result is checked before anything counts</Point>
          <Point>Act after the deadline, a second time, or after you revoke the executor</Point>
          <span className="text-xs leading-4 text-ink-soft">
            Technically: a MetaMask delegation (ERC-7710) to {spawned.executor.slice(0, 10)}… with caveats JobMarketEnforcer,
            ERC20BalanceChange (spend ≤ {spend}){draft.outcome === 0 ? `, ${draft.tokenOut.symbol === "ETH" ? "NativeBalanceChange" : "ERC20BalanceChange"} (receive ≥ ${floor})` : ""},
            Timestamp, LimitedCalls(1) and Redeemer.
          </span>
        </div>
      ) : null}
      <p className="m-0 mt-auto flex items-center gap-2 text-sm text-[#444]">
        <PixelIcon name="power" size={16} className="shrink-0 text-danger" />
        You can revoke it any time with the Kill switch.
      </p>
    </>
  );
}

function Allow({ children }: { children: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5">
      <PixelIcon name="check" size={16} className="mt-1 shrink-0 text-ok-ink" />
      <span>{children}</span>
    </li>
  );
}

type HireRun = {
  step: string | null;
  isSuccess: boolean;
  isError: boolean;
  isPending: boolean;
  error: unknown;
};

function HirePage({
  seller,
  steps,
  run,
  doneText,
  result,
}: {
  seller: string;
  steps: { id: string; label: (seller: string) => string }[];
  run: HireRun;
  doneText: string;
  result?: { executorName: string; transactionHash: Hex };
}) {
  const [details, setDetails] = useState(false);
  const at = steps.findIndex((s) => s.id === run.step);
  const doneCount = run.isSuccess ? steps.length : Math.max(0, at);
  const blocks = 24;
  // Half a step's worth of blocks for the step in progress.
  const filled = run.isSuccess ? blocks : at < 0 ? 0 : Math.round((blocks * (at + 0.5)) / steps.length);
  return (
    <>
      <p role="status" className="m-0 text-lg">
        {run.isSuccess ? doneText : run.isError ? "Hiring stopped." : run.step ? NOW[run.step](seller) : "Starting…"}
      </p>
      <div
        role="progressbar"
        aria-label="Hiring progress"
        aria-valuemin={0}
        aria-valuemax={steps.length}
        aria-valuenow={doneCount}
        className="flex h-[30px] gap-[3px] border-2 border-[#7f9db9] bg-white p-[3px]"
      >
        {Array.from({ length: filled }, (_, i) => (
          <i key={i} className={`block h-full w-[14px] ${run.isError ? "bg-[#c0392b]" : "bg-go"}`} />
        ))}
      </div>
      <span className="text-sm text-ink-soft">
        {run.isSuccess ? `All ${steps.length} steps done` : `Step ${Math.min(doneCount + 1, steps.length)} of ${steps.length}`}
        {run.step === "sign" && !run.isError ? " · confirm in the wallet prompt" : ""}
      </span>

      {run.isError ? (
        <p role="alert" className="m-0 border-2 border-bar bg-white p-2 text-sm break-words">
          {(run.error as Error).message}
        </p>
      ) : null}

      {run.isSuccess && result ? (
        <p className="m-0 text-sm leading-5">
          Your executor is{" "}
          <a href={ensAppName(result.executorName)} target="_blank" rel="noopener noreferrer" className="underline">
            {result.executorName}
          </a>
          .{" "}
          <a href={etherscanTx(result.transactionHash)} target="_blank" rel="noopener noreferrer" className="underline">
            View the transaction
          </a>
        </p>
      ) : null}

      <div>
        <Button aria-expanded={details} onClick={() => setDetails((v) => !v)}>
          {details ? "Hide details" : "Details…"}
        </Button>
      </div>
      {details ? (
        <ol className="rt-inset m-0 flex list-none flex-col gap-2 p-3">
          {steps.map((s, i) => {
            const done = run.isSuccess || (at >= 0 && i < at);
            const failed = run.isError && i === at;
            const now = run.isPending && i === at;
            return (
              <li key={s.id} className="flex items-center gap-2 text-sm leading-5">
                <span
                  aria-hidden
                  className={`grid h-4 w-4 shrink-0 place-items-center border-2 border-[#1d1d1d] ${
                    done ? "bg-go-hi" : failed ? "bg-[#e0533b]" : now ? "bg-amber" : "bg-white"
                  }`}
                >
                  {done ? <PixelIcon name="check" size={9} className="text-[#1d1d1d]" /> : null}
                </span>
                <span className={done || now || failed ? "text-ink" : "text-ink-soft"}>{now ? <b>{s.label(seller)}</b> : s.label(seller)}</span>
              </li>
            );
          })}
        </ol>
      ) : null}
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
