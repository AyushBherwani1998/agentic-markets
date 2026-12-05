// node --test src/lib/agent-logs/protocol.test.mts   (Node >= 22.18, type stripping)
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { verifyTypedData, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  MAX_MESSAGE_LENGTH,
  ZERO_BYTES32,
  buildAgentLog,
  parseSubmission,
  toEntry,
  verifySubmission,
  type VerifyDeps,
} from "./protocol.ts";

const seller = "trader-agent.eth";
const account = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());
const now = () => Math.floor(Date.now() / 1000);

const depsFor = (records: Record<string, Address | null>): VerifyDeps => ({
  resolveAddress: async (name) => records[name] ?? null,
  verifyTypedData: (args) => verifyTypedData(args),
});

async function signedBody(signer = account, overrides: Partial<Parameters<typeof buildAgentLog>[0]> = {}) {
  const { typedData, toBody } = buildAgentLog({
    seller,
    seq: 1,
    level: "action",
    message: "spawned executor ayush.trader-agent.eth",
    orderId: `0x${"ab".repeat(32)}`,
    ...overrides,
  });
  return toBody(await signer.signTypedData(typedData));
}

describe("parseSubmission", () => {
  it("round-trips a body built by buildAgentLog", async () => {
    const body = await signedBody();
    const parsed = parseSubmission(JSON.parse(JSON.stringify(body)), now());
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.message.seller, seller);
    assert.equal(parsed.message.seq, 1n);
    assert.equal(parsed.message.txHash, ZERO_BYTES32);
  });

  const cases: [string, (b: Record<string, unknown>) => void, RegExp][] = [
    ["non-normalized name", (b) => (b.seller = "Trader-Agent.eth"), /normalized/],
    ["name without a dot", (b) => (b.seller = "trader"), /normalized/],
    ["bad level", (b) => (b.level = "debug"), /level/],
    ["empty message", (b) => (b.message = ""), /message/],
    ["long message", (b) => (b.message = "x".repeat(MAX_MESSAGE_LENGTH + 1)), /message/],
    ["seq above 2^53", (b) => (b.seq = "9007199254740992"), /seq/],
    ["negative seq", (b) => (b.seq = -1), /seq/],
    ["stale timestamp", (b) => (b.timestamp = String(now() - 3600)), /timestamp/],
    ["short orderId", (b) => (b.orderId = "0x1234"), /orderId/],
    ["non-hex signature", (b) => (b.signature = "nope"), /signature/],
  ];
  for (const [name, mutate, error] of cases) {
    it(`rejects ${name}`, async () => {
      const body = (await signedBody()) as unknown as Record<string, unknown>;
      mutate(body);
      const parsed = parseSubmission(body, now());
      assert.equal(parsed.ok, false);
      if (!parsed.ok) assert.match(parsed.error, error);
    });
  }
});

describe("verifySubmission", () => {
  async function verify(body: Awaited<ReturnType<typeof signedBody>>, records: Record<string, Address | null>) {
    const parsed = parseSubmission(body, now());
    assert.equal(parsed.ok, true);
    if (!parsed.ok) throw new Error("unreachable");
    return { parsed, result: await verifySubmission(parsed.message, parsed.signature, depsFor(records)) };
  }

  it("accepts a signature from the address the name resolves to", async () => {
    const { parsed, result } = await verify(await signedBody(), { [seller]: account.address });
    assert.deepEqual(result, { ok: true, signer: account.address });
    if (!result.ok) return;
    const entry = toEntry(parsed.message, parsed.signature, result.signer, 123);
    assert.equal(entry.id, `${seller}:1`);
    assert.equal(entry.txHash, null);
    assert.equal(entry.orderId, `0x${"ab".repeat(32)}`);
  });

  it("rejects a signature from another key", async () => {
    const { result } = await verify(await signedBody(other), { [seller]: account.address });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 401);
  });

  it("rejects a name that does not resolve", async () => {
    const { result } = await verify(await signedBody(), {});
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 422);
  });

  it("rejects a tampered message", async () => {
    const body = await signedBody();
    body.message = "fill submitted at a better price";
    const { result } = await verify(body, { [seller]: account.address });
    assert.equal(result.ok, false);
  });

  it("rejects a replayed signature with a different seq", async () => {
    const body = await signedBody();
    body.seq = "2";
    const { result } = await verify(body, { [seller]: account.address });
    assert.equal(result.ok, false);
  });
});
