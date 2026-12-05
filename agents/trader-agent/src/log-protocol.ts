// Agent activity log protocol, agent side (design doc §5.7).
//
// MIRROR of apps/web/src/lib/agent-logs/protocol.ts from PR #3 (the
// /api/agent-logs route), which isn't merged yet. Only the parts the agent
// needs: the EIP-712 domain and types, the request body, and the
// `jobhook.status` / `jobhook.logHash` helpers. Once that module moves to a
// shared workspace package, import it from there and delete this file.
// test/log-protocol.test.ts pins the digest so a drift shows up.

import { concat, hashTypedData, keccak256, type Hex, type TypedDataDomain } from "viem";
import { normalize } from "viem/ens";
import { sepolia } from "viem/chains";

export const AGENT_LOG_LEVELS = ["info", "action", "warn", "error"] as const;
export type AgentLogLevel = (typeof AGENT_LOG_LEVELS)[number];
export const MAX_MESSAGE_LENGTH = 500;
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

export type AgentLogMessage = {
  seller: string;
  orderId: Hex;
  seq: bigint;
  timestamp: bigint;
  level: AgentLogLevel;
  message: string;
  txHash: Hex;
};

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
    orderId: (input.orderId ?? ZERO_BYTES32).toLowerCase() as Hex,
    seq: BigInt(input.seq),
    timestamp: BigInt(input.timestamp ?? Math.floor(Date.now() / 1000)),
    level: input.level,
    message: input.message.slice(0, MAX_MESSAGE_LENGTH),
    txHash: (input.txHash ?? ZERO_BYTES32).toLowerCase() as Hex,
  };
  const typedData = { domain: agentLogDomain, types: agentLogTypes, primaryType: "AgentLog" as const, message };
  const toBody = (signature: Hex) => ({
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

export const entryDigest = (message: AgentLogMessage): Hex =>
  hashTypedData({ domain: agentLogDomain, types: agentLogTypes, primaryType: "AgentLog", message });

// --- ENS status and log anchoring on executor subnames -----------------------

export const JOBHOOK_STATUS_KEY = "jobhook.status";
export const JOBHOOK_LOG_HASH_KEY = "jobhook.logHash";
export const EXECUTOR_STATUSES = ["spawned", "waiting", "filled", "reverted", "revoked", "expired", "settled"] as const;
export type ExecutorStatus = (typeof EXECUTOR_STATUSES)[number];
export const MAX_STATUS_DETAIL_LENGTH = 200;

export function formatStatus(status: ExecutorStatus, detail?: string): string {
  const d = detail?.trim().replace(/\s+/g, " ");
  return d ? `${status} ${d.slice(0, MAX_STATUS_DETAIL_LENGTH)}` : status;
}

/** `jobhook.logHash`: keccak256 of the order's entry digests, ascending seq. */
export function computeLogHash(messages: readonly AgentLogMessage[], { seller, orderId }: { seller: string; orderId: Hex }) {
  const id = orderId.toLowerCase();
  const own = messages
    .filter((m) => m.seller === seller && m.orderId.toLowerCase() === id)
    .sort((a, b) => (a.seq < b.seq ? -1 : a.seq > b.seq ? 1 : 0));
  return { hash: keccak256(own.length ? concat(own.map(entryDigest)) : "0x"), count: own.length };
}
