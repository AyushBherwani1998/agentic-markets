import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { agentWalletSigner, parseMmOutput, txHashFrom } from "../src/signer.ts";

const HASH = `0x${"ab".repeat(32)}`;

test("parseMmOutput takes the final document after NDJSON notices", () => {
  const out = `{"_notice":{"kind":"AWAITING_MFA"}}\n{\n  "ok": true,\n  "data": { "status": "CONFIRMED", "txHash": "${HASH}" }\n}\n`;
  assert.deepEqual(parseMmOutput(out), { ok: true, data: { status: "CONFIRMED", txHash: HASH } });
  assert.throws(() => parseMmOutput("not json"), /Unexpected mm output/);
});

test("txHashFrom finds the hash under any field name", () => {
  assert.equal(txHashFrom({ txHash: HASH }), HASH);
  assert.equal(txHashFrom({ hash: HASH }), HASH);
  assert.equal(txHashFrom({ result: { transactionHash: HASH } }), HASH);
  assert.throws(() => txHashFrom({ status: "SUBMITTED" }), /No transaction hash/);
});

// A stand-in `mm`: signs typed data with a fixed key, logs every call.
const KEY = `0x${"11".repeat(32)}` as const;
const signerAccount = privateKeyToAccount(KEY);

async function fakeMm(mode: "ok" | "denied") {
  const dir = await mkdtemp(join(tmpdir(), "mm-"));
  const log = join(dir, "calls.jsonl");
  const bin = join(dir, "mm");
  const viem = import.meta.resolve("viem/accounts");
  await writeFile(
    bin,
    `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { privateKeyToAccount } from ${JSON.stringify(viem)};
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const out = (data) => console.log(JSON.stringify({ ok: true, data }, null, 2));
const a = privateKeyToAccount(${JSON.stringify(KEY)});
const flag = (f) => args[args.indexOf(f) + 1];
if (args[1] === "address") out({ address: a.address.toLowerCase() });
else if (${JSON.stringify(mode)} === "denied") console.log(JSON.stringify({ ok: true, data: { status: "DENIED" } }));
else if (args[1] === "sign-typed-data") {
  const td = JSON.parse(flag("--payload"));
  delete td.types.EIP712Domain;
  out({ status: "SIGNED", signature: await a.signTypedData(td) });
} else if (args[1] === "send-transaction") out({ status: "CONFIRMED", txHash: ${JSON.stringify(HASH)} });
else console.log(JSON.stringify({ ok: false, error: { code: "UNKNOWN", message: "unknown command" } }));
`,
  );
  await chmod(bin, 0o755);
  return { bin, log };
}

test("agentWalletSigner signs typed data that recovers to the wallet, and sends transactions", async () => {
  const { bin, log } = await fakeMm("ok");
  const signer = await agentWalletSigner({ chainId: 11155111, bin, expectedAddress: signerAccount.address });
  assert.equal(signer.address, signerAccount.address);

  const typedData = {
    domain: { name: "JobHook Agent Log", version: "1", chainId: 11155111 },
    types: { AgentLog: [{ name: "seq", type: "uint64" }, { name: "message", type: "string" }] },
    primaryType: "AgentLog",
    message: { seq: 7n, message: "hello" },
  } as const;
  const signature = await signer.signTypedData(typedData);
  assert.equal(await recoverTypedDataAddress({ ...typedData, signature }), signerAccount.address);
  assert.equal(await signer.account.signTypedData(typedData), signature);

  const hash = await signer.sendTransaction({ to: signerAccount.address, data: "0x1234", value: 10n }, "test tx");
  assert.equal(hash, HASH);

  const calls = (await readFile(log, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as string[]);
  const send = calls.find((c) => c[1] === "send-transaction")!;
  assert.deepEqual(JSON.parse(send[send.indexOf("--payload") + 1]), { to: signerAccount.address, data: "0x1234", value: "0xa" });
  for (const f of ["--chain-id", "--wait", "--json", "--intent"]) assert.ok(send.includes(f), f);
});

test("agentWalletSigner rejects the wrong wallet and surfaces denied jobs", async () => {
  const { bin } = await fakeMm("denied");
  await assert.rejects(
    agentWalletSigner({ chainId: 11155111, bin, expectedAddress: "0x0000000000000000000000000000000000000001" }),
    /expected/,
  );
  const signer = await agentWalletSigner({ chainId: 11155111, bin });
  await assert.rejects(signer.sendTransaction({ to: signerAccount.address, data: "0x" }), /denied/);
});
