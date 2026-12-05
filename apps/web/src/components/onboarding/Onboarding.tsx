"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useBuyerSmartAccount } from "@/hooks/useBuyerSmartAccount";
import { isPrivyConfigured } from "@/lib/env";
import type { StepState } from "../ui";
import { LoginStep } from "./LoginStep";
import { MissingEnv } from "./MissingEnv";
import { SmartAccountStep } from "./SmartAccountStep";
import { UsernameStep } from "./UsernameStep";

export function Onboarding() {
  // Privy and wagmi providers are only mounted when the app ID is set, so the
  // hook-based flow must not render without it.
  if (!isPrivyConfigured) return <MissingEnv />;
  return <OnboardingFlow />;
}

function OnboardingFlow() {
  const { ready, authenticated } = usePrivy();
  const buyer = useBuyerSmartAccount();

  const signedIn = ready && authenticated;
  const address = buyer.smartAccount?.address;
  const deployed = buyer.deployed.data === true;

  const loginState: StepState = signedIn ? "done" : "active";
  const accountState: StepState = !signedIn
    ? "locked"
    : deployed
      ? "done"
      : "active";
  const usernameState: StepState = signedIn && address ? "active" : "locked";

  return (
    <div className="space-y-6">
      <LoginStep state={loginState} />
      <SmartAccountStep state={accountState} buyer={buyer} />
      <UsernameStep state={usernameState} smartAccount={address} />
    </div>
  );
}
