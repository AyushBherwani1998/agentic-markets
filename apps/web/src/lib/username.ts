import type { Address } from "viem";
import { publicEnv } from "./env";

// Client-side mirror of the buyer registrar's label rules (design doc §12).
// The registrar contract is the source of truth once deployed.
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 32;

const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

// TODO: load reserved seller/brand names and the blocked-word list from the
// registrar (or a shared package) instead of hard-coding them here.
const RESERVED = new Set([
  "admin",
  "root",
  "support",
  "jobhook",
  "market",
  "trader-agent",
  "validator",
  "keeper",
  "ens",
  "eth",
  "uniswap",
  "metamask",
  "privy",
]);

export type UsernameCheck = { ok: true } | { ok: false; reason: string };

export function validateUsername(label: string): UsernameCheck {
  if (label.length < USERNAME_MIN)
    return { ok: false, reason: `At least ${USERNAME_MIN} characters.` };
  if (label.length > USERNAME_MAX)
    return { ok: false, reason: `At most ${USERNAME_MAX} characters.` };
  if (!LABEL_PATTERN.test(label))
    return {
      ok: false,
      reason:
        "Lowercase letters, digits and inner hyphens only (no leading or trailing hyphen).",
    };
  if (label.includes("--"))
    return { ok: false, reason: "No consecutive hyphens." };
  if (RESERVED.has(label)) return { ok: false, reason: "That name is reserved." };
  return { ok: true };
}

export const fullName = (label: string) =>
  `${label}.${publicEnv.buyerParentName}`;

export async function claimUsername({
  label,
  smartAccount,
}: {
  label: string;
  smartAccount: Address;
}): Promise<never> {
  // TODO(registrar): once the ENSv2 buyer name registrar is deployed
  // (BUYER_REGISTRAR_ADDRESS), check availability on-chain, then send a
  // sponsored user operation from the smart account that registers
  // `${label}.${parent}` with `addr` pointing at the smart account. For a fresh
  // account, batch it with the deployment (design doc §5.2).
  throw new Error(
    `Claiming ${fullName(label)} for ${smartAccount} is not available yet: the buyer name registrar has not been deployed.`,
  );
}
