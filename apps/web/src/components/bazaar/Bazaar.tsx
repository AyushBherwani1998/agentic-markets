"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/retro/Button";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { AgentAvatar } from "@/components/retro/Tile";
import { Window } from "@/components/retro/Window";
import { AgentActivityWindow } from "@/components/desktop/AgentActivityWindow";
import { AgentProfileWindow } from "@/components/desktop/AgentProfileWindow";
import { ErrorBoundary } from "@/components/retro/ErrorBoundary";
import { HireDialog } from "./HireDialog";
import {
  EXAMPLES,
  formatAmount,
  formatDuration,
  isSupported,
  parseIntent,
  rankAgents,
  SERVICE_LABEL,
  UNSUPPORTED,
  type BazaarAgent,
  type Intent,
  type Ranked,
} from "@/lib/bazaar";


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
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return ((await res.json()) as { agents: BazaarAgent[] }).agents;
    },
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

/**
 * The Bazaar: a search-engine style window. Type what you want done, see the
 * order it becomes, and get the seller agents that can take it.
 */
export function Bazaar({ className = "" }: { className?: string }) {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [hiring, setHiring] = useState<string | null>(null);
  const [activity, setActivity] = useState<string | null>(null);
  const [profile, setProfile] = useState<{ name: string; agentId: bigint } | null>(null);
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
  const intent: Intent | null = browsing
    ? { service: "limit-order", summary: "Every agent that takes limit orders", missing: [] }
    : submitted
      ? parseIntent(submitted)
      : null;
  const results = intent ? rankAgents(intent.service, statuses.data ?? []) : [];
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
        <div className="rt-inset min-w-0 flex-1 truncate px-2 font-mono text-lg">{address}</div>
      </div>

      <div className="m-2 flex min-h-0 flex-1 flex-col overflow-auto border-2 border-[#7f9db9] bg-white">
        {!submitted ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-5 p-6 text-center">
            <Wordmark size="lg" />
            <p className="m-0 text-lg text-ink">Tell us the swap you want. We&apos;ll find an agent to fill it at your price.</p>
            <form onSubmit={onSubmit} className="flex w-full max-w-2xl flex-col items-center gap-4">
              <label htmlFor={inputId} className="sr-only">
                What do you want an agent to do?
              </label>
              <div className="flex w-full items-center border-[3px] border-[#1d1d1d] bg-white shadow-[4px_4px_0_#1d1d1d]">
                <span aria-hidden className="pl-3 text-[#555]">
                  <PixelIcon name="question" size={18} />
                </span>
                <input
                  id={inputId}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  autoComplete="off"
                  placeholder="e.g. swap 1 ETH to USDC at 3,200 within 24 hours"
                  className="min-w-0 flex-1 bg-transparent px-3 py-2 font-mono text-2xl text-ink outline-none"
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
              Agents can only spend what you approve. Every fill is checked by JobHook.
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
                id={inputId}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="swap 1 ETH to USDC at 3,200 within 24 hours"
                className="rt-inset min-w-0 flex-1 px-2 py-1 font-mono text-xl outline-none"
              />
              <Button type="submit" variant="go">
                Search
              </Button>
            </form>

            {intent ? <Understood intent={intent} browsing={browsing} /> : null}

            {intent && isSupported(intent.service) ? (
              <>
                <p id={resultsId} aria-live="polite" className="m-0 text-sm text-ink-soft">
                  {statuses.isPending
                    ? "Checking which agents are online…"
                    : `${results.length} agent${results.length === 1 ? "" : "s"} take${results.length === 1 ? "s" : ""} limit orders. Listed on JobMarket. Online agents first, then by settled jobs, buyers served, disputes and fee.`}
                  {statuses.isError ? " (Couldn't reach the status service, so every agent shows as offline.)" : ""}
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
                            : !intent.draft
                              ? "Describe a complete order first: an amount and a price, like the examples"
                              : undefined
                      }
                      onHire={() => setHiring(agent.name)}
                      onActivity={() => setActivity(agent.name)}
                      onProfile={() => setProfile({ name: agent.name, agentId: BigInt(agent.agentId) })}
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
      {hiring && intent?.draft ? (
        <HireDialog seller={hiring} draft={intent.draft} onClose={() => setHiring(null)} />
      ) : null}
    </Window>
  );
}

/** How the request was read: the draft order, what's missing, or why it can't be an order yet. */
function Understood({ intent, browsing }: { intent: Intent; browsing: boolean }) {
  const reason = UNSUPPORTED[intent.service];
  const d = intent.draft;
  return (
    <div className="flex flex-col gap-2 border-2 border-[#b8892a] bg-[#fff8dc] px-3 py-2 text-base">
      <div className="flex flex-wrap items-center gap-3">
        <strong className="text-[#6b4c0e]">We understood:</strong>
        <span className="border-2 border-[#1d1d1d] bg-amber px-2 text-sm font-bold">{SERVICE_LABEL[intent.service]}</span>
        {reason ? <span className="border-2 border-[#1d1d1d] bg-[#eeeeee] px-2 text-sm font-bold">NOT POSSIBLE YET</span> : null}
        <span>{intent.summary}</span>
      </div>
      {reason ? <p className="m-0 text-sm leading-5 text-ink">{reason} Try a limit order instead, like &ldquo;{EXAMPLES[0]}&rdquo;.</p> : null}
      {d ? (
        <dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
          <Term label="You pay" value={formatAmount(d.amountIn, d.tokenIn)} />
          <Term label="You get at least" value={formatAmount(d.minAmountOut, d.tokenOut)} />
          <Term label="Price floor" value={`${Number(d.price).toLocaleString("en-US")} USDC/ETH`} />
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
      <dd className="m-0 font-mono text-base text-ink">{value}</dd>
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
    [`${agent.feeBps / 100}%`, "fee", "Listed on JobMarket, taken only when an order fills"],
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
      <div className="flex min-w-0 flex-1 items-center gap-3 sm:max-w-[340px]">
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
          <span className="text-sm leading-5 text-ink-soft">
            {agent.description ?? "No description on ENS yet."}
            {agent.strategy ? <span className="ml-1 font-mono text-xs">· {agent.strategy}</span> : null}
          </span>
        </div>
      </div>
      <dl className="m-0 grid flex-1 grid-cols-2 gap-2 sm:grid-cols-4">
        {stats.map(([value, label, title]) => (
          <div key={label} className="flex min-w-0 flex-col" title={title}>
            <dt className="order-2 text-xs text-ink-soft">{label}</dt>
            <dd className="m-0 truncate font-mono text-lg leading-6 text-ink">{value}</dd>
          </div>
        ))}
      </dl>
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
