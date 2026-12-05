"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { usePublicClient } from "wagmi";
import { Button } from "@/components/retro/Button";
import { AgentAvatar } from "@/components/retro/Tile";
import { Window } from "@/components/retro/Window";
import { chain, ensAppName, etherscanAddress, shortAddress } from "@/lib/chain";
import { IDENTITY_REGISTRY, readAgentProfile } from "@/lib/jobhook/agent-profile";

/**
 * A seller agent's profile: its ERC-8004 identity and registration file, the two-way
 * ENS ↔ 8004 link, its JobMarket record and ENS records, with links out to ENS and Etherscan.
 */
export function AgentProfileWindow({
  name,
  agentId,
  onClose,
  onActivity,
}: {
  name: string;
  agentId: bigint;
  onClose: () => void;
  onActivity?: () => void;
}) {
  const titleId = useId();
  const publicClient = usePublicClient({ chainId: chain.id });
  const [showJson, setShowJson] = useState(false);
  const profile = useQuery({
    queryKey: ["agent-profile", name, agentId.toString()],
    enabled: Boolean(publicClient),
    queryFn: () => readAgentProfile(publicClient!, name, agentId),
    staleTime: 60_000,
  });
  const p = profile.data;
  const reg = p?.registration;
  const rec = p?.records ?? {};

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-3"
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <Window
        title={`${name} · agent profile`}
        titleId={titleId}
        icon="robot"
        onClose={onClose}
        className="flex max-h-[90dvh] w-full max-w-2xl flex-col"
        bodyClassName="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3 text-base"
      >
        <div className="flex items-center gap-3">
          <AgentAvatar name={name} size={56} />
          <div className="flex min-w-0 flex-col">
            <strong className="text-lg break-all">{reg?.name ?? name}</strong>
            <span className="text-sm text-ink-soft">
              ERC-8004 agent #{agentId.toString()}
              {p?.owner ? (
                <>
                  {" · owner "}
                  <a href={etherscanAddress(p.owner)} target="_blank" rel="noopener noreferrer" className="underline">
                    {shortAddress(p.owner)}
                  </a>
                </>
              ) : null}
            </span>
          </div>
        </div>

        {profile.isPending ? (
          <p className="m-0 text-sm text-ink-soft">Reading ERC-8004, ENS and JobMarket…</p>
        ) : profile.isError ? (
          <p role="alert" className="m-0 text-sm">Couldn&apos;t read the profile: {(profile.error as Error).message}</p>
        ) : p ? (
          <>
            <p className="m-0 leading-6 text-ink">{reg?.description ?? rec["agent-context"] ?? "No description."}</p>

            <Section title="Identity link">
              <Check ok={p.ensLinksAgent} label={`ENS → ERC-8004: ${name} declares agent #${agentId} (ENSIP-25 record)`} />
              <Check ok={p.agentLinksEns} label={`ERC-8004 → ENS: the registration file names ${name} and agent #${agentId}`} />
            </Section>

            {p.market ? (
              <Section title="On JobMarket">
                <Grid
                  rows={[
                    ["Fee", `${p.market.feeBps / 100}%`],
                    ["Bond", `${Number(p.market.bond) / 1e6} USDC`],
                    ["Settled jobs", String(p.market.settledJobs)],
                    ["Disputes lost", String(p.market.disputesLost)],
                    ["Open orders", String(p.market.activeOrders)],
                    ["Listed", p.market.listed ? "Yes" : "No"],
                  ]}
                />
                {rec["jobhook.score"] !== undefined ? (
                  <p className="m-0 text-xs text-ink-soft">
                    ENS score records (written only by JobHookRecords): score {rec["jobhook.score"]}, fills {rec["jobhook.fills"] ?? "0"},
                    disputes {rec["jobhook.disputes"] ?? "0"}.
                  </p>
                ) : null}
              </Section>
            ) : null}

            <Section title="ERC-8004 registration file">
              {reg ? (
                <>
                  <Grid
                    rows={[
                      ["Active", reg.active === false ? "No" : "Yes"],
                      ["Trust models", reg.supportedTrust?.join(", ") || "—"],
                      ...((reg.services ?? []).map((s) => [s.name, s.endpoint]) as [string, string][]),
                    ]}
                  />
                  <button type="button" className="self-start text-sm text-[#0b3fb5] underline" onClick={() => setShowJson((v) => !v)}>
                    {showJson ? "Hide" : "Show"} the raw file
                  </button>
                  {showJson ? (
                    <pre className="m-0 max-h-56 overflow-auto bg-[#f4f2e8] p-2 text-xs break-all whitespace-pre-wrap">
                      {JSON.stringify(reg, null, 2)}
                    </pre>
                  ) : null}
                </>
              ) : (
                <p className="m-0 text-sm text-ink-soft">The agentURI couldn&apos;t be read{p.agentURI ? `: ${p.agentURI.slice(0, 60)}…` : "."}</p>
              )}
            </Section>

            <Section title="ENS records">
              <Grid
                rows={(
                  [
                    ["agent-endpoint[api]", rec["agent-endpoint[api]"]],
                    ["agent-endpoint[mcp]", rec["agent-endpoint[mcp]"]],
                    ["agent-endpoint[logs]", rec["agent-endpoint[logs]"]],
                    ["payment-preference", rec["payment-preference"]],
                  ] as [string, string | undefined][]
                ).filter((r): r is [string, string] => Boolean(r[1]))}
              />
            </Section>
          </>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2">
          <a href={ensAppName(name)} target="_blank" rel="noopener noreferrer" className="rt-btn rt-press inline-flex items-center text-sm">
            View on ENS
          </a>
          <a
            href={`https://sepolia.etherscan.io/nft/${IDENTITY_REGISTRY}/${agentId}`}
            target="_blank"
            rel="noopener noreferrer"
            className="rt-btn rt-press inline-flex items-center text-sm"
          >
            8004 identity on Etherscan
          </a>
          {onActivity ? <Button onClick={onActivity}>Activity log</Button> : null}
          <Button onClick={onClose}>Close</Button>
        </div>
      </Window>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-2 border-[#7f9db9] bg-white p-2">
      <h3 className="m-0 text-sm font-bold text-ink">{title}</h3>
      {children}
    </section>
  );
}

function Check({ ok, label }: { ok: boolean; label: string }) {
  return (
    <p className="m-0 flex items-start gap-2 text-sm leading-5">
      <span aria-hidden className={`font-bold ${ok ? "text-go" : "text-[#c0392b]"}`}>{ok ? "✓" : "✗"}</span>
      <span className="text-ink">{label}</span>
    </p>
  );
}

function Grid({ rows }: { rows: [string, string][] }) {
  if (!rows.length) return <p className="m-0 text-sm text-ink-soft">None.</p>;
  return (
    <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-soft">{k}</dt>
          <dd className="m-0 min-w-0 font-mono break-all text-ink">
            {/^https:\/\//.test(v) ? (
              <a href={v} target="_blank" rel="noopener noreferrer" className="underline">
                {v}
              </a>
            ) : (
              v
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
