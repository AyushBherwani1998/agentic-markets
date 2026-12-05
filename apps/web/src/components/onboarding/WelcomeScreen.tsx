"use client";

import { useEffect, useId, useState } from "react";
import { Button } from "@/components/retro/Button";
import { LogOnShell } from "@/components/retro/LogOnShell";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { NoteAvatar } from "@/components/retro/Tile";
import { Dialog } from "@/components/retro/Window";
import { ensAppName, etherscanTx } from "@/lib/chain";

const SEGMENTS = 18;
const STEP_MS = 3500; // rough pacing while the single user operation is pending
const VERIFY_GRACE_MS = 20_000;

export type ClaimPhase = "pending" | "error" | "success";

/**
 * The "welcome" screen shown while one sponsored user operation creates the
 * account, claims the name and sets it as the primary name, then while the
 * Universal Resolver confirms it both ways.
 */
export function WelcomeScreen({
  name,
  phase,
  errorMessage,
  verified,
  transactionHash,
  onRetry,
  onPickAnother,
  onStart,
}: {
  name: string;
  phase: ClaimPhase;
  errorMessage?: string;
  verified: boolean;
  transactionHash?: string;
  onRetry: () => void;
  onPickAnother: () => void;
  onStart: () => void;
}) {
  const [tick, setTick] = useState(0);
  const [verifySlow, setVerifySlow] = useState(false);
  const dialogTitleId = useId();

  useEffect(() => {
    if (phase !== "pending") return;
    const timer = setInterval(() => setTick((t) => t + 1), STEP_MS);
    return () => clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    if (phase !== "success" || verified) return;
    const timer = setTimeout(() => setVerifySlow(true), VERIFY_GRACE_MS);
    return () => clearTimeout(timer);
  }, [phase, verified]);

  // Steps done: the op is atomic, so while it's pending we only advance a
  // visual estimate (never past step 3); success marks the first three done.
  const done = phase === "success" ? (verified ? 4 : 3) : Math.min(tick, 2);
  const finished = done === 4;

  const label = name.split(".")[0];
  const steps = [
    "Creating your account",
    `Claiming ${name}`,
    "Setting it as your name",
    "Checking it on ENS",
  ];
  const filled = Math.round((done / 4) * SEGMENTS);

  const headline = finished
    ? "You're all set. ✓ Verified on ENS both ways."
    : phase === "error"
      ? "Setup stopped."
      : "Setting up your account…";

  return (
    <LogOnShell
      left={
        <p className="rt-shadow-text m-0 text-7xl leading-none font-bold italic sm:text-8xl lg:text-[104px]">
          welcome
        </p>
      }
      right={
        <div className="flex max-w-[480px] flex-col gap-4">
          <div className="flex items-center gap-4">
            <NoteAvatar label={label} />
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-2xl leading-7 font-semibold break-all">{name}</span>
              <span aria-live="polite" className="text-base">
                {headline}
              </span>
            </div>
          </div>

          <div
            role="progressbar"
            aria-label="Account setup"
            aria-valuemin={0}
            aria-valuemax={4}
            aria-valuenow={done}
            aria-valuetext={finished ? "Done" : steps[Math.min(done, 3)]}
            className="flex w-full max-w-[420px] gap-1 border-[3px] border-bar bg-white p-1"
          >
            {Array.from({ length: SEGMENTS }, (_, i) => (
              <span key={i} className={`h-5 flex-1 ${i < filled ? "bg-go" : "bg-white"}`} />
            ))}
          </div>

          <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
            {steps.map((step, i) => {
              const isDone = i < done;
              const isCurrent = i === done && !finished && phase !== "error";
              return (
                <li key={step} className={`flex items-center gap-3 text-lg leading-6 ${isDone || isCurrent ? "" : "opacity-70"}`}>
                  <span
                    aria-hidden
                    className={`grid h-5 w-5 shrink-0 place-items-center border-2 border-white ${
                      isDone ? "bg-go" : isCurrent ? "bg-amber" : "bg-transparent"
                    }`}
                  >
                    {isDone ? <PixelIcon name="check" size={12} className="text-white" /> : null}
                  </span>
                  <span>
                    {step}
                    {isCurrent ? "…" : ""}
                    <span className="sr-only">{isDone ? " (done)" : isCurrent ? " (in progress)" : ""}</span>
                  </span>
                </li>
              );
            })}
          </ol>

          {phase === "success" ? (
            <div className="flex flex-wrap items-center gap-4 pt-1">
              {finished || verifySlow ? (
                <Button variant="go" onClick={onStart} className="text-lg">
                  Start hiring agents
                  <PixelIcon name="arrowRight" size={18} />
                </Button>
              ) : null}
              <a href={ensAppName(name)} target="_blank" rel="noopener noreferrer" className="text-base text-white underline underline-offset-4">
                View on ENS
              </a>
              {transactionHash ? (
                <a href={etherscanTx(transactionHash)} target="_blank" rel="noopener noreferrer" className="text-base text-white underline underline-offset-4">
                  Transaction
                </a>
              ) : null}
              {verifySlow && !finished ? (
                <span className="rt-pill text-ink">ENS is slow to confirm. You can continue.</span>
              ) : null}
            </div>
          ) : null}

          {phase === "error" ? (
            <Dialog
              title="Setup didn't finish"
              titleId={dialogTitleId}
              actions={
                <>
                  <Button onClick={onPickAnother}>Pick another name</Button>
                  <Button variant="go" onClick={onRetry} autoFocus>
                    Retry
                  </Button>
                </>
              }
            >
              <p className="m-0">{errorMessage || "Something went wrong while setting up your account."}</p>
              <p className="m-0 text-ink-soft">Nothing was changed. The setup runs as one step, so you can safely try again.</p>
            </Dialog>
          ) : null}
        </div>
      }
      bottomRight="One sponsored transaction. Gas is on us. Usually 10 to 20 seconds."
    />
  );
}
