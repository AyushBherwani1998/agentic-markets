import { hashDelegation } from "@metamask/smart-accounts-kit/utils";
import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";
import { HttpError } from "./terms.ts";

/**
 * The buyer's signed ERC-7710 delegation to their executor for one order, as the web
 * app sends it at attach time. The executor redeems it through the DelegationManager
 * (docs/seller-protocol.md section 6). JSON-safe: salt is hex.
 */
export type StoredDelegation = {
  delegate: Address;
  delegator: Address;
  authority: Hex;
  caveats: { enforcer: Address; terms: Hex; args: Hex }[];
  salt: Hex;
  signature: Hex;
};

const MAX_CAVEATS = 16;

const addr = (v: unknown, field: string): Address => {
  if (typeof v !== "string" || !isAddress(v)) throw new HttpError(400, `${field} must be an address`);
  return getAddress(v);
};
const hex = (v: unknown, field: string): Hex => {
  if (typeof v !== "string" || !isHex(v)) throw new HttpError(400, `${field} must be hex`);
  return v;
};

/** Validates a delegation from a request body. Throws a 400 on anything malformed. */
export function parseDelegation(v: unknown): StoredDelegation {
  if (typeof v !== "object" || v === null) throw new HttpError(400, "delegation must be an object");
  const d = v as Record<string, unknown>;
  if (!Array.isArray(d.caveats) || d.caveats.length > MAX_CAVEATS) {
    throw new HttpError(400, `delegation.caveats must be an array of at most ${MAX_CAVEATS}`);
  }
  const caveats = d.caveats.map((c, i) => {
    if (typeof c !== "object" || c === null) throw new HttpError(400, `delegation.caveats[${i}] must be an object`);
    const cv = c as Record<string, unknown>;
    return {
      enforcer: addr(cv.enforcer, `delegation.caveats[${i}].enforcer`),
      terms: hex(cv.terms, `delegation.caveats[${i}].terms`),
      args: hex(cv.args ?? "0x", `delegation.caveats[${i}].args`),
    };
  });
  const authority = hex(d.authority, "delegation.authority");
  if (authority.length !== 66) throw new HttpError(400, "delegation.authority must be 32-byte hex");
  const signature = hex(d.signature, "delegation.signature");
  if (signature === "0x") throw new HttpError(400, "delegation must be signed");
  return {
    delegate: addr(d.delegate, "delegation.delegate"),
    delegator: addr(d.delegator, "delegation.delegator"),
    authority,
    caveats,
    salt: hex(d.salt, "delegation.salt"),
    signature,
  };
}

/** EIP-712 hash, equal to `DelegationManager.getDelegationHash` (signature excluded). */
export const delegationHash = (d: StoredDelegation): Hex => hashDelegation(d);
