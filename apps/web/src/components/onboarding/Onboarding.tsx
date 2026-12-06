"use client";

import { useCreateWallet, usePrivy, useWallets } from "@privy-io/react-auth";
import { useEffect, useRef, useState } from "react";
import { HomeDesktop } from "@/components/desktop/HomeDesktop";
import { Button } from "@/components/retro/Button";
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

// A claim in flight survives a reload: we remember it for this tab and, instead
// of showing the name picker again, wait for the name to appear on-chain.
const PENDING_KEY = "jobhook:pending-claim";
const RESUME_MS = 120_000;
type PendingClaim = { label: string; account: string; at: number };

function readPending(): PendingClaim | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_KEY);
    const p = raw ? (JSON.parse(raw) as Partial<PendingClaim>) : null;
    return p && typeof p.label === "string" && typeof p.account === "string" && typeof p.at === "number"
      ? { label: p.label, account: p.account, at: p.at }
      : null;
  } catch {
    return null;
  }
}

function writePending(value: PendingClaim | null) {
  try {
    if (value) window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(value));
    else window.sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // storage blocked: a reload just shows the name picker again
  }
}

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
  const wallet = useEnsureEmbeddedWallet(ready && authenticated);
  const claimed = useClaimedName(authenticated ? account : undefined);
  const claim = useClaimUsername(buyer.smartAccount);
  const { lastUser, setLastUser } = useLastUser();
  const [setup, setSetup] = useState<{ label: string; attempt: number } | null>(null);
  const [resume, setResume] = useState<PendingClaim | null>(readPending);

  const email = user?.email?.address;
  const name = authenticated ? (claimed.data ?? null) : null;
  // The claim can return the account's existing name instead of the typed one.
  const setupName = claim.data?.name ?? (setup ? fullName(setup.label) : null);
  const identityName = setup ? setupName : name;
  const identity = useEnsIdentity(account, identityName);
  const resumeActive =
    resume !== null &&
    !setup &&
    !name &&
    account !== undefined &&
    resume.account.toLowerCase() === account.toLowerCase();

  // Forget the pending claim once it's settled one way or the other.
  useEffect(() => {
    if (name || claim.isSuccess || claim.isError) writePending(null);
  }, [name, claim.isSuccess, claim.isError]);

  // After a reload mid-claim: poll for the name, give up after RESUME_MS.
  const refetchClaimed = claimed.refetch;
  useEffect(() => {
    if (!resumeActive || !resume) return;
    const expire = setTimeout(() => {
      writePending(null);
      setResume(null);
    }, Math.max(0, resume.at + RESUME_MS - Date.now()));
    const poll = setInterval(() => void refetchClaimed(), 4_000);
    return () => {
      clearTimeout(expire);
      clearInterval(poll);
    };
  }, [resumeActive, resume, refetchClaimed]);

  // Remember who uses this browser, for the returning-user tile.
  useEffect(() => {
    if (name && email && (lastUser?.name !== name || lastUser?.email !== email)) {
      setLastUser({ name, email });
    }
  }, [name, email, lastUser, setLastUser]);

  async function logOff() {
    setSetup(null);
    setResume(null);
    writePending(null);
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
        name={setupName ?? fullName(setup.label)}
        phase={phase}
        errorMessage={claim.error?.message}
        verified={identity.data?.verified === true}
        transactionHash={claim.data?.transactionHash}
        onRetry={() => {
          setSetup({ label: setup.label, attempt: setup.attempt + 1 });
          claim.mutate(setup.label);
        }}
        onPickAnother={() => {
          writePending(null);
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
    const problem = wallet.error
      ? `Couldn't create your wallet: ${wallet.error}`
      : wallet.slow
        ? "Your wallet is taking longer than usual. Check that embedded wallets are enabled in the Privy dashboard, then try again."
        : null;
    return (
      <StatusScreen
        message="Loading your personal settings…"
        problem={problem}
        onRetry={wallet.retry}
        onLogOff={() => void logOff()}
      />
    );
  }

  if (resumeActive) {
    return <StatusScreen message={`Finishing setup for ${fullName(resume.label)}…`} />;
  }

  if (name) {
    return (
      <HomeDesktop
        name={name}
        verified={identity.data?.verified === true}
        onLogOff={() => void logOff()}
        smartAccount={buyer.smartAccount}
      />
    );
  }

  return (
    <ScreenNameScreen
      buyer={buyer}
      email={email}
      checkingExisting={nameLoading}
      onBack={() => void logOff()}
      onNext={(label) => {
        if (account) writePending({ label, account, at: Date.now() });
        setSetup({ label, attempt: 0 });
        claim.mutate(label);
      }}
    />
  );
}

const WALLET_SLOW_MS = 15_000;

/**
 * The smart account needs the user's Privy embedded wallet as its signer.
 * `createOnLogin` normally makes one, but if it doesn't appear (dashboard
 * setting, iframe hiccup) we create it ourselves and surface errors instead of
 * waiting forever on "Loading your personal settings".
 */
function useEnsureEmbeddedWallet(signedIn: boolean) {
  const { wallets, ready } = useWallets();
  const { createWallet } = useCreateWallet();
  const hasEmbedded = wallets.some((w) => w.walletClientType === "privy");
  const creating = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!signedIn || !ready || hasEmbedded || creating.current) return;
    creating.current = true;
    createWallet()
      .catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        // Privy throws this if one was created meanwhile; that's fine.
        if (!/already has an embedded wallet/i.test(msg)) setError(msg);
      })
      .finally(() => {
        creating.current = false;
      });
  }, [signedIn, ready, hasEmbedded, createWallet, attempt]);

  useEffect(() => {
    if (!signedIn || hasEmbedded) return;
    const timer = setTimeout(() => setSlow(true), WALLET_SLOW_MS);
    return () => clearTimeout(timer);
  }, [signedIn, hasEmbedded, attempt]);

  return {
    error: hasEmbedded ? null : error,
    slow: hasEmbedded ? false : slow,
    retry: () => {
      setError(null);
      setSlow(false);
      setAttempt((a) => a + 1);
    },
  };
}

/** Log-on backdrop with a single status line, like "loading your personal settings". */
function StatusScreen({
  message,
  slowHint = false,
  problem = null,
  onRetry,
  onLogOff,
}: {
  message: string;
  slowHint?: boolean;
  problem?: string | null;
  onRetry?: () => void;
  onLogOff?: () => void;
}) {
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
              Privy hasn&apos;t loaded yet. Check that <code className="font-mono text-base">NEXT_PUBLIC_PRIVY_APP_ID</code>{" "}
              is valid and that this address is in Privy&apos;s allowed domains. The browser console has details.
            </p>
          ) : null}
          {problem ? (
            <div role="alert" className="flex max-w-md flex-col gap-3 border-2 border-bar bg-white px-3 py-2 text-base leading-6 text-ink">
              <p className="m-0">{problem}</p>
              <div className="flex gap-2">
                {onRetry ? (
                  <Button variant="go" onClick={onRetry}>
                    Try again
                  </Button>
                ) : null}
                {onLogOff ? <Button onClick={onLogOff}>Log off</Button> : null}
              </div>
            </div>
          ) : null}
        </div>
      }
    />
  );
}
