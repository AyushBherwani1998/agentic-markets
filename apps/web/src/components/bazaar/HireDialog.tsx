"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { formatUnits } from "viem";
import { useDesktopWindows, useFocusOnOpen } from "@/components/desktop/windows";
import { Button } from "@/components/retro/Button";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { AgentAvatar } from "@/components/retro/AgentAvatar";
import { useBuyerSmartAccount } from "@/hooks/useBuyerSmartAccount";
import {
  useHireQuote,
  useMandateQuote,
  useMandateSpawn,
  useSpawn,
  type Shortfall,
  type Spawned,
} from "@/hooks/useHire";
import { formatAmount, formatDuration, formatUsdc, TOKENS, type DraftTerms } from "@/lib/bazaar";
import { ensAppName, shortAddress } from "@/lib/chain";
import { mandatesDeployed } from "@/lib/jobhook/contracts";
import { DEFAULT_MANDATE_DURATION, DEFAULT_MANDATE_INTERVAL, defaultMaxLoss, parseMandateForm } from "@/lib/jobhook/mandates";
import { formatElapsed, SETUP_SLOW_AFTER, setupPercent, setupPhase } from "@/lib/jobhook/setup";
import { MandateForm, MandatePermissionPage, ModeChooser, type HireMode, type MandateFormState } from "./MandateHire";

type Page = "order" | "permission";
const PAGES: { id: Page; label: string }[] = [
  { id: "order", label: "Order" },
  { id: "permission", label: "Permission" },
];

const usdcInput = (units: bigint) => formatUnits(units, TOKENS.USDC.decimals);

/**
 * Hire one seller, as a two-page wizard so each page asks one thing:
 * 1 Order (terms + account status), 2 Permission (what the signature allows, Details… for the rest).
 * Leaving the order page, the agent sets up (or reuses) the buyer's executor so the permission page
 * can name it. "Sign & hire" hands the hire to the desktop and closes: it runs in the background
 * with a balloon showing its progress and result. Funding opens its own small dialog.
 * For a yield request the buyer picks a one-time deposit (a JobMarket order) or managing the
 * position over time (a JobMandates mandate, when the seller lists a price per day).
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
  const { startHire: hireInBackground } = useDesktopWindows();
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
  const [page, setPage] = useState<Page>("order");
  const [funding, setFunding] = useState(false);
  const token = draft.tokenIn;
  const q = quote.data;
  const mq = mandateQuote.data;
  const shortfalls = (managing ? mq?.shortfalls : q?.shortfalls) ?? [];
  const short = shortfalls.length > 0;
  const busy = spawn.isPending || mandateSpawn.isPending;
  const activeQuote = managing ? mq : q;
  const ready = managing
    ? Boolean(mq && mq.active && mq.feePerDay > 0n && mandateDraft && !short && smartAccount)
    : Boolean(q && q.active && !short && smartAccount);
  const spawned = spawn.data;
  const mSpawned = mandateSpawn.data;
  const haveSpawned = managing ? Boolean(mSpawned) : Boolean(spawned);
  const spawnState = managing ? mandateSpawn : spawn;
  const quoteState = managing ? mandateQuote : quote;
  const executorName = managing ? mSpawned?.name : spawned?.name;

  // Setup progress: a clock that ticks while the agent sets up the executor. It stops on
  // success or failure, so a failed bar stays where it stopped.
  const settingUp = spawnState.isPending;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!settingUp) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [settingUp]);
  const setupSeconds = spawnState.submittedAt ? Math.max(0, (now - spawnState.submittedAt) / 1000) : 0;
  const setupPct = haveSpawned ? 100 : setupPercent(setupSeconds);
  const showSetup = settingUp || spawnState.isError || haveSpawned;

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

  // Leaving the order page: the agent sets up (or reuses) the executor, so the permission page can
  // name it. The setup box shows progress meanwhile; Permission opens as soon as it's done.
  const startSetup = () => {
    if (!buyer) return;
    setNow(Date.now());
    if (managing) mandateSpawn.mutate({ seller, buyer }, { onSuccess: () => setPage("permission") });
    else spawn.mutate({ seller, buyer, draft }, { onSuccess: () => setPage("permission") });
  };
  // Hands the hire to the desktop, which runs it in the background with a balloon.
  const signAndHire = () => {
    if (managing) {
      if (!mSpawned || !mandateDraft) return;
      hireInBackground({ kind: "mandate", seller, agentId, draft, spawned: mSpawned, mandate: mandateDraft });
    } else {
      if (!spawned) return;
      hireInBackground({ kind: "order", seller, agentId, draft, spawned });
    }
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
        // Leaving during setup is safe: nothing is signed or paid until Sign & hire.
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
              {page === "order"
                ? managing
                  ? "Your mandate"
                  : "Your order"
                : "Permission"}
            </h3>
            <p className="m-0 mt-1 pl-4 text-sm text-[#333]">
              {page === "order"
                ? managing
                  ? "Pick how much it manages, for how long, and the most it may lose."
                  : "Check what you pay and what you get."
                : "This is what your signature allows. Nothing more."}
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
              {showSetup ? (
                <SetupBox
                  seller={seller}
                  seconds={setupSeconds}
                  percent={setupPct}
                  done={haveSpawned}
                  executorName={executorName}
                  error={spawnState.isError ? (spawnState.error as Error).message : undefined}
                />
              ) : null}
            </>
          ) : page === "permission" && managing && mSpawned && mandateDraft ? (
            <MandatePermissionPage seller={seller} draft={mandateDraft} spawned={mSpawned} fee={mq?.fee} />
          ) : page === "permission" && !managing && spawned ? (
            <PermissionPage seller={seller} draft={draft} spawned={spawned} />
          ) : null}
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
          <Button disabled={page === "order" || busy} onClick={() => setPage("order")}>
            &lt; Back
          </Button>
          {page === "order" && settingUp ? (
            // The progress button: fills with the bar; clicking does nothing until setup is done.
            <Button
              variant="go"
              aria-disabled="true"
              aria-label={`Setting up, ${setupPct}%`}
              className="relative min-w-[170px] cursor-progress overflow-hidden"
            >
              <span
                aria-hidden
                className="absolute inset-y-0 left-0 bg-[#5bb867] opacity-55 transition-[width] duration-200 motion-reduce:transition-none"
                style={{ width: `${setupPct}%` }}
              />
              <span className="relative">Setting up… {setupPct}%</span>
            </Button>
          ) : page === "order" ? (
            <Button
              variant="go"
              disabled={!ready}
              title={ready ? undefined : short ? "Add funds first" : undefined}
              onClick={haveSpawned ? () => setPage("permission") : startSetup}
              className="min-w-[170px]"
            >
              {spawnState.isError && !haveSpawned ? "Try again" : "Next >"}
            </Button>
          ) : (
            <Button
              variant="go"
              disabled={!ready || !haveSpawned}
              onClick={signAndHire}
              title="Hires in the background; you can keep using the desktop"
            >
              Sign &amp; hire
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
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

const SETUP_BLOCKS = 24;

/**
 * "Setting up your executor": the step happening now, an XP block bar and the time so far.
 * The bar is an estimate from elapsed time (the request reports no steps) and fills only
 * when the agent answers. On failure the blocks grey out where they stopped.
 */
function SetupBox({
  seller,
  seconds,
  percent,
  done,
  executorName,
  error,
}: {
  seller: string;
  seconds: number;
  percent: number;
  done: boolean;
  executorName?: string;
  error?: string;
}) {
  const failed = Boolean(error) && !done;
  const lit = Math.round((percent / 100) * SETUP_BLOCKS);
  return (
    <GroupBox label="Setting up your executor">
      <div className="flex flex-col gap-2">
        <p role="status" className="m-0 text-[15px] leading-5">
          {done
            ? `Done. Your executor is ${executorName ?? "ready"}.`
            : failed
              ? "Setup stopped."
              : setupPhase(seller, seconds)}
        </p>
        <div
          role="progressbar"
          aria-label="Setting up your executor"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="flex h-[22px] gap-0.5 border-2 border-[#7f9db9] bg-white p-0.5"
        >
          {Array.from({ length: SETUP_BLOCKS }, (_, i) => (
            <span
              key={i}
              aria-hidden
              className={`h-full flex-1 ${i < lit ? (failed ? "bg-[#b5b2a6]" : "bg-[#2f8a3a]") : ""}`}
            />
          ))}
        </div>
        <div className="flex flex-wrap justify-between gap-x-3 text-[13px] text-[#444]">
          <span>
            {formatElapsed(seconds)} elapsed{done ? "" : " · usually 20–40 s"}
          </span>
          <span>{done ? "Ready: click Next" : "Nothing signed or paid yet"}</span>
        </div>
        {!done && !failed && seconds >= SETUP_SLOW_AFTER ? (
          <p className="m-0 text-[13px] leading-[18px] text-[#5a4300]">
            Still working. When Sepolia is busy a new name can take up to 2 minutes.
          </p>
        ) : null}
        {failed ? (
          <p role="alert" className="m-0 border-2 border-bar bg-white p-2 text-sm break-words">
            {error} Nothing was signed and no money moved.
          </p>
        ) : null}
      </div>
    </GroupBox>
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
              <span className="rt-inset min-w-0 flex-1 truncate px-2 py-1 font-mono text-lg" title={buyer}>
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
