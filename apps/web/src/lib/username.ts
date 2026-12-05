import { ensEnv } from "./env";

// Client-side mirror of JobHookSubnameRegistrar.isValidLabel, for instant
// feedback. The registrar is the source of truth, and reserved names are only
// known on-chain (registrar.available).
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 32;

const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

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
  return { ok: true };
}

export const fullName = (label: string) => `${label}.${ensEnv.parentName}`;
