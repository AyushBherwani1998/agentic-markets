"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useEffect, useState } from "react";
import { HomeDesktop } from "@/components/desktop/HomeDesktop";
import { LogOnBrand, LogOnShell } from "@/components/retro/LogOnShell";
import { useBuyerSmartAccount } from "@/hooks/useBuyerSmartAccount";
import { useClaimedName, useClaimUsername, useEnsIdentity } from "@/hooks/useUsername";
import { isPrivyConfigured } from "@/lib/env";
import { useLastUser } from "@/lib/last-user";
import { fullName } from "@/lib/username";
import { LogOnScreen } from "./LogOnScreen";
import { MissingEnv } from "./MissingEnv";
import { ScreenNameScreen } from "./ScreenNameScreen";
import { WelcomeScreen, type ClaimPhase } from "./WelcomeScreen";

export function Onboarding() {
  // Privy and wagmi providers are only mounted when the app ID is set, so the
  // hook-based flow must not render without it.
  if (!isPrivyConfigured) return <MissingEnv />;
  return <OnboardingFlow />;
}

/**
 * One user per browser, email only:
 *   not signed in            → log-on screen (New user tile, or the remembered user's tile)
 *   signed in, no name yet   → pick your screen name → welcome (setup) → desktop
 *   signed in, name claimed  → desktop straight away
 */
function OnboardingFlow() {
  const { ready, authenticated, user, logout } = usePrivy();
  const buyer = useBuyerSmartAccount();
  const account = buyer.smartAccount?.address;
  const claimed = useClaimedName(authenticated ? account : undefined);
  const claim = useClaimUsername(buyer.smartAccount);
  const { lastUser, setLastUser } = useLastUser();
  const [setup, setSetup] = useState<{ label: string; attempt: number } | null>(null);

  const email = user?.email?.address;
  const name = authenticated ? (claimed.data ?? null) : null;
  const identityName = setup ? fullName(setup.label) : name;
  const identity = useEnsIdentity(account, identityName);

  // Remember who uses this browser, for the returning-user tile.
  useEffect(() => {
    if (name && email && (lastUser?.name !== name || lastUser?.email !== email)) {
      setLastUser({ name, email });
    }
  }, [name, email, lastUser, setLastUser]);

  async function logOff() {
    setSetup(null);
    claim.reset();
    await logout();
  }

  if (!ready) return <StatusScreen message="Starting JobHook…" slowHint />;

  if (!authenticated) {
    return <LogOnScreen lastUser={lastUser} onForgetUser={() => setLastUser(null)} />;
  }

  if (setup) {
    const phase: ClaimPhase = claim.isError ? "error" : claim.isSuccess ? "success" : "pending";
    return (
      <WelcomeScreen
        key={setup.attempt}
        name={fullName(setup.label)}
        phase={phase}
        errorMessage={claim.error?.message}
        verified={identity.data?.verified === true}
        transactionHash={claim.data?.transactionHash}
        onRetry={() => {
          setSetup({ label: setup.label, attempt: setup.attempt + 1 });
          claim.mutate(setup.label);
        }}
        onPickAnother={() => {
          claim.reset();
          setSetup(null);
        }}
        onStart={() => setSetup(null)}
      />
    );
  }

  const accountLoading = !buyer.smartAccount && !buyer.account.isError;
  const nameLoading = claimed.isPending && claimed.fetchStatus !== "idle";
  if (accountLoading || nameLoading) {
    return <StatusScreen message="Loading your personal settings…" />;
  }

  if (name) {
    return (
      <HomeDesktop name={name} verified={identity.data?.verified === true} onLogOff={() => void logOff()} />
    );
  }

  return (
    <ScreenNameScreen
      buyer={buyer}
      email={email}
      checkingExisting={nameLoading}
      onBack={() => void logOff()}
      onNext={(label) => {
        setSetup({ label, attempt: 0 });
        claim.mutate(label);
      }}
    />
  );
}

/** Log-on backdrop with a single status line, like "loading your personal settings". */
function StatusScreen({ message, slowHint = false }: { message: string; slowHint?: boolean }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!slowHint) return;
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(timer);
  }, [slowHint]);

  return (
    <LogOnShell
      left={<LogOnBrand />}
      right={
        <div className="flex flex-col gap-3">
          <p aria-live="polite" className="m-0 text-2xl leading-8">
            {message}
            <span aria-hidden className="rt-caret">_</span>
          </p>
          {slow ? (
            <p className="m-0 max-w-md border-2 border-bar bg-white px-3 py-2 text-base leading-6 text-ink">
              Privy hasn&apos;t loaded yet. Check that <code className="font-mono text-lg">NEXT_PUBLIC_PRIVY_APP_ID</code>{" "}
              is valid and that this address is in Privy&apos;s allowed domains. The browser console has details.
            </p>
          ) : null}
        </div>
      }
    />
  );
}
