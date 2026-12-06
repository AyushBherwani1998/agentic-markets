import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Hex } from "viem";
import type { OnboardingState } from "./plan.ts";

type StoredState = { agentId?: string; secret?: Hex; registerSellerTx?: Hex; avatarSeed?: string };

/** Reads the onboarding state file; a missing file is an empty state. */
export async function loadState(path: string): Promise<OnboardingState> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
  const s = JSON.parse(raw) as StoredState;
  return {
    agentId: s.agentId === undefined ? undefined : BigInt(s.agentId),
    secret: s.secret,
    registerSellerTx: s.registerSellerTx,
    avatarSeed: s.avatarSeed,
  };
}

/** Writes atomically (temp file + rename) so a crash never leaves half a file. */
export async function saveState(path: string, state: OnboardingState) {
  const stored: StoredState = {
    agentId: state.agentId?.toString(),
    secret: state.secret,
    registerSellerTx: state.registerSellerTx,
    avatarSeed: state.avatarSeed,
  };
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, path);
}
export * from "./signer.ts";
