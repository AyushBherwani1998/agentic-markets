// Agent activity log protocol (docs/design.md, section 5.7).
//
// Seller agents sign each log entry with EIP-712 and POST it to
// /api/agent-logs. The API accepts an entry only if the signature verifies for
// the address the seller's ENS name resolves to. Pure (viem only, no app
// imports) so agents and node:test can import this file directly.

import {
  concat,
  hashTypedData,
  isAddress,
  isHex,
  keccak256,
  type Address,
  type Hex,
  type TypedDataDomain,
} from "viem";
import { normalize } from "viem/ens";
import { sepolia } from "viem/chains";

export const AGENT_LOG_LEVELS = ["info", "action", "warn", "error"] as const;
export type AgentLogLevel = (typeof AGENT_LOG_LEVELS)[number];

export const MAX_MESSAGE_LENGTH = 500;
export const MAX_NAME_LENGTH = 255;
/** Entries whose timestamp is further than this from server time are rejected. */
export const MAX_CLOCK_SKEW_SECONDS = 300;

export const ZERO_BYTES32: Hex = `0x${"0".repeat(64)}`;

export const agentLogDomain = {
  name: "JobHook Agent Log",
  version: "1",
  chainId: sepolia.id,
} as const satisfies TypedDataDomain;

export const agentLogTypes = {
  AgentLog: [
    { name: "seller", type: "string" },
    { name: "orderId", type: "bytes32" },
    { name: "seq", type: "uint64" },
    { name: "timestamp", type: "uint64" },
    { name: "level", type: "string" },
    { name: "message", type: "string" },
    { name: "txHash", type: "bytes32" },
  ],
} as const;

/** The signed fields. `orderId` / `txHash` are ZERO_BYTES32 when not set. */
export type AgentLogMessage = {
  /** Normalized ENS name of the seller agent, e.g. "trader-agent.eth". */
  seller: string;
  orderId: Hex;
  seq: bigint;
  /** Unix seconds. */
  timestamp: bigint;
  level: AgentLogLevel;
  message: string;
  txHash: Hex;
};

/** JSON body of POST /api/agent-logs (bigints as decimal strings). */
export type AgentLogSubmission = {
  seller: string;
  orderId?: Hex;
  seq: string | number;
  timestamp: string | number;
  level: AgentLogLevel;
  message: string;
  txHash?: Hex;
  signature: Hex;
};

/** What the API stores and returns. */
export type AgentLogEntry = {
  id: string;
  seller: string;
  signer: Address;
  orderId: Hex | null;
  seq: number;
  timestamp: number;
  level: AgentLogLevel;
  message: string;
  txHash: Hex | null;
  signature: Hex;
  receivedAt: number;
};

export type ParseResult =
  | { ok: true; message: AgentLogMessage; signature: Hex }
  | { ok: false; error: string };

const isBytes32 = (v: unknown): v is Hex =>
  typeof v === "string" && isHex(v, { strict: true }) && v.length === 66;

function toUint64(v: unknown): bigint | undefined {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) {
    return BigInt(v);
  }
  if (typeof v === "string" && /^\d{1,20}$/.test(v)) {
    const n = BigInt(v);
    return n < 2n ** 64n ? n : undefined;
  }
  return undefined;
}

/** Validates the shape of a submission. Does not check the signature. */
export function parseSubmission(body: unknown, nowSeconds: number): ParseResult {
  if (typeof body !== "object" || body === null) {
    return { ok: false, error: "Body must be a JSON object" };
  }
  const b = body as Record<string, unknown>;

  if (typeof b.seller !== "string" || b.seller.length > MAX_NAME_LENGTH) {
    return { ok: false, error: "seller must be an ENS name" };
  }
  let seller: string;
  try {
    seller = normalize(b.seller);
  } catch {
    return { ok: false, error: "seller is not a valid ENS name" };
  }
  if (seller !== b.seller || !seller.includes(".")) {
    return { ok: false, error: "seller must be a normalized ENS name" };
  }

  const orderId = b.orderId ?? ZERO_BYTES32;
  if (!isBytes32(orderId)) {
    return { ok: false, error: "orderId must be a 32-byte hex string" };
  }
  const txHash = b.txHash ?? ZERO_BYTES32;
  if (!isBytes32(txHash)) {
    return { ok: false, error: "txHash must be a 32-byte hex string" };
  }

  const seq = toUint64(b.seq);
  // Bounded to 2^53 - 1 so it survives JSON numbers and the store's Lua compare.
  if (seq === undefined || seq > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { ok: false, error: "seq must be an integer from 0 to 2^53 - 1" };
  }
  const timestamp = toUint64(b.timestamp);
  if (timestamp === undefined) {
    return { ok: false, error: "timestamp must be a uint64 (unix seconds)" };
  }
  if (Math.abs(Number(timestamp) - nowSeconds) > MAX_CLOCK_SKEW_SECONDS) {
    return { ok: false, error: "timestamp is too far from server time" };
  }

  if (!AGENT_LOG_LEVELS.includes(b.level as AgentLogLevel)) {
    return {
      ok: false,
      error: `level must be one of ${AGENT_LOG_LEVELS.join(", ")}`,
    };
  }
  if (
    typeof b.message !== "string" ||
    b.message.length === 0 ||
    b.message.length > MAX_MESSAGE_LENGTH
  ) {
    return {
      ok: false,
      error: `message must be 1-${MAX_MESSAGE_LENGTH} characters`,
    };
  }

  if (typeof b.signature !== "string" || !isHex(b.signature)) {
    return { ok: false, error: "signature must be hex" };
  }

  return {
    ok: true,
    signature: b.signature,
    message: {
      seller,
      orderId: orderId.toLowerCase() as Hex,
      seq,
      timestamp,
      level: b.level as AgentLogLevel,
      message: b.message,
      txHash: txHash.toLowerCase() as Hex,
    },
  };
}

export type VerifyDeps = {
  /** addr(60) of an ENS name, or null if unset. */
  resolveAddress: (name: string) => Promise<Address | null>;
  /**
   * Registry owner of the name, used only when it doesn't resolve: a seller
   * whose resolver isn't deployed yet (it waits on JobHookRecords) can still
   * sign its log with the key that owns the name.
   */
  resolveOwner?: (name: string) => Promise<Address | null>;
  /** EIP-712 check for EOAs and smart accounts (ERC-1271 / ERC-6492). */
  verifyTypedData: (args: {
    address: Address;
    domain: typeof agentLogDomain;
    types: typeof agentLogTypes;
    primaryType: "AgentLog";
    message: AgentLogMessage;
    signature: Hex;
  }) => Promise<boolean>;
};

export type VerifyResult =
  | { ok: true; signer: Address }
  | { ok: false; error: string; status: 400 | 401 | 422 };

/**
 * The signer must be the address the seller's ENS name resolves to, or, if
 * the name resolves to nothing, the name's owner in the ENS registry.
 */
export async function verifySubmission(
  message: AgentLogMessage,
  signature: Hex,
  deps: VerifyDeps,
): Promise<VerifyResult> {
  const signer =
    (await deps.resolveAddress(message.seller)) ??
    (deps.resolveOwner ? await deps.resolveOwner(message.seller) : null);
  if (!signer || !isAddress(signer)) {
    return {
      ok: false,
      status: 422,
      error: `${message.seller} does not resolve to an address and has no owner`,
    };
  }
  const valid = await deps
    .verifyTypedData({
      address: signer,
      domain: agentLogDomain,
      types: agentLogTypes,
      primaryType: "AgentLog",
      message,
      signature,
    })
    .catch(() => false);
  if (!valid) {
    return {
      ok: false,
      status: 401,
      error: `Signature is not from ${message.seller} (${signer})`,
    };
  }
  return { ok: true, signer };
}

export function toEntry(
  message: AgentLogMessage,
  signature: Hex,
  signer: Address,
  receivedAt: number,
): AgentLogEntry {
  return {
    id: `${message.seller}:${message.seq}`,
    seller: message.seller,
    signer,
    orderId: message.orderId === ZERO_BYTES32 ? null : message.orderId,
    seq: Number(message.seq),
    timestamp: Number(message.timestamp),
    level: message.level,
    message: message.message,
    txHash: message.txHash === ZERO_BYTES32 ? null : message.txHash,
    signature,
    receivedAt,
  };
}

/**
 * For agents: the typed data to sign and the JSON body to POST.
 *
 *   const { typedData, toBody } = buildAgentLog({ seller, seq, level, message });
 *   const signature = await account.signTypedData(typedData);
 *   await fetch(`${api}/api/agent-logs`, { method: "POST", body: JSON.stringify(toBody(signature)) });
 */
export function buildAgentLog(input: {
  seller: string;
  seq: bigint | number;
  level: AgentLogLevel;
  message: string;
  orderId?: Hex;
  txHash?: Hex;
  timestamp?: bigint | number;
}) {
  const message: AgentLogMessage = {
    seller: normalize(input.seller),
    orderId: input.orderId ?? ZERO_BYTES32,
    seq: BigInt(input.seq),
    timestamp: BigInt(input.timestamp ?? Math.floor(Date.now() / 1000)),
    level: input.level,
    message: input.message,
    txHash: input.txHash ?? ZERO_BYTES32,
  };
  const typedData = {
    domain: agentLogDomain,
    types: agentLogTypes,
    primaryType: "AgentLog" as const,
    message,
  };
  const toBody = (signature: Hex): AgentLogSubmission => ({
    seller: message.seller,
    orderId: message.orderId,
    seq: message.seq.toString(),
    timestamp: message.timestamp.toString(),
    level: message.level,
    message: message.message,
    txHash: message.txHash,
    signature,
  });
  return { message, typedData, toBody };
}

// ---------------------------------------------------------------------------
// ENS status and log anchoring (docs/design.md, section 5.7, options B and C).
//
// One executor subname serves all of a buyer's orders with a seller. The
// trader agent writes each order's milestones to `jobhook.order.<id>.status`
// and the latest to `jobhook.status` (history is in the resolver's
// TextUpdated events). At settle it writes `jobhook.order.<id>.logHash`, the
// hash of the order's signed log; the UI recomputes it from /api/agent-logs.
// ---------------------------------------------------------------------------

export const JOBHOOK_STATUS_KEY = "jobhook.status";

/** Per-order record on the executor subname, e.g. `jobhook.order.0xab….logHash`. */
export function orderRecordKey(orderId: Hex, field: "status" | "permission" | "logHash"): string {
  return `jobhook.order.${orderId.toLowerCase()}.${field}`;
}

export const EXECUTOR_STATUSES = [
  "spawned",
  "waiting",
  "filled",
  "reverted",
  "revoked",
  "expired",
  "settled",
  // The buyer cancelled the order on JobMarket (appended; keep in step with the seller SDK).
  "cancelled",
] as const;
export type ExecutorStatus = (typeof EXECUTOR_STATUSES)[number];

export const MAX_STATUS_DETAIL_LENGTH = 200;

/** `jobhook.status` value: the status, optionally followed by a space and a short detail. */
export function formatStatus(status: ExecutorStatus, detail?: string): string {
  const d = detail?.trim().replace(/\s+/g, " ");
  if (!d) return status;
  return `${status} ${d.slice(0, MAX_STATUS_DETAIL_LENGTH)}`;
}

export function parseStatus(
  value: string,
): { status: ExecutorStatus; detail: string | null } | null {
  const [head, ...rest] = value.trim().split(" ");
  if (!EXECUTOR_STATUSES.includes(head as ExecutorStatus)) return null;
  const detail = rest.join(" ").trim();
  return { status: head as ExecutorStatus, detail: detail || null };
}

/** Rebuilds the signed message from a stored entry. */
export function entryToMessage(entry: AgentLogEntry): AgentLogMessage {
  return {
    seller: entry.seller,
    orderId: entry.orderId ?? ZERO_BYTES32,
    seq: BigInt(entry.seq),
    timestamp: BigInt(entry.timestamp),
    level: entry.level,
    message: entry.message,
    txHash: entry.txHash ?? ZERO_BYTES32,
  };
}

/** EIP-712 digest of an entry: what the agent signed. */
export function entryDigest(entry: AgentLogEntry | AgentLogMessage): Hex {
  const message = "signature" in entry ? entryToMessage(entry) : entry;
  return hashTypedData({
    domain: agentLogDomain,
    types: agentLogTypes,
    primaryType: "AgentLog",
    message,
  });
}

/**
 * `jobhook.order.<id>.logHash` for one order: keccak256 of the EIP-712 digests of the
 * seller's entries for that order, concatenated in ascending `seq` order.
 * Entries from other names are ignored: anyone can post under their own name
 * with any orderId, so only the order's seller counts.
 */
export function computeLogHash(
  entries: readonly (AgentLogEntry | AgentLogMessage)[],
  { seller, orderId }: { seller: string; orderId: Hex },
): { hash: Hex; count: number } {
  const id = orderId.toLowerCase();
  const own = entries
    .map((e) => ("signature" in e ? entryToMessage(e) : e))
    .filter((m) => m.seller === seller && m.orderId.toLowerCase() === id)
    .sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0));
  const digests = own.map((m) => entryDigest(m));
  return { hash: keccak256(digests.length ? concat(digests) : "0x"), count: own.length };
}
