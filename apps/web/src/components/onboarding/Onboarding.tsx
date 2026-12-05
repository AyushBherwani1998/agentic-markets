"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useBuyerSmartAccount } from "@/hooks/useBuyerSmartAccount";
import { useClaimedName } from "@/hooks/useUsername";
import { isPrivyConfigured } from "@/lib/env";
import type { StepState } from "../ui";
import { LoginStep } from "./LoginStep";
import { MissingEnv } from "./MissingEnv";
import { UsernameStep } from "./UsernameStep";
import { WelcomeStep } from "./WelcomeStep";

export function Onboarding() {
  // Privy and wagmi providers are only mounted when the app ID is set, so the
  // hook-based flow must not render without it.
  if (!isPrivyConfigured) return <MissingEnv />;
  return <OnboardingFlow />;
}

function OnboardingFlow() {
  const { ready, authenticated } = usePrivy();
  const buyer = useBuyerSmartAccount();
  const claimed = useClaimedName(buyer.smartAccount?.address);

  const signedIn = ready && authenticated;
  const name = signedIn ? (claimed.data ?? null) : null;

  const loginState: StepState = signedIn ? "done" : "active";
  const usernameState: StepState = signedIn ? "active" : "locked";

  return (
    <div className="space-y-6">
      <LoginStep state={loginState} />
      {name && buyer.smartAccount ? (
        <WelcomeStep name={name} buyer={buyer} />
      ) : (
        <UsernameStep
          state={usernameState}
          buyer={buyer}
          checkingExisting={signedIn && claimed.isPending && claimed.fetchStatus !== "idle"}
        />
      )}
    </div>
  );
}
