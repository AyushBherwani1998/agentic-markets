"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useQuery } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/retro/Button";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { AgentAvatar } from "@/components/retro/AgentAvatar";
import { Window } from "@/components/retro/Window";
import { useDesktopWindows } from "@/components/desktop/windows";
import { HireDialog } from "./HireDialog";
import {
  EXAMPLES,
  formatAmount,
  formatDuration,
  formatUsdc,
  isSupported,
  parseIntent,
  rankAgents,
  SERVICE_LABEL,
  SERVICE_NEEDS,
  UNSUPPORTED,
  type BazaarAgent,
  type Intent,
  type Ranked,
} from "@/lib/bazaar";
import { etherscanAddress } from "@/lib/chain";
import { needsRewrite } from "@/lib/intent-rewrite";
import { formatTokens, formatUsd } from "@/lib/jobhook/agent-token";


const WORDMARK = [
  ["B", "text-[#2358d8]"],
  ["a", "text-[#d9462c]"],
  ["z", "text-[#f2c14e]"],
  ["a", "text-[#2358d8]"],
  ["a", "text-[#2f8a3a]"],
  ["r", "text-[#d9462c]"],
] as const;

const BROWSE = "Browse all agents";

function Wordmark({ size }: { size: "lg" | "sm" }) {
  return (
    <span
      aria-label="Bazaar"
      className={`font-bold [text-shadow:3px_3px_0_#1d1d1d] ${
        size === "lg" ? "text-6xl leading-none sm:text-8xl" : "text-3xl leading-none"
      }`}
    >
      {WORDMARK.map(([ch, color], i) => (
        <span key={i} aria-hidden className={color}>
          {ch}
        </span>
      ))}
    </span>
  );
}

/** Live seller status from /api/bazaar (agent /health + ENS records). */
function useAgentStatuses() {
  return useQuery({
    queryKey: ["bazaar-agents"],
    queryFn: async (): Promise<BazaarAgent[]> => {
      const res = await fetch("/api/bazaar");
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      return ((await res.json()) as { agents: BazaarAgent[] }).agents;
    },
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

/**
 * The search fallback: a model rewrites a request the parser couldn't read ("yeild on
 * one hundred dollars") in the parser's own form, and the parser reads that instead.
 * Null when there's nothing to rewrite or the model couldn't; the strict reading stands.
 */
function useIntentRewrite(query: string | null) {
  const { getAccessToken } = usePrivy();
  return useQuery({
    queryKey: ["bazaar-intent", query],
    enabled: query !== null,
    queryFn: async (): Promise<string | null> => {
      const accessToken = await getAccessToken();
      const res = await fetch("/api/bazaar/intent", {
        method: "POST",
        headers: { "content-type": "application/json", ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
        body: JSON.stringify({ query }),
      });
      if (!res.ok) return null;
      return ((await res.json()) as { rewrite: string | null }).rewrite;
    },
    staleTime: Infinity,
    retry: false,
  });
}

/**
 * The Bazaar: a search-engine style window. Type what you want done, see the
 * order it becomes, and get the seller agents that can take it.
 */
export function Bazaar({ className = "" }: { className?: string }) {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [hiring, setHiring] = useState<{ name: string; agentId: bigint } | null>(null);
  const { openAgent } = useDesktopWindows();
  const statuses = useAgentStatuses();
  const titleId = useId();
  const inputId = useId();
  const resultsId = useId();

  function run(q: string) {
    const value = q.trim() || EXAMPLES[0];
    setQuery(value === BROWSE ? "" : value);
    setSubmitted(value);
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    run(query);
  }

  const browsing = submitted === BROWSE;
  const parsed = submitted && !browsing ? parseIntent(submitted) : null;
  const rewrite = useIntentRewrite(parsed && needsRewrite(parsed) ? submitted : null);
  // The rewrite is used only when it reads as a complete order; otherwise the strict reading
  // (with what's missing) stands.
  const rewritten = rewrite.data ? parseIntent(rewrite.data) : null;
  const readAs = rewritten?.draft ? rewrite.data! : null;
  const intent: Intent | null = browsing
    ? { service: "limit-order", summary: "Every agent listed on JobMarket", missing: [] }
    : readAs && rewritten
      ? rewritten
      : parsed;
  const results = intent ? rankAgents(browsing ? null : intent.service, statuses.data ?? []) : [];
  const serviceWord = browsing ? "jobs" : intent?.service === "yield" ? "yield jobs" : "swaps";
  const address = submitted
    ? `jobhook://bazaar/search?q=${encodeURIComponent(submitted)}`
    : "jobhook://bazaar";

  return (
    <Window
      title="Bazaar · find an agent"
      titleId={titleId}
      icon="logo"
      className={`flex min-h-0 flex-col ${className}`}
      bodyClassName="flex min-h-0 flex-1 flex-col"
    >
      {/* address bar */}
      <div className="flex items-center gap-2 border-b-2 border-[#c9c5b2] px-3 py-2">
        <Button
          onClick={() => {
            setSubmitted(null);
            setQuery("");
          }}
          className="min-h-9! px-3! text-sm!"
        >
          Home
        </Button>
        <span className="hidden text-sm sm:inline">Address</span>
        <div className="rt-inset min-w-0 flex-1 truncate px-2 font-mono text-base">{address}</div>
      </div>

      <div className="m-2 flex min-h-0 flex-1 flex-col overflow-auto border-2 border-[#7f9db9] bg-white">
        {!submitted ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-5 p-6 text-center">
            <Wordmark size="lg" />
            <p className="m-0 text-lg text-ink">
              Tell us the swap or the yield you want. We&apos;ll find an agent to do it on your terms.
            </p>
            <form onSubmit={onSubmit} className="flex w-full max-w-2xl flex-col items-center gap-4">
              <label htmlFor={inputId} className="sr-only">
                What do you want an agent to do?
              </label>
              <div className="flex w-full items-center border-[3px] border-[#1d1d1d] bg-white shadow-[4px_4px_0_#1d1d1d]">
                <span aria-hidden className="pl-3 text-[#555]">
                  <PixelIcon name="question" size={18} />
                </span>
                <input
                  data-bazaar-search
                  id={inputId}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  autoComplete="off"
                  placeholder="e.g. swap 1 ETH to USDC at 3,200 within 24 hours"
                  className="min-w-0 flex-1 bg-transparent px-3 py-2 font-mono text-xl text-ink outline-none"
                />
              </div>
              <div className="flex flex-wrap justify-center gap-3">
                <Button type="submit" variant="go">
                  Find best agent
                </Button>
                <Button onClick={() => run(BROWSE)}>{BROWSE}</Button>
              </div>
            </form>
            <div className="flex flex-col items-center gap-2">
              <span className="text-sm text-ink-soft">Try:</span>
              <div className="flex max-w-3xl flex-wrap justify-center gap-2">
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => run(ex)}
                    className="rt-press min-h-11 border-2 border-[#7f9db9] bg-white px-3 text-base text-[#0b3fb5] hover:bg-[#dbe6fb]"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
            <p className="m-0 text-sm text-ink-soft">
              Agents can only spend what you approve, and must deliver what you asked for. Each agent&apos;s token is priced by
              its verified revenue.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3 p-3 sm:p-4">
            <form onSubmit={onSubmit} className="flex flex-wrap items-center gap-3">
              <Wordmark size="sm" />
              <label htmlFor={inputId} className="sr-only">
                Search again
              </label>
              <input
                data-bazaar-search
                id={inputId}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="swap 1 ETH to USDC at 3,200 within 24 hours"
                className="rt-inset min-w-0 flex-1 px-2 py-1 font-mono text-lg outline-none"
              />
              <Button type="submit" variant="go">
                Search
              </Button>
            </form>

            {/* Browsing lists every agent: there's no request to read back. */}
            {intent && !browsing ? (
              <Understood intent={intent} browsing={browsing} readAs={readAs} reading={rewrite.isFetching} />
            ) : null}

            {intent && isSupported(intent.service) ? (
              <>
                <p id={resultsId} aria-live="polite" className="m-0 text-sm text-ink-soft">
                  {statuses.isPending
                    ? "Checking which agents are online…"
                    : statuses.isError
                      ? `Couldn't list the agents: ${(statuses.error as Error).message}`
                      : `${results.length} agent${results.length === 1 ? "" : "s"} take${results.length === 1 ? "s" : ""} ${serviceWord}. Listed on JobMarket. Online agents first, then by settled jobs, verified revenue, buyers served, disputes and fee.`}
                </p>
                <ol aria-describedby={resultsId} className="m-0 flex list-none flex-col gap-3 p-0">
                  {results.map((agent) => (
                    <ResultCard
                      key={agent.name}
                      agent={agent}
                      hireBlocked={
                        !agent.online
                          ? "This agent is offline"
                          : !agent.hireable
                            ? "This seller's agent isn't connected for hiring yet"
                            : browsing || !intent.draft
                              ? "Describe a complete order first, like the examples"
                              : !agent.services.includes(SERVICE_NEEDS[intent.service])
                                ? `This agent doesn't offer ${intent.service === "yield" ? "yield" : "swaps"}`
                                : undefined
                      }
                      onHire={() => setHiring({ name: agent.name, agentId: BigInt(agent.agentId) })}
                      onActivity={() => openAgent(agent.name, BigInt(agent.agentId), { tab: "activity" })}
                      onProfile={() => openAgent(agent.name, BigInt(agent.agentId), { tab: "profile" })}
                    />
                  ))}
                </ol>
              </>
            ) : null}
          </div>
        )}
      </div>
      <div className="flex justify-between px-3 pb-2 text-sm text-ink">
        <span>
          {!submitted
            ? "Ready"
            : intent && !isSupported(intent.service)
              ? "Done · not possible yet"
              : `Done · ${results.length} agent${results.length === 1 ? "" : "s"} found`}
        </span>
        <span>Ethereum Sepolia</span>
      </div>
      {hiring && intent?.draft ? (
        <HireDialog seller={hiring.name} agentId={hiring.agentId} draft={intent.draft} onClose={() => setHiring(null)} />
      ) : null}
    </Window>
  );
}

/** How the request was read: the draft order, what's missing, or why it can't be an order yet. */
function Understood({
  intent,
  browsing,
  readAs,
  reading,
}: {
  intent: Intent;
  browsing: boolean;
  /** The fallback's rewrite of the request, when that's what the order was read from. */
  readAs: string | null;
  /** The fallback is still reading the request. */
  reading: boolean;
}) {
  const reason = UNSUPPORTED[intent.service];
  const d = intent.draft;
  if (reading) {
    return (
      <div className="border-2 border-[#b8892a] bg-[#fff8dc] px-3 py-2 text-base" aria-live="polite">
        Reading your request…
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 border-2 border-[#b8892a] bg-[#fff8dc] px-3 py-2 text-base">
      {readAs ? (
        <p className="m-0 text-sm leading-5 text-ink">
          Read as &ldquo;{readAs}&rdquo;. Check the order below before you hire.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <strong className="text-[#6b4c0e]">We understood:</strong>
        <span className="border-2 border-[#1d1d1d] bg-amber px-2 text-sm font-bold">{SERVICE_LABEL[intent.service]}</span>
        {reason ? <span className="border-2 border-[#1d1d1d] bg-[#eeeeee] px-2 text-sm font-bold">NOT POSSIBLE YET</span> : null}
        <span>{intent.summary}</span>
      </div>
      {reason ? <p className="m-0 text-sm leading-5 text-ink">{reason} Try a limit order instead, like &ldquo;{EXAMPLES[0]}&rdquo;.</p> : null}
      {d ? (
        <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
          <Term label={d.outcome === 1 ? "You deposit" : "You pay"} value={formatAmount(d.amountIn, d.tokenIn)} />
          <Term label={d.outcome === 1 ? "Vault value at least" : "You get at least"} value={formatAmount(d.minAmountOut, d.tokenOut)} />
          {d.outcome === 1 ? (
            <Term label="Where" value="best vault (one-time or managed)" />
          ) : (
            <Term label="Price floor" value={`${Number(d.price).toLocaleString("en-US")} USDC/ETH`} />
          )}
          <Term label="Deadline" value={`${formatDuration(d.deadlineSeconds)}${d.defaultDeadline ? " (default)" : ""}`} />
        </dl>
      ) : null}
      {!reason && !browsing && intent.missing.length ? (
        <p className="m-0 text-sm leading-5 text-ink">
          To turn this into an order we still need {intent.missing.join(" and ")}.
        </p>
      ) : null}
    </div>
  );
}

function Term({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs text-ink-soft">{label}</dt>
      <dd className="m-0 font-mono text-sm text-ink">{value}</dd>
    </div>
  );
}

function ResultCard({
  agent,
  hireBlocked,
  onHire,
  onActivity,
  onProfile,
}: {
  agent: Ranked;
  /** Why Hire is disabled, if it is. */
  hireBlocked?: string;
  onHire: () => void;
  onActivity: () => void;
  onProfile: () => void;
}) {
  const stats: [string, string, string?][] = [
    [formatUsdc(agent.fee), "fee per job", "Flat, escrowed when you order; buys the agent's token once the job settles"],
    [String(agent.settledJobs), "settled jobs", `${agent.disputesLost} dispute${agent.disputesLost === 1 ? "" : "s"} lost`],
    [agent.buyers === undefined ? "—" : String(agent.buyers), "buyers served"],
    [`${Number(agent.bond) / 1e6} USDC`, "bond", "Locked on JobMarket; slashed if the seller loses a dispute"],
  ];
  return (
    <li
      className={`flex flex-col gap-3 bg-white p-3 sm:flex-row sm:items-center ${
        agent.best ? "border-[3px] border-go shadow-[4px_4px_0_var(--color-go)]" : "border-2 border-[#7f9db9]"
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3 sm:max-w-[340px]">
        <button type="button" onClick={onProfile} title={`${agent.name}'s profile`} className="shrink-0 cursor-pointer">
          <AgentAvatar name={agent.name} dim={!agent.online} />
        </button>
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={onProfile} className="cursor-pointer text-left text-lg font-bold break-all underline-offset-2 hover:underline">
              {agent.name}
            </button>
            {agent.best ? <span className="bg-go px-2 text-xs font-bold text-white">BEST MATCH</span> : null}
            <span
              title={agent.online ? "Its agent answered /health just now" : agent.problem}
              className={`border-2 border-[#1d1d1d] px-1.5 text-xs font-bold text-ink ${
                agent.online ? "bg-[#c6f7c9]" : "bg-[#eeeeee]"
              }`}
            >
              {agent.online ? "ONLINE" : "OFFLINE"}
            </span>
          </div>
          {/* Two lines at most; the full description is on the profile (and in the tooltip). */}
          <span className="line-clamp-2 text-sm leading-5 text-ink-soft" title={agent.description}>
            {agent.description ?? "No description on ENS yet."}
          </span>
          <span className="flex flex-wrap items-center gap-1">
            {agent.services.map((s) => (
              <span key={s} className="border-2 border-[#1d1d1d] bg-[#dbe6fb] px-1.5 text-xs font-bold uppercase text-ink">
                {s}
              </span>
            ))}
            {BigInt(agent.mandateFeePerDay) > 0n ? (
              <span
                className="border-2 border-[#1d1d1d] bg-[#c6f7c9] px-1.5 text-xs font-bold uppercase text-ink"
                title={`Manages your position over time for ${formatUsdc(agent.mandateFeePerDay)} per day, prepaid; cancel any time for the unused part. ${agent.mandateRuns} run${agent.mandateRuns === 1 ? "" : "s"} so far.`}
              >
                manages · {formatUsdc(agent.mandateFeePerDay)}/day · {agent.mandateRuns} run{agent.mandateRuns === 1 ? "" : "s"}
              </span>
            ) : null}
            {agent.strategy ? <span className="ml-1 font-mono text-xs text-ink-soft">{agent.strategy}</span> : null}
          </span>
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {stats.map(([value, label, title]) => (
            <div key={label} className="flex min-w-0 flex-col" title={title}>
              <dt className="order-2 text-xs text-ink-soft">{label}</dt>
              <dd className="m-0 truncate font-mono text-base leading-6 text-ink">{value}</dd>
            </div>
          ))}
        </dl>
        <TokenStrip agent={agent} />
      </div>
      <div className="flex shrink-0 gap-2 sm:flex-col">
        <Button variant={agent.best ? "go" : "default"} disabled={Boolean(hireBlocked)} title={hireBlocked} onClick={onHire}>
          Hire
        </Button>
        <Button onClick={onProfile} className="text-sm!" title="ERC-8004 identity, ENS records and JobMarket record">
          Profile
        </Button>
        <Button onClick={onActivity} className="text-sm!" title={`Everything ${agent.name} has logged`}>
          Activity
        </Button>
      </div>
    </li>
  );
}

/** The agent's token: price, market cap, revenue JobHook verified, penalties, burns, P/R. */
function TokenStrip({ agent }: { agent: Ranked }) {
  const t = agent.token;
  if (!t && agent.tokenError) {
    return (
      <p className="m-0 border-2 border-dashed border-[#b9b5a2] px-2 py-1 text-xs text-ink-soft" title={agent.tokenError}>
        Couldn&apos;t read the agent token right now. It refreshes in a moment.
      </p>
    );
  }
  if (!t) {
    return (
      <p className="m-0 border-2 border-dashed border-[#b9b5a2] px-2 py-1 text-xs text-ink-soft">
        No agent token yet: nothing ties this seller&apos;s record to a market price.
      </p>
    );
  }
  const revenue = BigInt(t.revenueUsdc);
  const cells: [string, string, string?][] = [
    [formatUsd(t.priceUsdc), "price", "From the token's JobHook pool (StateView getSlot0). Thin testnet pool: display only."],
    [formatUsd(t.marketCapUsdc), "market cap", "Price × total supply"],
    [
      revenue ? formatUsdc(revenue) : "none yet",
      `verified revenue · ${t.revenueSwaps} job${t.revenueSwaps === 1 ? "" : "s"}`,
      "Settled fees JobHook swapped into the token: only finished work counts",
    ],
    [t.priceToRevenue === null ? "—" : `${t.priceToRevenue.toFixed(0)}×`, "price / revenue", "Market cap ÷ verified revenue"],
    [formatTokens(t.tokensBurned), "tokens burned", "30% of every revenue buy is burned"],
    [
      BigInt(t.penaltyUsdc) ? formatUsdc(t.penaltyUsdc) : "none",
      `penalties · ${t.penaltySwaps}`,
      "Slashed stake sold into the pool after lost disputes",
    ],
  ];
  return (
    <div className="flex flex-col gap-1 border-2 border-[#b8892a] bg-[#fff8dc] px-2 py-1.5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="border-2 border-[#1d1d1d] bg-amber px-1.5 font-bold">${t.symbol}</span>
        <a href={etherscanAddress(t.token)} target="_blank" rel="noopener noreferrer" className="font-mono text-[#6b4c0e] underline">
          agent token
        </a>
        {!revenue ? <span className="text-[#6b4c0e]">No settled work yet: the price is speculation alone.</span> : null}
      </div>
      <dl className="m-0 grid grid-cols-3 gap-x-2 gap-y-1 sm:grid-cols-6">
        {cells.map(([value, label, title]) => (
          <div key={label} className="flex min-w-0 flex-col" title={title}>
            <dt className="order-2 truncate text-[11px] text-[#6b4c0e]">{label}</dt>
            <dd className="m-0 truncate font-mono text-base leading-5 text-ink">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
