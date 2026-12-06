"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/retro/Button";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { AgentAvatar } from "@/components/retro/Tile";
import { HIRE_STEPS, useHire } from "@/hooks/useHire";
import { formatAmount } from "@/lib/bazaar";
import type { BuyerSmartAccount } from "@/lib/smart-account";
import { useDesktopWindows, type HireJob } from "./windows";

/** What the balloon says for each hire step while it runs. */
const NOW: Record<NonNullable<HireJob["step"]>, (seller: string) => string> = {
  spawn: (s) => `${s} is setting up your executor`,
  sign: () => "Signing your spending permission",
  order: () => "Placing your order on JobMarket",
  attach: (s) => `Handing the order to ${s}`,
};

const DONE_BALLOON_MS = 12_000;

/**
 * Runs every background hire. Mounted on the desktop, so a hire keeps going after the hire
 * dialog closes. Renders nothing itself; each runner reports its progress into the job.
 */
export function HireRunners({ smartAccount }: { smartAccount?: BuyerSmartAccount }) {
  const { jobs } = useDesktopWindows();
  return (
    <>
      {jobs.map((j) => (
        <HireRunner key={`${j.id}:${j.attempt}`} job={j} smartAccount={smartAccount} />
      ))}
    </>
  );
}

function HireRunner({ job, smartAccount }: { job: HireJob; smartAccount?: BuyerSmartAccount }) {
  const { updateJob } = useDesktopWindows();
  const hire = useHire(smartAccount);
  const started = useRef(false);
  const { mutate } = hire;

  // Start once per attempt (the ref also guards React's dev double-mount).
  useEffect(() => {
    if (started.current || job.status !== "running") return;
    started.current = true;
    mutate({ seller: job.seller, draft: job.draft });
  }, [mutate, job.status, job.seller, job.draft]);

  // Report progress into the job, which outlives this dialog-free runner's own state.
  const { step, isSuccess, isError, error, data } = hire;
  useEffect(() => {
    if (isSuccess && data) {
      updateJob(job.id, { status: "done", step: "attach", orderId: data.orderId, executorName: data.executorName, hidden: false });
    } else if (isError) {
      updateJob(job.id, { status: "error", error: (error as Error | null)?.message ?? "Unknown error", hidden: false });
    } else if (step) {
      updateJob(job.id, { step });
    }
  }, [step, isSuccess, isError, error, data, job.id, updateJob]);

  return null;
}

/** The newest job that still has a balloon to show. */
export function useVisibleJob() {
  const { jobs } = useDesktopWindows();
  return [...jobs].reverse().find((j) => !j.hidden);
}

/** Tray button: running hires whose balloon was closed, to bring it back. */
export function HireTray() {
  const { jobs, updateJob } = useDesktopWindows();
  const hidden = jobs.filter((j) => j.status === "running" && j.hidden);
  if (!hidden.length) return null;
  return (
    <button
      type="button"
      onClick={() => updateJob(hidden.at(-1)!.id, { hidden: false })}
      title="Show the hire in progress"
      className="flex h-9 items-center gap-1.5 px-2 text-sm text-white hover:bg-[#0b6fb5]"
    >
      <span aria-hidden className="h-2 w-2 animate-pulse bg-amber" />
      Hiring… ({hidden.length})
    </button>
  );
}

/** Balloon for a background hire: progress while it runs, then the result. */
export function HireBalloon({ job }: { job: HireJob }) {
  const { dismissJob, retryJob, openAgent } = useDesktopWindows();
  // A success balloon closes itself (the agent is in the Agent List by then), so it doesn't sit
  // in front of the fill/settle notes queued behind it. Errors stay until handled.
  useEffect(() => {
    if (job.status !== "done") return;
    const t = setTimeout(() => dismissJob(job.id), DONE_BALLOON_MS);
    return () => clearTimeout(t);
  }, [job.status, job.id, dismissJob]);
  const at = job.step ? HIRE_STEPS.findIndex((s) => s.id === job.step) : -1;
  const blocks = 16;
  const filled = job.status === "done" ? blocks : at < 0 ? 1 : Math.round((blocks * (at + 0.5)) / HIRE_STEPS.length);
  const swap = `${formatAmount(job.draft.amountIn, job.draft.tokenIn)} → ${job.draft.tokenOut.symbol}`;

  return (
    <div
      role="status"
      aria-live="polite"
      className="absolute right-3 bottom-[60px] left-3 z-[160] flex gap-3 border-2 border-[#1d1d1d] bg-[#ffffe1] p-3 text-ink shadow-[4px_4px_0_rgba(0,0,0,.35)] sm:left-auto sm:w-[380px]"
    >
      <span className="h-fit border-2 border-[#1d1d1d]">
        <AgentAvatar name={job.seller} size={32} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 text-base leading-5">
        {job.status === "running" ? (
          <>
            <strong className="break-all">Hiring {job.seller}…</strong>
            <span className="text-sm">{job.step ? NOW[job.step](job.seller) : "Starting"}</span>
            <span
              role="progressbar"
              aria-label={`Hiring ${job.seller}`}
              aria-valuemin={0}
              aria-valuemax={HIRE_STEPS.length}
              aria-valuenow={Math.max(0, at)}
              className="flex h-4 gap-[2px] border-2 border-[#7f9db9] bg-white p-[2px]"
            >
              {Array.from({ length: filled }, (_, i) => (
                <i key={i} className="block h-full w-[9px] bg-go" />
              ))}
            </span>
            <span className="text-xs text-ink-soft">Runs in the background. You can keep using the desktop.</span>
          </>
        ) : job.status === "done" ? (
          <>
            <strong className="flex items-center gap-1.5 break-all">
              <PixelIcon name="check" size={14} className="shrink-0 text-ok-ink" />
              {job.seller} is working for you
            </strong>
            <span className="text-sm">Watching the pool for your {swap} order.</span>
            <button
              type="button"
              onClick={() => {
                openAgent(job.seller, job.agentId, { tab: "chat", orderId: job.orderId });
                dismissJob(job.id);
              }}
              className="min-h-11 self-start text-sm text-[#0b3fb5] underline"
            >
              Open {job.seller}
            </button>
          </>
        ) : (
          <>
            <strong className="flex items-center gap-1.5 break-all">
              <PixelIcon name="cross" size={14} className="shrink-0 text-bad-ink" />
              Couldn&apos;t hire {job.seller}
            </strong>
            <span className="text-sm break-words">{job.error}</span>
            <div className="mt-1 flex gap-2">
              <Button variant="go" onClick={() => retryJob(job.id)} className="text-sm!">
                Try again
              </Button>
            </div>
          </>
        )}
      </div>
      <button
        type="button"
        aria-label={job.status === "running" ? "Hide (the hire keeps running)" : "Close notification"}
        title={job.status === "running" ? "Hide. The hire keeps running." : undefined}
        onClick={() => dismissJob(job.id)}
        className="grid h-11 w-11 shrink-0 place-items-center self-start bg-transparent text-ink"
      >
        <PixelIcon name="close" size={12} />
      </button>
    </div>
  );
}
