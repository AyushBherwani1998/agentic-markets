// ffi helper for test/fork/JobHookEnsFork.t.sol. Runs the same code the web app
// runs: @metamask/smart-accounts-kit for the Hybrid account (address, factory
// initCode, execute() encoding) and apps/web/src/lib/ens/claim-calls.ts for the
// ENS batch. Prints one ABI-encoded hex blob that forge decodes.
//
//   node claim-userop.mts account  <owner>
//     -> abi.encode(address account, address factory, bytes factoryData, address entryPoint)
//   node claim-userop.mts calldata <owner> <json params>
//     -> abi.encode(bytes callData)
//
// Needs Node >= 22.18 (built-in TypeScript type stripping).

import {
  Implementation,
  toMetaMaskSmartAccount,
} from "@metamask/smart-accounts-kit";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  type Address,
} from "viem";
import { sepolia } from "viem/chains";
import { buildClaimCalls } from "../../../../../apps/web/src/lib/ens/claim-calls.ts";

const [mode, owner, params] = process.argv.slice(2) as [
  string,
  Address,
  string | undefined,
];

// No RPC: account derivation and call encoding are offline. The test calls this
// before the account exists, so eth_getCode is always empty.
const client = createPublicClient({
  chain: sepolia,
  transport: custom({
    request: async ({ method }) => {
      if (method === "eth_chainId") return `0x${sepolia.id.toString(16)}`;
      if (method === "eth_getCode") return "0x";
      throw new Error(`unexpected RPC ${method}`);
    },
  }),
});

// Same parameters as apps/web/src/lib/smart-account.ts createBuyerSmartAccount.
const account = await toMetaMaskSmartAccount({
  client,
  implementation: Implementation.Hybrid,
  deployParams: [owner, [], [], []],
  deploySalt: "0x",
});

let out: string;
if (mode === "account") {
  const { factory, factoryData } = await account.getFactoryArgs();
  out = encodeAbiParameters(
    [{ type: "address" }, { type: "address" }, { type: "bytes" }, { type: "address" }],
    [account.address, factory!, factoryData!, account.entryPoint.address],
  );
} else if (mode === "calldata") {
  const p = JSON.parse(params!);
  const calls = buildClaimCalls({
    label: p.label,
    parentName: p.parentName,
    account: account.address,
    resolver: p.resolver,
    resolverDeployed: p.resolverDeployed,
    addresses: p.addresses,
  });
  const callData = await account.encodeCalls(calls);
  out = encodeAbiParameters([{ type: "bytes" }], [callData]);
} else {
  throw new Error(`unknown mode ${mode}`);
}

process.stdout.write(out);
// The kit may leave an analytics request pending; don't let it hold the process.
process.exit(0);
