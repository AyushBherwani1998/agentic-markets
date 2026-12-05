// Builds the calls of the username claim user operation. Pure (viem only, no
// app imports) so the Foundry fork test can run this exact file through ffi
// (packages/contracts/test/fork/ffi/claim-userop.mts).

import {
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  stringToBytes,
  stringToHex,
  toHex,
  type Address,
  type Hex,
} from "viem";

export const COIN_TYPE_ETH = 60n;

// EACBaseRolesLib.ALL_ROLES (contracts-v2 v1.0.1): every role and admin role.
const ALL_ROLES =
  0x1111111111111111111111111111111111111111111111111111111111111111n;

export const subnameRegistrarAbi = [
  {
    type: "function",
    name: "claim",
    stateMutability: "nonpayable",
    inputs: [
      { name: "label", type: "string" },
      { name: "resolver", type: "address" },
    ],
    outputs: [{ name: "tokenId", type: "uint256" }],
  },
  {
    type: "function",
    name: "available",
    stateMutability: "view",
    inputs: [{ name: "label", type: "string" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "nameOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "string" }],
  },
  {
    type: "function",
    name: "isValidLabel",
    stateMutability: "pure",
    inputs: [{ name: "label", type: "string" }],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "parentName",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "string" }],
  },
  {
    type: "function",
    name: "REGISTRY",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
  {
    type: "error",
    name: "InvalidLabel",
    inputs: [{ name: "label", type: "string" }],
  },
  {
    type: "error",
    name: "LabelUnavailable",
    inputs: [{ name: "label", type: "string" }],
  },
  {
    type: "error",
    name: "AlreadyClaimed",
    inputs: [
      { name: "account", type: "address" },
      { name: "label", type: "string" },
    ],
  },
] as const;

export const verifiableFactoryAbi = [
  {
    type: "function",
    name: "deployProxy",
    stateMutability: "nonpayable",
    inputs: [
      { name: "implementation", type: "address" },
      { name: "salt", type: "uint256" },
      { name: "data", type: "bytes" },
    ],
    outputs: [{ name: "proxy", type: "address" }],
  },
  {
    type: "function",
    name: "predictProxyAddress",
    stateMutability: "view",
    inputs: [
      { name: "deployer", type: "address" },
      { name: "salt", type: "uint256" },
    ],
    outputs: [{ name: "proxy", type: "address" }],
  },
] as const;

export const permissionedResolverAbi = [
  {
    type: "function",
    name: "initialize",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "grants",
        type: "tuple[]",
        components: [
          { name: "account", type: "address" },
          { name: "roleBitmap", type: "uint256" },
        ],
      },
      { name: "calls", type: "bytes[]" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "setAddress",
    stateMutability: "nonpayable",
    inputs: [
      { name: "name", type: "bytes" },
      { name: "coinType", type: "uint256" },
      { name: "addressBytes", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "multicall",
    stateMutability: "nonpayable",
    inputs: [{ name: "calls", type: "bytes[]" }],
    outputs: [{ name: "results", type: "bytes[]" }],
  },
  {
    type: "function",
    name: "setText",
    stateMutability: "nonpayable",
    inputs: [
      { name: "name", type: "bytes" },
      { name: "key", type: "string" },
      { name: "value", type: "string" },
    ],
    outputs: [],
  },
] as const;

export const reverseRegistrarAbi = [
  {
    type: "function",
    name: "setName",
    stateMutability: "nonpayable",
    inputs: [{ name: "name", type: "string" }],
    outputs: [{ name: "node", type: "bytes32" }],
  },
] as const;

export type ClaimAddresses = {
  subnameRegistrar: Address;
  verifiableFactory: Address;
  permissionedResolverImpl: Address;
  reverseRegistrar: Address;
};

export type ClaimCall = { to: Address; data: Hex; value: bigint };

/** DNS wire format (ENSIP-10), e.g. "alice.jobhook.eth" -> 0x05616c696365… */
export function dnsEncode(name: string): Hex {
  const parts = name.split(".").map((label) => {
    const bytes = stringToBytes(label);
    if (bytes.length === 0 || bytes.length > 255) {
      throw new Error(`Invalid label in ${name}`);
    }
    return [bytes.length, ...bytes];
  });
  return toHex(new Uint8Array([...parts.flat(), 0]));
}

/**
 * Salt of the account's own PermissionedResolver. Same scheme as contracts-v2
 * `computeOwnedResolverSalt` (script/setup.ts), so the ENS app recognises it.
 */
export function ownedResolverSalt(owner: Address, version = 0n): bigint {
  return BigInt(
    keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }],
        [keccak256(stringToHex("OwnedResolver")), owner, version],
      ),
    ),
  );
}

/**
 * The batch executed by the user's smart account in one user operation:
 *   1. deploy its PermissionedResolver via VerifiableFactory, initialised with
 *      addr(60) = account (or just set the record if the resolver exists),
 *   2. claim `<label>.<parent>` from the JobHook registrar (minted to account),
 *   3. set the primary name on the v1 ReverseRegistrar (addr.reverse).
 */
export function buildClaimCalls({
  label,
  parentName,
  account,
  resolver,
  resolverDeployed,
  addresses,
  avatar,
}: {
  label: string;
  parentName: string;
  account: Address;
  /** VerifiableFactory.predictProxyAddress(account, ownedResolverSalt(account)) */
  resolver: Address;
  resolverDeployed: boolean;
  addresses: ClaimAddresses;
  /** Optional ENSIP-12 `avatar` text record (e.g. the generated picture as a data URL). */
  avatar?: string;
}): ClaimCall[] {
  const name = `${label}.${parentName}`;
  const setAddr = encodeFunctionData({
    abi: permissionedResolverAbi,
    functionName: "setAddress",
    args: [dnsEncode(name), COIN_TYPE_ETH, account],
  });
  const recordCalls: Hex[] = [setAddr];
  if (avatar) {
    recordCalls.push(
      encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setText",
        args: [dnsEncode(name), "avatar", avatar],
      }),
    );
  }

  const resolverCall: ClaimCall = resolverDeployed
    ? {
        to: resolver,
        value: 0n,
        data:
          recordCalls.length === 1
            ? setAddr
            : encodeFunctionData({ abi: permissionedResolverAbi, functionName: "multicall", args: [recordCalls] }),
      }
    : {
        to: addresses.verifiableFactory,
        value: 0n,
        data: encodeFunctionData({
          abi: verifiableFactoryAbi,
          functionName: "deployProxy",
          args: [
            addresses.permissionedResolverImpl,
            ownedResolverSalt(account),
            encodeFunctionData({
              abi: permissionedResolverAbi,
              functionName: "initialize",
              args: [[{ account, roleBitmap: ALL_ROLES }], recordCalls],
            }),
          ],
        }),
      };

  return [
    resolverCall,
    {
      to: addresses.subnameRegistrar,
      value: 0n,
      data: encodeFunctionData({
        abi: subnameRegistrarAbi,
        functionName: "claim",
        args: [label, resolver],
      }),
    },
    {
      to: addresses.reverseRegistrar,
      value: 0n,
      data: encodeFunctionData({
        abi: reverseRegistrarAbi,
        functionName: "setName",
        args: [name],
      }),
    },
  ];
}
