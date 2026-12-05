"use client";

import {
  useBundlerStatus,
  type useBuyerSmartAccount,
} from "@/hooks/useBuyerSmartAccount";
import { etherscanAddress, etherscanTx } from "@/lib/chain";
import {
  Button,
  ExternalLink,
  Field,
  Notice,
  StepCard,
  type StepState,
} from "../ui";

export function SmartAccountStep({
  state,
  buyer,
}: {
  state: StepState;
  buyer: ReturnType<typeof useBuyerSmartAccount>;
}) {
  const bundler = useBundlerStatus();
  const { account, smartAccount, deployed, deploy } = buyer;

  const isDeployed = deployed.data === true;
  const canDeploy =
    state !== "locked" &&
    Boolean(smartAccount) &&
    deployed.data === false &&
    bundler.data?.sponsorshipAvailable === true &&
    !deploy.isPending;

  return (
    <StepCard index={2} title="Open your strongbox" state={state}>
      <p>
        A MetaMask smart account (Hybrid DeleGator) owned by your embedded
        wallet. It holds your funds and will sign hiring delegations.
      </p>

      {state === "locked" ? null : account.isPending ? (
        <p>Computing your account address…</p>
      ) : account.isError ? (
        <Notice tone="error">
          Could not create the smart account: {account.error.message}
        </Notice>
      ) : smartAccount ? (
        <dl className="space-y-2">
          <Field label="Smart account">
            <ExternalLink href={etherscanAddress(smartAccount.address)}>
              {smartAccount.address}
            </ExternalLink>
          </Field>
          <Field label="Status">
            {deployed.isPending
              ? "Checking…"
              : deployed.isError
                ? "Unknown (RPC error)"
                : isDeployed
                  ? "Deployed on Sepolia"
                  : "Counterfactual (not deployed yet)"}
          </Field>
          {deploy.data ? (
            <Field label="Deploy tx">
              <ExternalLink href={etherscanTx(deploy.data.transactionHash)}>
                {deploy.data.transactionHash}
              </ExternalLink>
            </Field>
          ) : null}
        </dl>
      ) : null}

      {state !== "locked" && smartAccount && !isDeployed ? (
        <>
          {bundler.data && !bundler.data.sponsorshipAvailable ? (
            <Notice tone="warn">
              Sponsored deployment is unavailable: {bundler.data.reason}
            </Notice>
          ) : null}
          {bundler.isError ? (
            <Notice tone="warn">Could not reach the bundler proxy.</Notice>
          ) : null}
          <Button onClick={() => deploy.mutate()} disabled={!canDeploy}>
            {deploy.isPending ? "Deploying…" : "Deploy account"}
          </Button>
          <p className="text-xs text-ink-soft">
            Sends one ERC-4337 user operation through Pimlico with gas
            sponsored by the paymaster. Your embedded wallet signs it silently.
          </p>
        </>
      ) : null}

      {deploy.isError ? (
        <Notice tone="error">Deployment failed: {deploy.error.message}</Notice>
      ) : null}
    </StepCard>
  );
}
