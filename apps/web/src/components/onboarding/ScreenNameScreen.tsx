"use client";

import { useId, useState, type FormEvent, type ReactNode } from "react";
import { NavButton } from "@/components/retro/Button";
import { LogOnShell } from "@/components/retro/LogOnShell";
import { PixelIcon } from "@/components/retro/PixelIcon";
import { NoteAvatar } from "@/components/retro/Tile";
import { useBundlerStatus, type BuyerAccount } from "@/hooks/useBuyerSmartAccount";
import { useRegistrarParent, useUsernameAvailability } from "@/hooks/useUsername";
import { ensEnv, isEnsConfigured } from "@/lib/env";
import { maskEmail } from "@/lib/last-user";
import { fullName, USERNAME_MAX, USERNAME_MIN } from "@/lib/username";

const CHARS = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** First-run setup page: pick the ENS screen name, then Next. */
export function ScreenNameScreen({
  buyer,
  email,
  checkingExisting,
  onBack,
  onNext,
}: {
  buyer: BuyerAccount;
  email: string | undefined;
  checkingExisting: boolean;
  onBack: () => void;
  onNext: (label: string) => void;
}) {
  const [label, setLabel] = useState("");
  const inputId = useId();
  const statusId = useId();
  const availability = useUsernameAvailability(label);
  const registrarParent = useRegistrarParent();
  const bundler = useBundlerStatus();

  const lengthOk = label.length >= USERNAME_MIN && label.length <= USERNAME_MAX;
  const charsOk = label.length > 0 && CHARS.test(label) && !label.includes("--");
  const formatOk = lengthOk && charsOk;
  const checking = formatOk && isEnsConfigured && (!availability.settled || availability.isFetching);
  const available = formatOk && availability.settled && availability.data === true;
  const taken = formatOk && availability.settled && availability.data === false;

  const parentMismatch =
    registrarParent.data !== undefined && registrarParent.data !== ensEnv.parentName;
  const sponsorshipDown = bundler.data !== undefined && !bundler.data.sponsorshipAvailable;
  const accountReady = Boolean(buyer.smartAccount);

  const canNext =
    isEnsConfigured &&
    !parentMismatch &&
    available &&
    accountReady &&
    !sponsorshipDown &&
    !checkingExisting;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (canNext) onNext(label);
  }

  let status: ReactNode = null;
  if (label && !lengthOk) {
    status = (
      <Pill bad>{label.length < USERNAME_MIN ? `At least ${USERNAME_MIN} characters.` : `At most ${USERNAME_MAX} characters.`}</Pill>
    );
  } else if (label && !charsOk) {
    status = <Pill bad>Use a–z, 0–9 and single hyphens, not at the start or end.</Pill>;
  } else if (checking) {
    status = <Pill>Checking {fullName(label)}…</Pill>;
  } else if (availability.isError && formatOk) {
    status = (
      <Pill bad>
        Couldn&apos;t check that name.{" "}
        <button type="button" className="underline" onClick={() => availability.refetch()}>
          Retry
        </button>
      </Pill>
    );
  } else if (available) {
    status = <Pill ok>✓ {fullName(label)} is available</Pill>;
  } else if (taken) {
    status = <Pill bad>✗ {fullName(label)} is taken or reserved</Pill>;
  }

  const notices: ReactNode[] = [];
  if (!isEnsConfigured)
    notices.push(
      <>
        Screen names aren&apos;t live on this deployment yet. Set{" "}
        <code className="font-mono text-base">NEXT_PUBLIC_ENS_SUBNAME_REGISTRAR</code> (see docs/ens.md).
      </>,
    );
  if (parentMismatch)
    notices.push(
      <>
        Configuration mismatch: the registrar issues names under <b>{registrarParent.data}</b> but{" "}
        <code className="font-mono text-base">NEXT_PUBLIC_ENS_PARENT_NAME</code> is <b>{ensEnv.parentName}</b>.
      </>,
    );
  if (sponsorshipDown) notices.push(<>Sign-up is paused: {bundler.data?.reason}</>);
  if (bundler.isError) notices.push(<>Couldn&apos;t reach the sign-up service. Try again shortly.</>);
  if (buyer.account.isError)
    notices.push(<>Couldn&apos;t prepare your account: {buyer.account.error.message}</>);

  return (
    <LogOnShell
      topRight={email ? `Signed in as ${maskEmail(email)}` : " "}
      bottomLeft={
        <NavButton icon="arrowLeft" tone="blue" iconSide="left" onClick={onBack}>
          Back
        </NavButton>
      }
      bottomRight={
        <NavButton
          type="submit"
          form="screen-name-form"
          icon="arrowRight"
          disabled={!canNext}
          aria-describedby={statusId}
        >
          Next
        </NavButton>
      }
    >
      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-10 px-4 py-10 md:flex-row md:px-10 md:py-14 lg:px-20">
        <form id="screen-name-form" onSubmit={submit} className="flex flex-1 flex-col gap-5" noValidate>
          <h1 className="rt-shadow-text m-0 text-4xl leading-tight font-bold sm:text-5xl">
            Pick your screen name
          </h1>
          <p className="m-0 max-w-xl text-lg leading-7">
            This is how sellers and agents will know you. It&apos;s a real ENS name, so other
            Ethereum apps show it instead of your address.
          </p>

          <div className="flex flex-col gap-2">
            <label htmlFor={inputId} className="text-lg font-semibold">
              Screen name
            </label>
            <div className="flex w-full max-w-[540px] items-stretch border-[3px] border-bar bg-white shadow-[4px_4px_0_var(--color-bar)]">
              <input
                id={inputId}
                value={label}
                onChange={(e) => setLabel(e.target.value.toLowerCase().trim())}
                maxLength={USERNAME_MAX}
                autoComplete="off"
                autoCapitalize="none"
                autoFocus
                spellCheck={false}
                placeholder="yourname"
                aria-describedby={statusId}
                aria-invalid={label && (!formatOk || taken) ? true : undefined}
                className="h-12 min-w-0 flex-1 border-0 bg-transparent px-3 font-mono text-[24px] text-ink outline-none"
              />
              <span className="flex items-center border-l-2 border-divider bg-[#eef2fb] px-3 font-mono text-[24px] text-ink-soft">
                .{ensEnv.parentName}
              </span>
            </div>
            <p id={statusId} aria-live="polite" className="m-0 mt-1 min-h-8">
              {status}
            </p>
          </div>

          <ul className="m-0 flex list-none flex-col gap-2 p-0 text-base">
            <Rule ok={label ? lengthOk : null}>
              {USERNAME_MIN} to {USERNAME_MAX} characters
            </Rule>
            <Rule ok={label ? charsOk : null}>Lowercase letters, numbers and single hyphens</Rule>
            <Rule ok={label && formatOk ? (checking ? null : available) : null}>Not taken yet</Rule>
            <Rule ok="note">Permanent. It can&apos;t be changed or transferred later.</Rule>
          </ul>

          {notices.length ? (
            <div role="alert" className="flex max-w-xl flex-col gap-2">
              {notices.map((n, i) => (
                <p key={i} className="m-0 border-2 border-bar bg-white px-3 py-2 text-base leading-6 text-bad-ink">
                  {n}
                </p>
              ))}
            </div>
          ) : null}
        </form>

        <aside className="flex w-full flex-col gap-3 md:mt-24 md:w-[340px]">
          <span className="text-base">Your user tile</span>
          <div className="flex items-center gap-4 border-[3px] border-bar bg-tile p-3.5 shadow-[inset_0_3px_0_var(--color-tile-edge)]">
            <NoteAvatar label={label} />
            <div className="flex min-w-0 flex-col gap-1">
              <span className="text-2xl leading-7 font-semibold break-all">
                {(label || "yourname") + "." + ensEnv.parentName}
              </span>
              <span className="text-base">Buyer on JobHook</span>
            </div>
          </div>
          {checkingExisting ? <span className="text-base">Checking your account…</span> : null}
        </aside>
      </div>
    </LogOnShell>
  );
}

function Pill({ children, ok, bad }: { children: ReactNode; ok?: boolean; bad?: boolean }) {
  return (
    <span className={`rt-pill ${ok ? "text-ok-ink" : bad ? "text-bad-ink" : "text-ink"}`}>{children}</span>
  );
}

function Rule({ ok, children }: { ok: boolean | null | "note"; children: ReactNode }) {
  const color =
    ok === "note" ? "bg-amber" : ok === true ? "bg-go" : ok === false ? "bg-danger" : "bg-transparent";
  return (
    <li className="flex items-center gap-3 leading-6">
      <span aria-hidden className={`grid h-4 w-4 shrink-0 place-items-center border-2 border-white ${color}`}>
        {ok === true ? <PixelIcon name="check" size={10} className="text-white" /> : null}
      </span>
      <span>
        {children}
        {ok === true ? <span className="sr-only"> (done)</span> : ok === false ? <span className="sr-only"> (not yet)</span> : null}
      </span>
    </li>
  );
}
