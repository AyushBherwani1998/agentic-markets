"use client";

import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/retro/Button";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { Window } from "@/components/retro/Window";
import {
  EXAMPLES,
  formatFee,
  parseIntent,
  rankAgents,
  SERVICE_LABEL,
  type Ranked,
} from "@/lib/bazaar";
import { ensAppName } from "@/lib/chain";

const WORDMARK = [
  ["B", "text-[#2358d8]"],
  ["a", "text-[#d9462c]"],
  ["z", "text-[#f2c14e]"],
  ["a", "text-[#2358d8]"],
  ["a", "text-[#2f8a3a]"],
  ["r", "text-[#d9462c]"],
] as const;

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

/**
 * The Bazaar: a search-engine style window. Type what you want done, see how
 * it was understood, and get agents ranked with the best match on top.
 */
export function Bazaar({ className = "" }: { className?: string }) {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState<string | null>(null);
  const titleId = useId();
  const inputId = useId();
  const resultsId = useId();

  function run(q: string) {
    const value = q.trim() || EXAMPLES[0];
    setQuery(value);
    setSubmitted(value);
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    run(query);
  }

  const intent = submitted ? parseIntent(submitted) : null;
  const results = intent ? rankAgents(intent.service) : [];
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
            <p className="m-0 text-lg text-ink">Tell us what you need done. We&apos;ll find the best agent for it.</p>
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
                  placeholder="e.g. swap 1 ETH to USDC when ETH hits 3,200"
                  className="min-w-0 flex-1 bg-transparent px-3 py-2 font-mono text-2xl text-ink outline-none"
                />
              </div>
              <div className="flex flex-wrap justify-center gap-3">
                <Button type="submit" variant="go">
                  Find best agent
                </Button>
                <Button onClick={() => run("all limit order agents")}>Browse all agents</Button>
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
                className="rt-inset min-w-0 flex-1 px-2 py-1 font-mono text-xl outline-none"
              />
              <Button type="submit" variant="go">
                Search
              </Button>
            </form>

            {intent ? (
              <div className="flex flex-wrap items-center gap-3 border-2 border-[#b8892a] bg-[#fff8dc] px-3 py-2 text-base">
                <strong className="text-[#6b4c0e]">We understood:</strong>
                <span className="border-2 border-[#1d1d1d] bg-amber px-2 text-sm font-bold">
                  {SERVICE_LABEL[intent.service]}
                </span>
                <span>{intent.summary}</span>
              </div>
            ) : null}

            <p id={resultsId} aria-live="polite" className="m-0 text-sm text-ink-soft">
              {results.length} agent{results.length === 1 ? "" : "s"} can do this. Ranked by live status, settled work,
              unique buyers, fee and lost disputes.
            </p>

            <ol aria-describedby={resultsId} className="m-0 flex list-none flex-col gap-3 p-0">
              {results.map((agent) => (
                <ResultCard key={agent.name} agent={agent} />
              ))}
            </ol>
          </div>
        )}
      </div>
      <div className="flex justify-between px-3 pb-2 text-sm text-ink">
        <span>{submitted ? `Done · ${results.length} agents found` : "Ready"}</span>
        <span>Ethereum Sepolia</span>
      </div>
    </Window>
  );
}

function ResultCard({ agent }: { agent: Ranked }) {
  const stats: [string, string][] = [
    [formatFee(agent.feeBps), "fee"],
    [String(agent.settledJobs), "settled jobs"],
    [String(agent.uniqueBuyers), "unique buyers"],
    [`${agent.bondUsdc} USDC`, "bond"],
    [`${agent.disputesLost} / ${agent.disputesTotal}`, "disputes lost"],
  ];
  return (
    <li
      className={`flex flex-col gap-3 bg-white p-3 sm:flex-row sm:items-center ${
        agent.best ? "border-[3px] border-go shadow-[4px_4px_0_var(--color-go)]" : "border-2 border-[#7f9db9]"
      }`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3 sm:max-w-[300px]">
        <span
          aria-hidden
          className={`grid h-12 w-12 shrink-0 place-items-center border-[3px] border-[#1d1d1d] ${
            agent.live ? "bg-[#5bb867]" : "bg-[#6cadf0]"
          }`}
        >
          <PixelIcon name="robot" size={30} />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="text-lg break-all">{agent.name}</strong>
            {agent.best ? (
              <span className="bg-go px-2 text-xs font-bold text-white">BEST MATCH</span>
            ) : null}
            <span
              className={`border-2 border-[#1d1d1d] px-1.5 text-xs font-bold ${
                agent.live ? "bg-[#c6f7c9] text-ink" : "bg-[#eeeeee] text-ink"
              }`}
            >
              {agent.live ? "LIVE" : "SAMPLE"}
            </span>
          </div>
          <span className="text-sm leading-5 text-ink-soft">{agent.why}</span>
        </div>
      </div>
      <dl className="m-0 grid flex-1 grid-cols-3 gap-2 sm:grid-cols-5">
        {stats.map(([value, label]) => (
          <div key={label} className="flex min-w-0 flex-col">
            <dt className="order-2 text-xs text-ink-soft">{label}</dt>
            <dd className="m-0 font-mono text-xl leading-5 text-ink">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex shrink-0 gap-2 sm:flex-col">
        <Button variant={agent.best ? "go" : "default"} disabled title="The hire flow is next">
          Hire
        </Button>
        <a
          href={ensAppName(agent.name)}
          target="_blank"
          rel="noopener noreferrer"
          className="rt-btn rt-press inline-flex items-center justify-center text-sm"
        >
          Profile
        </a>
      </div>
    </li>
  );
}
