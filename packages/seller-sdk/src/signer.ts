// The seller's signer: what onboarding and the trader agent need from the
// seller's wallet. Two implementations: a local private key (viem), and the
// MetaMask Agent Wallet through the `mm` CLI, so the key never lives on the
// agent's host.
import { execFile } from "node:child_process";
import {
  getAddress,
  getTypesForEIP712Domain,
  isAddress,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type LocalAccount,
  type TypedDataDefinition,
  type Transport,
  type WalletClient,
} from "viem";
import { toAccount } from "viem/accounts";

export type SellerTx = { to: Address; data: Hex; value?: bigint };

export interface SellerSigner {
  readonly kind: "key" | "agent-wallet";
  readonly address: Address;
  /** Sends and returns the hash once broadcast. Callers wait for the receipt. */
  sendTransaction(tx: SellerTx, intent?: string): Promise<Hex>;
  signTypedData(typedData: TypedDataDefinition): Promise<Hex>;
  /** A viem account for libraries that take one (the executor smart account's signer). */
  readonly account: LocalAccount;
}

export function walletClientSigner(walletClient: WalletClient<Transport, Chain, Account>): SellerSigner {
  const account = walletClient.account;
  if (account.type !== "local") throw new Error("walletClientSigner needs a local (private key) account");
  return {
    kind: "key",
    address: account.address,
    account,
    sendTransaction: (tx) => walletClient.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ?? 0n }),
    signTypedData: (td) => walletClient.signTypedData({ ...td, account } as Parameters<typeof walletClient.signTypedData>[0]),
  };
}

export class AgentWalletError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

type MmResult = { ok?: boolean; data?: Record<string, unknown>; error?: { code?: string; message?: string } };

/** The CLI prints one JSON document, possibly after NDJSON notices: take the last one that parses. */
export function parseMmOutput(stdout: string): MmResult {
  const text = stdout.trim();
  const starts: number[] = [];
  for (let i = 0; i < text.length; i++) if (text[i] === "{" && (i === 0 || text[i - 1] === "\n")) starts.push(i);
  for (const i of starts.reverse()) {
    try {
      const v = JSON.parse(text.slice(i)) as MmResult;
      if (v && typeof v === "object" && "ok" in v) return v;
    } catch {
      // not a complete document from here; try an earlier start
    }
  }
  throw new AgentWalletError(`Unexpected mm output: ${text.slice(0, 200)}`);
}

const FAILED = new Set(["FAILED", "EXPIRED", "DENIED", "CANCELLED"]);

/** Pulls the transaction hash out of a send-transaction result, whatever the field is called. */
export function txHashFrom(data: Record<string, unknown>): Hex {
  for (const k of ["txHash", "hash", "transactionHash"]) {
    const v = data[k];
    if (typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v)) return v as Hex;
  }
  const found = JSON.stringify(data).match(/0x[0-9a-fA-F]{64}/);
  if (found) return found[0] as Hex;
  throw new AgentWalletError(`No transaction hash in the Agent Wallet result (status ${String(data.status)})`);
}

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

export type AgentWalletOptions = {
  chainId: number;
  /** Path to the mm binary. Default `mm` on PATH. */
  bin?: string;
  /**
   * Extra environment for the CLI, merged over process.env. Point HOME at a persistent volume on a
   * server: the session lives in ~/.metamask. (A plain record, not NodeJS.ProcessEnv: apps such as
   * Next.js make that type require NODE_ENV.)
   */
  env?: Record<string, string | undefined>;
  /** Seconds per wallet job, including any MFA wait (max 600). Default 120. */
  timeoutSeconds?: number;
  /** Refuse to start if the active wallet isn't this address. */
  expectedAddress?: Address;
};

/**
 * MetaMask Agent Wallet signer. Every call runs one `mm` command; calls are
 * serialized so the CLI's session refresh and the wallet's nonces never race.
 * In guard mode the wallet policy must allowlist every contract the seller
 * calls, or jobs stop in AWAITING_MFA until approved in MetaMask.
 */
export async function agentWalletSigner(opts: AgentWalletOptions): Promise<SellerSigner> {
  const bin = opts.bin ?? "mm";
  const timeout = Math.min(opts.timeoutSeconds ?? 120, 600);
  let queue: Promise<unknown> = Promise.resolve();

  const run = (args: string[]): Promise<Record<string, unknown>> => {
    const job = queue.then(
      () =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          execFile(
            bin,
            [...args, "--json"],
            { env: { ...process.env, ...opts.env }, maxBuffer: 4 * 1024 * 1024, timeout: (timeout + 30) * 1000 },
            (err, stdout, stderr) => {
              let res: MmResult;
              try {
                res = parseMmOutput(stdout);
              } catch (e) {
                const why = (stderr || (err?.message ?? "")).trim().split("\n").slice(-3).join(" ");
                return reject(new AgentWalletError(`mm ${args.slice(0, 2).join(" ")} failed: ${why || (e as Error).message}`));
              }
              if (!res.ok) {
                const mfa = stdout.includes("AWAITING_MFA") ? " (waiting for MFA approval: allowlist the contract or approve in MetaMask)" : "";
                return reject(new AgentWalletError(`${res.error?.message ?? "Agent Wallet request failed"}${mfa}`, res.error?.code));
              }
              const data = res.data ?? {};
              const status = typeof data.status === "string" ? data.status : undefined;
              if (status && FAILED.has(status)) {
                return reject(new AgentWalletError(`Agent Wallet job ${status.toLowerCase()}`, status));
              }
              if (status === "AWAITING_MFA" || status === "PENDING") {
                return reject(new AgentWalletError(`Agent Wallet job still ${status} after ${timeout}s`, status));
              }
              resolve(data);
            },
          );
        }),
    );
    queue = job.catch(() => undefined);
    return job;
  };

  const who = await run(["wallet", "address"]);
  if (typeof who.address !== "string" || !isAddress(who.address)) {
    throw new AgentWalletError("mm returned no wallet address: run `mm login` and `mm init --wallet server-wallet`");
  }
  const address = getAddress(who.address);
  if (opts.expectedAddress && address !== getAddress(opts.expectedAddress)) {
    throw new AgentWalletError(`Agent Wallet is ${address}, expected ${opts.expectedAddress}`);
  }
  const chain = ["--chain-id", String(opts.chainId), "--wait", "--wallet-timeout", String(timeout)];

  const signTypedData = async (td: TypedDataDefinition): Promise<Hex> => {
    const domain = td.domain ?? {};
    const types = { EIP712Domain: getTypesForEIP712Domain({ domain }), ...td.types };
    const data = await run(["wallet", "sign-typed-data", ...chain, "--payload", json({ ...td, domain, types })]);
    if (typeof data.signature !== "string") throw new AgentWalletError("Agent Wallet returned no signature");
    return data.signature as Hex;
  };

  const account = toAccount({
    address,
    signMessage: async ({ message }) => {
      if (typeof message !== "string") throw new AgentWalletError("Agent Wallet signs plain-text messages only");
      const data = await run(["wallet", "sign-message", ...chain, "--message", message]);
      return data.signature as Hex;
    },
    signTypedData: (td) => signTypedData(td as TypedDataDefinition),
    signTransaction: () => {
      throw new AgentWalletError("Agent Wallet sends transactions itself: use sendTransaction");
    },
  });

  return {
    kind: "agent-wallet",
    address,
    account,
    signTypedData,
    sendTransaction: async (tx, intent) => {
      const payload = json({ to: tx.to, data: tx.data, value: `0x${(tx.value ?? 0n).toString(16)}` });
      const args = ["wallet", "send-transaction", ...chain, "--payload", payload];
      if (intent) args.push("--intent", intent);
      return txHashFrom(await run(args));
    },
  };
}

/**
 * Picks the seller's signer from the environment:
 *   SELLER_SIGNER=agent-wallet  MetaMask Agent Wallet via `mm` (MM_BIN, MM_HOME, AGENT_WALLET_ADDRESS)
 *   otherwise                   SELLER_PRIVATE_KEY (TRADER_AGENT_PRIVATE_KEY still works)
 */
export async function signerFromEnv(opts: {
  chain: Chain;
  transport: Transport;
  env?: NodeJS.ProcessEnv;
  agentWallet?: boolean;
}): Promise<SellerSigner | undefined> {
  const env = opts.env ?? process.env;
  if (opts.agentWallet || env.SELLER_SIGNER === "agent-wallet") {
    const expected = env.AGENT_WALLET_ADDRESS;
    if (expected && !isAddress(expected)) throw new Error("AGENT_WALLET_ADDRESS is not an address");
    return agentWalletSigner({
      chainId: opts.chain.id,
      bin: env.MM_BIN || undefined,
      env: env.MM_HOME ? { HOME: env.MM_HOME } : undefined,
      timeoutSeconds: env.AGENT_WALLET_TIMEOUT ? Number(env.AGENT_WALLET_TIMEOUT) : undefined,
      expectedAddress: expected ? getAddress(expected) : undefined,
    });
  }
  const key = (env.SELLER_PRIVATE_KEY || env.TRADER_AGENT_PRIVATE_KEY) as Hex | undefined;
  if (!key) return undefined;
  const { privateKeyToAccount } = await import("viem/accounts");
  const { createWalletClient } = await import("viem");
  return walletClientSigner(createWalletClient({ account: privateKeyToAccount(key), chain: opts.chain, transport: opts.transport }));
}
