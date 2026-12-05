import {
  concat,
  encodeAbiParameters,
  keccak256,
  namehash,
  numberToHex,
  stringToBytes,
  stringToHex,
  toHex,
  type Address,
  type Hex,
} from "viem";

export const COIN_TYPE_ETH = 60n;

/** DNS wire format (ENSIP-10), e.g. "trader-agent.eth" -> 0x0c7472…0365746800 */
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

/** `.eth` labels the ETHRegistrar accepts: lowercase a-z, 0-9 and inner hyphens, 3+ chars. */
export function assertSellerLabel(label: string) {
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label) || label.length < 3) {
    throw new Error(
      `"${label}" isn't a valid seller label: use 3+ lowercase letters, digits or inner hyphens (no ".eth")`,
    );
  }
}

/** labelhash as the uint256 token/resource id the ETHRegistry takes. */
export function labelId(label: string): bigint {
  return BigInt(keccak256(stringToHex(label)));
}

function scopedSalt(tag: string, name: string, version: bigint): bigint {
  return BigInt(
    keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }],
        [keccak256(stringToHex(tag)), namehash(name), version],
      ),
    ),
  );
}

/**
 * VerifiableFactory salts for the seller's three contracts. The registry uses
 * contracts-v2's `computeUserRegistrySalt` scheme (same as
 * JobHookEnsSetup._userRegistrySalt), so the ENS app recognises it. The two
 * resolvers use JobHook-specific tags so they never collide with an
 * "OwnedResolver" the seller made in the ENS app.
 */
export const sellerSalts = (name: string, version = 0n) => ({
  mainResolver: scopedSalt("JobHookSellerResolver", name, version),
  executorResolver: scopedSalt("JobHookExecutorResolver", name, version),
  executorRegistry: scopedSalt("UserRegistry", name, version),
});

/**
 * ERC-7930 interoperable address for an EVM contract:
 * version 0x0001 | chain type 0x0000 | chain ref length | chain ref | addr length | addr.
 */
export function erc7930Address(chainId: number, address: Address): Hex {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  return concat([
    "0x00010000",
    numberToHex(ref.length / 2, { size: 1 }),
    `0x${ref}`,
    "0x14",
    address.toLowerCase() as Hex,
  ]);
}

/** ENSIP-25 text key linking a name to an ERC-8004 agent. Value is "1". */
export function agentRegistrationKey(
  chainId: number,
  identityRegistry: Address,
  agentId: bigint,
): string {
  return `agent-registration[${erc7930Address(chainId, identityRegistry)}][${agentId}]`;
}
