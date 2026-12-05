"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { Hex } from "viem";
import type { BuyerAccount } from "@/hooks/useBuyerSmartAccount";
import { claimTxKey, useEnsIdentity } from "@/hooks/useUsername";
import {
  ensAppName,
  ensExplorerRegistry,
  etherscanAddress,
  etherscanTx,
} from "@/lib/chain";
import { ensEnv } from "@/lib/env";
import { ExternalLink, Field, StepCard } from "../ui";

export function WelcomeStep({ name, buyer }: { name: string; buyer: BuyerAccount }) {
  const account = buyer.smartAccount!.address;
  const identity = useEnsIdentity(account, name);
  const claimTx = useQueryClient().getQueryData<Hex>(claimTxKey(account));

  return (
    <StepCard index={2} title="You're in" state="done">
      <p className="font-pixel text-3xl leading-tight sm:text-4xl">
        Welcome, <span className="break-all text-crimson">{name}</span>
      </p>

      <p aria-live="polite" className="text-sm">
        {identity.data?.verified ? (
          <span className="text-moss">
            ✓ Resolves on ENS in both directions.
          </span>
        ) : identity.isError ? (
          <span className="text-crimson">Couldn&apos;t reach ENS to confirm. Retrying…</span>
        ) : (
          <span className="text-ink-soft">Confirming on ENS…</span>
        )}{" "}
        <ExternalLink href={ensAppName(name)}>View on ENS</ExternalLink>
      </p>

      <details className="text-sm">
        <summary className="font-pixel cursor-pointer text-ink-soft">
          Advanced details
        </summary>
        <dl className="mt-3 space-y-2">
          <Field label="Account">
            <ExternalLink href={etherscanAddress(account)}>{account}</ExternalLink>
          </Field>
          {buyer.signer ? (
            <Field label="Signer">
              <ExternalLink href={etherscanAddress(buyer.signer)}>
                {buyer.signer}
              </ExternalLink>
            </Field>
          ) : null}
          {claimTx ? (
            <Field label="Claim tx">
              <ExternalLink href={etherscanTx(claimTx)}>{claimTx}</ExternalLink>
            </Field>
          ) : null}
          <Field label="Forward">
            {identity.data?.forwardAddress ?? "…"}
          </Field>
          <Field label="Reverse">{identity.data?.primaryName ?? "…"}</Field>
          {ensEnv.userRegistry ? (
            <Field label="ENS registry">
              <ExternalLink href={ensExplorerRegistry(ensEnv.userRegistry)}>
                {ensEnv.userRegistry}
              </ExternalLink>
            </Field>
          ) : null}
        </dl>
        <p className="mt-3 text-xs text-ink-soft">
          Your account is a MetaMask smart account (Hybrid DeleGator) controlled
          by your login. The name is an ENSv2 subname of {ensEnv.parentName},
          set up together with the account in one sponsored transaction.
        </p>
      </details>
    </StepCard>
  );
}
