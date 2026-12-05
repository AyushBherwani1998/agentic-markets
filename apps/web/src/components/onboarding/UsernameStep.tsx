"use client";

import { useId, useState } from "react";
import { useBundlerStatus, type BuyerAccount } from "@/hooks/useBuyerSmartAccount";
import {
  useClaimUsername,
  useRegistrarParent,
  useUsernameAvailability,
} from "@/hooks/useUsername";
import { ensEnv, isEnsConfigured } from "@/lib/env";
import { fullName, USERNAME_MAX, validateUsername } from "@/lib/username";
import { Button, Notice, StepCard, type StepState } from "../ui";

export function UsernameStep({
  state,
  buyer,
  checkingExisting,
}: {
  state: StepState;
  buyer: BuyerAccount;
  checkingExisting: boolean;
}) {
  const inputId = useId();
  const statusId = useId();
  const [label, setLabel] = useState("");
  const check = validateUsername(label);
  const availability = useUsernameAvailability(label);
  const registrarParent = useRegistrarParent();
  const bundler = useBundlerStatus();
  const claim = useClaimUsername(buyer.smartAccount);

  const locked = state === "locked";
  const parentMismatch =
    registrarParent.data !== undefined && registrarParent.data !== ensEnv.parentName;
  const isAvailable =
    check.ok && availability.settled && availability.data === true;
  const sponsorshipDown = bundler.data !== undefined && !bundler.data.sponsorshipAvailable;
  const accountReady = Boolean(buyer.smartAccount);

  const canContinue =
    !locked &&
    isEnsConfigured &&
    !parentMismatch &&
    isAvailable &&
    accountReady &&
    !sponsorshipDown &&
    !checkingExisting &&
    !claim.isPending;

  return (
    <StepCard index={2} title="Choose your username" state={state}>
      <p>
        This is how sellers and agents will know you on JobHook. It&apos;s an
        ENS name, so it also works in other Ethereum apps.
      </p>

      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (canContinue) claim.mutate(label);
        }}
      >
        <label htmlFor={inputId} className="font-pixel block text-ink-soft">
          Username
        </label>
        <div className="flex flex-wrap items-stretch gap-2">
          <div className="pixel-border flex min-w-0 flex-1 items-center bg-parchment px-3">
            <input
              id={inputId}
              value={label}
              onChange={(event) => {
                setLabel(event.target.value.toLowerCase().trim());
                claim.reset();
              }}
              disabled={locked || claim.isPending}
              maxLength={USERNAME_MAX}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="ayush"
              aria-describedby={statusId}
              className="min-w-0 flex-1 bg-transparent py-2 font-mono outline-none"
            />
            <span className="shrink-0 font-mono text-ink-soft">
              .{ensEnv.parentName}
            </span>
          </div>
          <Button type="submit" disabled={!canContinue}>
            {claim.isPending ? "Setting up…" : "Continue"}
          </Button>
        </div>
        <p id={statusId} aria-live="polite" className="min-h-6 text-sm">
          <AvailabilityLine
            label={label}
            check={check}
            availability={availability}
            enabled={isEnsConfigured && !locked}
          />
        </p>
      </form>

      {claim.isPending ? (
        <Notice>
          Claiming <strong className="font-mono">{fullName(label)}</strong> and
          setting up your account. This usually takes 10 to 20 seconds.
        </Notice>
      ) : null}
      {claim.isError ? (
        <Notice tone="error">Couldn&apos;t claim that name: {claim.error.message}</Notice>
      ) : null}

      {!locked && !isEnsConfigured ? (
        <Notice tone="warn">
          Usernames aren&apos;t live on this deployment yet. Set{" "}
          <code className="font-mono">NEXT_PUBLIC_ENS_SUBNAME_REGISTRAR</code>{" "}
          after running the ENS deploy scripts (see docs/ens.md).
        </Notice>
      ) : null}
      {parentMismatch ? (
        <Notice tone="error">
          Configuration mismatch: the registrar issues names under{" "}
          <code className="font-mono">{registrarParent.data}</code> but{" "}
          <code className="font-mono">NEXT_PUBLIC_ENS_PARENT_NAME</code> is{" "}
          <code className="font-mono">{ensEnv.parentName}</code>.
        </Notice>
      ) : null}
      {!locked && sponsorshipDown ? (
        <Notice tone="warn">
          Sign-up is paused: {bundler.data?.reason}
        </Notice>
      ) : null}
      {!locked && bundler.isError ? (
        <Notice tone="warn">Couldn&apos;t reach the sign-up service. Try again shortly.</Notice>
      ) : null}
      {!locked && buyer.account.isError ? (
        <Notice tone="error">
          Couldn&apos;t prepare your account: {buyer.account.error.message}
        </Notice>
      ) : null}
    </StepCard>
  );
}

function AvailabilityLine({
  label,
  check,
  availability,
  enabled,
}: {
  label: string;
  check: ReturnType<typeof validateUsername>;
  availability: ReturnType<typeof useUsernameAvailability>;
  enabled: boolean;
}) {
  if (!label) return null;
  if (!check.ok) return <span className="text-crimson">{check.reason}</span>;
  if (!enabled) return null;
  if (!availability.settled || availability.isFetching) {
    return <span className="text-ink-soft">Checking {fullName(label)}…</span>;
  }
  if (availability.isError) {
    return (
      <span className="text-crimson">
        Couldn&apos;t check availability.{" "}
        <button
          type="button"
          className="underline"
          onClick={() => availability.refetch()}
        >
          Retry
        </button>
      </span>
    );
  }
  if (availability.data === true) {
    return (
      <span className="text-moss">
        ✓ <strong className="font-mono">{fullName(label)}</strong> is available
      </span>
    );
  }
  if (availability.data === false) {
    return (
      <span className="text-crimson">
        ✗ <strong className="font-mono">{fullName(label)}</strong> is taken or reserved
      </span>
    );
  }
  return null;
}
