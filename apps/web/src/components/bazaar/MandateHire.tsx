"use client";

import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/retro/Button";
import { PixelIcon } from "@/components/retro/PixelIcon";
import type { MandateSpawned } from "@/hooks/useHire";
import { formatAmount, formatUsdc } from "@/lib/bazaar";
import { ensAppName } from "@/lib/chain";
import { MANDATE_DURATIONS, MANDATE_INTERVALS, type MandateDraft } from "@/lib/jobhook/mandates";

export type HireMode = "order" | "mandate";

/** The mandate inputs as typed (USDC amounts as strings). */
export type MandateFormState = {
  amount: string;
  maxLoss: string;
  /** The buyer typed a loss budget: stop following the 0.5% default. */
  lossEdited: boolean;
  durationSeconds: number;
  intervalSeconds: number;
};

const label = (list: { label: string; seconds: number }[], seconds: number) =>
  list.find((d) => d.seconds === seconds)?.label ?? `${Math.round(seconds / 60)} minutes`;

export const durationLabel = (seconds: number) => label(MANDATE_DURATIONS, seconds);
export const intervalLabel = (seconds: number) => label(MANDATE_INTERVALS, seconds);

/** One-time deposit (a JobMarket order) or Manage over time (a JobMandates mandate). */
export function ModeChooser({
  mode,
  onChange,
  seller,
  feePerDay,
  checking,
}: {
  mode: HireMode;
  onChange: (m: HireMode) => void;
  seller: string;
  /** USDC base units per day; 0n: the seller doesn't offer mandates; undefined: still reading. */
  feePerDay: bigint | undefined;
  checking: boolean;
}) {
  const name = useId();
  const offered = Boolean(feePerDay && feePerDay > 0n);
  const option = (value: HireMode, title: string, text: ReactNode, disabled = false) => (
    <label
      className={`flex min-h-11 flex-1 items-start gap-2.5 border-2 px-3 py-2 ${
        mode === value ? "border-[#0b3fb5] bg-[#eef3fd]" : "border-[#b9b5a2] bg-white"
      } ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={mode === value}
        disabled={disabled}
        onChange={() => onChange(value)}
        className="mt-1 h-4 w-4 shrink-0 accent-[#0b3fb5]"
      />
      <span className="flex flex-col gap-0.5">
        <b className="text-base">{title}</b>
        <span className="text-sm leading-5 text-[#444]">{text}</span>
      </span>
    </label>
  );
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0 sm:flex-row">
      <legend className="sr-only">How should {seller} work for you?</legend>
      {option("order", "One-time deposit", "It deposits once in the best vault, before a deadline. Flat fee per job.")}
      {option(
        "mandate",
        "Manage over time",
        checking ? (
          "Checking whether this agent offers it…"
        ) : offered ? (
          <>
            It keeps your USDC in the best vault and moves it when a better one appears, until the end you pick.{" "}
            <b>{formatUsdc(feePerDay!)} per day</b>, prepaid; cancel any time.
          </>
        ) : (
          `${seller} doesn't offer this yet.`
        ),
        !offered,
      )}
    </fieldset>
  );
}

/** Amount, duration, loss budget and run interval for a mandate, with the prepaid fee. */
export function MandateForm({
  form,
  onChange,
  draft,
  error,
  fee,
  feePerDay,
}: {
  form: MandateFormState;
  onChange: (patch: Partial<MandateFormState>) => void;
  draft: MandateDraft | undefined;
  error: string | undefined;
  /** JobMandates.quote for the duration, USDC base units; undefined while reading. */
  fee: bigint | undefined;
  feePerDay: bigint | undefined;
}) {
  const ids = { amount: useId(), loss: useId(), duration: useId(), interval: useId() };
  const input = "rt-inset min-w-0 px-2 py-1 font-mono text-base outline-none";
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-[150px_minmax(0,1fr)] items-center gap-x-4 gap-y-3 leading-5">
        <label htmlFor={ids.amount} className="text-[#333]">
          Amount to manage:
        </label>
        <span className="flex items-center gap-2">
          <input
            id={ids.amount}
            inputMode="decimal"
            value={form.amount}
            onChange={(e) => onChange({ amount: e.target.value })}
            className={`${input} w-36`}
          />
          USDC
        </span>
        <label htmlFor={ids.duration} className="text-[#333]">
          For:
        </label>
        <select
          id={ids.duration}
          value={form.durationSeconds}
          onChange={(e) => onChange({ durationSeconds: Number(e.target.value) })}
          className={`${input} w-44`}
        >
          {MANDATE_DURATIONS.map((d) => (
            <option key={d.seconds} value={d.seconds}>
              {d.label}
            </option>
          ))}
        </select>
        <label htmlFor={ids.loss} className="text-[#333]">
          Max loss, in total:
        </label>
        <span className="flex flex-wrap items-center gap-2">
          <input
            id={ids.loss}
            inputMode="decimal"
            value={form.maxLoss}
            onChange={(e) => onChange({ maxLoss: e.target.value, lossEdited: true })}
            className={`${input} w-36`}
          />
          USDC
          <span className="text-xs text-ink-soft">{form.lossEdited ? "" : "(0.5% of the amount)"}</span>
        </span>
        <label htmlFor={ids.interval} className="text-[#333]">
          At most one run every:
        </label>
        <select
          id={ids.interval}
          value={form.intervalSeconds}
          onChange={(e) => onChange({ intervalSeconds: Number(e.target.value) })}
          className={`${input} w-44`}
        >
          {MANDATE_INTERVALS.map((d) => (
            <option key={d.seconds} value={d.seconds}>
              {d.label}
            </option>
          ))}
        </select>
        <span className="text-[#333]">Prepaid fee:</span>
        <span>
          {fee === undefined ? (
            "…"
          ) : (
            <>
              <b>{formatUsdc(fee)}</b>
              {feePerDay ? <span className="text-sm text-[#444]"> ({formatUsdc(feePerDay)} per day)</span> : null}
            </>
          )}
        </span>
      </div>
      {error ? (
        <p role="alert" className="m-0 border-2 border-bar bg-white p-2 text-sm">
          {error}
        </p>
      ) : draft ? (
        <MandateLimits draft={draft} fee={fee} />
      ) : null}
    </div>
  );
}

/** The mandate's limits in plain words. */
export function MandateLimits({ draft, fee }: { draft: MandateDraft; fee?: bigint }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 border-2 border-[#7f9db9] bg-white p-3 text-sm leading-5">
      <Allow>
        The agent may move <b>at most {formatAmount(draft.cap, draft.asset)}</b> out of your account per run.
      </Allow>
      <Allow>
        Your total value (USDC in your account plus the vaults it uses) <b>can&apos;t drop more than {formatAmount(draft.maxLoss, draft.asset)}</b>{" "}
        over the whole mandate. A run that would go further reverts.
      </Allow>
      <Allow>
        It acts at most once every <b>{intervalLabel(draft.minInterval)}</b>, for <b>{durationLabel(draft.durationSeconds)}</b>.
      </Allow>
      <Allow>
        <b>Cancel any time</b> and get the unused part of the {fee === undefined ? "fee" : formatUsdc(fee)} fee back.
      </Allow>
    </ul>
  );
}

export function MandatePermissionPage({
  seller,
  draft,
  spawned,
  fee,
}: {
  seller: string;
  draft: MandateDraft;
  spawned: MandateSpawned;
  fee: bigint | undefined;
}) {
  const [details, setDetails] = useState(false);
  const executor = spawned.name;
  const cap = formatAmount(draft.cap, draft.asset);
  const loss = formatAmount(draft.maxLoss, draft.asset);
  return (
    <>
      <fieldset className="m-0 border-2 border-[#b9b5a2] px-4 pt-2 pb-3.5">
        <legend className="px-1.5 text-sm font-semibold text-[#0b3fb5]">Your executor</legend>
        <p className="m-0 text-[17px] leading-6">
          <a href={ensAppName(executor)} target="_blank" rel="noopener noreferrer" className="font-mono underline">
            {executor}
          </a>{" "}
          manages your USDC on behalf of {seller}. Your signature lets it, again and again until the end:
        </p>
        <ul className="m-0 mt-2 flex list-none flex-col gap-1.5 p-0 text-[17px] leading-6">
          <Allow>
            move <b>at most {cap}</b> of USDC out of your account per run
          </Allow>
          <Allow>
            while your total value drops <b>no more than {loss}</b> over the whole mandate
          </Allow>
          <Allow>
            at most once every <b>{intervalLabel(draft.minInterval)}</b>, for <b>{durationLabel(draft.durationSeconds)}</b>
          </Allow>
          <Allow>
            only by <b className="font-mono">{executor}</b>
          </Allow>
        </ul>
        <p className="m-0 mt-2 text-sm text-[#444]">
          The {fee === undefined ? "" : `${formatUsdc(fee)} `}fee is prepaid to JobMandates and paid out to {seller} as time passes. Cancel any time
          and the unused part comes back to you.
        </p>
        <div className="mt-3 flex justify-end">
          <Button aria-expanded={details} onClick={() => setDetails((v) => !v)}>
            {details ? "Hide details" : "Details…"}
          </Button>
        </div>
      </fieldset>
      {details ? (
        <div className="rt-inset flex flex-col gap-2 p-3">
          <strong className="text-sm text-bad-ink">It can&apos;t</strong>
          <Point>Move more than {cap} out of your account in one run, or touch any other token</Point>
          <Point>Lose more than {loss} of your total value, summed over every run: that run reverts</Point>
          <Point>Send your ETH. It may call any contract, but every run&apos;s result is checked</Point>
          <Point>Act after the end, after you cancel, or after you revoke the executor</Point>
          <span className="text-xs leading-4 text-ink-soft">
            Technically: a MetaMask delegation (ERC-7710) to {spawned.executor.slice(0, 10)}… with caveats JobMarketEnforcer (mandate),
            ERC20BalanceChange (≤ {cap} out per run), Timestamp and Redeemer. No call limit: JobMandates counts the runs, keeps them
            apart and charges every drop in value to the loss budget.
          </span>
        </div>
      ) : null}
      <p className="m-0 mt-auto flex items-center gap-2 text-sm text-[#444]">
        <PixelIcon name="power" size={16} className="shrink-0 text-danger" />
        Cancel the mandate any time, or revoke the executor with the Kill switch.
      </p>
    </>
  );
}

function Allow({ children }: { children: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5">
      <PixelIcon name="check" size={16} className="mt-0.5 shrink-0 text-ok-ink" />
      <span>{children}</span>
    </li>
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
