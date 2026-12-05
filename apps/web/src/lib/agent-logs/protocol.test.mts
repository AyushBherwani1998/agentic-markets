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

const depsFor = (records: Record<string, Address | null>, owners: Record<string, Address> = {}): VerifyDeps => ({
  resolveAddress: async (name) => records[name] ?? null,
  resolveOwner: async (name) => owners[name] ?? null,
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
  async function verify(
    body: Awaited<ReturnType<typeof signedBody>>,
    records: Record<string, Address | null>,
    owners: Record<string, Address> = {},
  ) {
    const parsed = parseSubmission(body, now());
    assert.equal(parsed.ok, true);
    if (!parsed.ok) throw new Error("unreachable");
    return { parsed, result: await verifySubmission(parsed.message, parsed.signature, depsFor(records, owners)) };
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

  it("falls back to the registry owner when the name doesn't resolve", async () => {
    const { result } = await verify(await signedBody(), {}, { [seller]: account.address });
    assert.deepEqual(result, { ok: true, signer: account.address });
    const wrong = await verify(await signedBody(other), {}, { [seller]: account.address });
    assert.equal(wrong.result.ok, false);
    if (!wrong.result.ok) assert.equal(wrong.result.status, 401);
  });

  it("prefers the resolved address over the owner", async () => {
    const { result } = await verify(await signedBody(), { [seller]: other.address }, { [seller]: account.address });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 401);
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

describe("ENS status and log hash", async () => {
  const { computeLogHash, entryDigest, formatStatus, parseStatus, MAX_STATUS_DETAIL_LENGTH } =
    await import("./protocol.ts");
  const { hashTypedData, keccak256, concat } = await import("viem");
  const orderId = `0x${"ab".repeat(32)}` as const;

  it("formats and parses jobhook.status values", () => {
    assert.equal(formatStatus("waiting"), "waiting");
    const v = formatStatus("filled", "  0xabc   at 3,401.2 ");
    assert.equal(v, "filled 0xabc at 3,401.2");
    assert.deepEqual(parseStatus(v), { status: "filled", detail: "0xabc at 3,401.2" });
    assert.deepEqual(parseStatus("settled"), { status: "settled", detail: null });
    assert.equal(parseStatus("hacked everything"), null);
    assert.equal(formatStatus("waiting", "x".repeat(500)).length, "waiting ".length + MAX_STATUS_DETAIL_LENGTH);
  });

  async function entries() {
    const out = [];
    for (const seq of [3, 1, 2]) {
      const { typedData, message, toBody } = buildAgentLog({ seller, seq, level: "info", message: `m${seq}`, orderId });
      const signature = await account.signTypedData(typedData);
      out.push(toEntry(message, toBody(signature).signature, account.address, seq));
      assert.equal(entryDigest(out.at(-1)!), hashTypedData(typedData));
    }
    return out;
  }

  it("hashes the seller's entries for the order in seq order", async () => {
    const list = await entries();
    const sorted = [...list].sort((a, b) => a.seq - b.seq);
    const expected = keccak256(concat(sorted.map((e) => entryDigest(e))));
    assert.deepEqual(computeLogHash(list, { seller, orderId }), { hash: expected, count: 3 });
  });

  it("ignores other sellers and other orders", async () => {
    const list = await entries();
    const base = computeLogHash(list, { seller, orderId });
    const intruder = { ...list[0], seller: "someone-else.eth", seq: 99 };
    const otherOrder = { ...list[0], orderId: `0x${"cd".repeat(32)}` as const, seq: 98 };
    assert.deepEqual(computeLogHash([...list, intruder, otherOrder], { seller, orderId }), base);
  });

  it("changes when an entry is dropped or edited", async () => {
    const list = await entries();
    const base = computeLogHash(list, { seller, orderId }).hash;
    assert.notEqual(computeLogHash(list.slice(1), { seller, orderId }).hash, base);
    const edited = list.map((e, i) => (i === 0 ? { ...e, message: "edited" } : e));
    assert.notEqual(computeLogHash(edited, { seller, orderId }).hash, base);
  });

  it("has a defined hash for an empty log", () => {
    assert.deepEqual(computeLogHash([], { seller, orderId }), { hash: keccak256("0x"), count: 0 });
  });
});
