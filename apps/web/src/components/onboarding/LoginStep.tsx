"use client";

import { usePrivy, useWallets } from "@privy-io/react-auth";
import { useEffect, useState } from "react";
import { etherscanAddress } from "@/lib/chain";
import {
  Button,
  ExternalLink,
  Field,
  Notice,
  StepCard,
  type StepState,
} from "../ui";

function describeUser(user: ReturnType<typeof usePrivy>["user"]) {
  if (!user) return undefined;
  return (
    user.email?.address ??
    user.google?.email ??
    (user.twitter?.username ? `@${user.twitter.username}` : undefined) ??
    user.discord?.username ??
    user.id
  );
}

export function LoginStep({ state }: { state: StepState }) {
  const { ready, authenticated, user, login, logout } = usePrivy();
  const { wallets } = useWallets();
  const embedded = wallets.find((w) => w.walletClientType === "privy");
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (ready) return;
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(timer);
  }, [ready]);

  if (!ready) {
    return (
      <StepCard index={1} title="Arrive at the Bazaar" state={state}>
        <p>Opening the gates…</p>
        {slow ? (
          <Notice tone="warn">
            Privy has not loaded yet. Check that{" "}
            <code className="font-mono">NEXT_PUBLIC_PRIVY_APP_ID</code> is a
            valid app ID and that this origin is listed under allowed domains
            in the Privy dashboard. The browser console has details.
          </Notice>
        ) : null}
      </StepCard>
    );
  }

  return (
    <StepCard index={1} title="Arrive at the Bazaar" state={state}>
      {authenticated ? (
        <>
          <dl className="space-y-2">
            <Field label="Signed in as">{describeUser(user)}</Field>
            <Field label="Signer wallet">
              {embedded ? (
                <ExternalLink href={etherscanAddress(embedded.address)}>
                  {embedded.address}
                </ExternalLink>
              ) : (
                "Creating your embedded wallet…"
              )}
            </Field>
          </dl>
          <p className="text-ink-soft">
            Your Privy embedded wallet only signs for your smart account. It
            never needs ETH.
          </p>
          <Button variant="secondary" onClick={logout}>
            Leave
          </Button>
        </>
      ) : (
        <>
          <p>
            Sign in with email or a social account. No extension, no seed
            phrase, no gas.
          </p>
          <Button onClick={login}>Sign in</Button>
        </>
      )}
    </StepCard>
  );
}
