"use client";

import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { Address } from "viem";
import { publicEnv } from "@/lib/env";
import { claimUsername, fullName, USERNAME_MAX, validateUsername } from "@/lib/username";
import { Button, Notice, StepCard, type StepState } from "../ui";

export function UsernameStep({
  state,
  smartAccount,
}: {
  state: StepState;
  smartAccount: Address | undefined;
}) {
  const inputId = useId();
  const [label, setLabel] = useState("");
  const check = validateUsername(label);
  const claim = useMutation({
    mutationFn: () => claimUsername({ label, smartAccount: smartAccount! }),
  });

  return (
    <StepCard index={3} title="Choose your username" state={state}>
      <p>
        Your name is an ENS subname under{" "}
        <code className="font-mono">{publicEnv.buyerParentName}</code>. Sellers
        and the Bazaar show this name instead of your address.
      </p>

      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (check.ok && smartAccount) claim.mutate();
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
              disabled={state === "locked"}
              maxLength={USERNAME_MAX}
              autoComplete="off"
              spellCheck={false}
              placeholder="ayush"
              className="min-w-0 flex-1 bg-transparent py-2 font-mono outline-none"
            />
            <span className="shrink-0 font-mono text-ink-soft">
              .{publicEnv.buyerParentName}
            </span>
          </div>
          <Button
            type="submit"
            disabled={state === "locked" || !check.ok || !smartAccount || claim.isPending}
          >
            Claim
          </Button>
        </div>
        {label && !check.ok ? (
          <p className="text-sm text-crimson">{check.reason}</p>
        ) : label ? (
          <p className="text-sm text-moss">
            You will appear as <strong className="font-mono">{fullName(label)}</strong>
          </p>
        ) : null}
      </form>

      {claim.isError ? <Notice tone="warn">{claim.error.message}</Notice> : null}
      <Notice>
        Coming soon: the buyer name registrar is not deployed yet, so Claim
        only checks the name for now. Once it is, the claim will ride along
        with your account deployment in one sponsored user operation.
      </Notice>
    </StepCard>
  );
}
