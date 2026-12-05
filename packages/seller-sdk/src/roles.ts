// Role bitmaps from ensdomains/contracts-v2 v1.0.1. Each role is one nybble;
// its admin role sits 128 bits higher.

/** contracts/src/access-control/libraries/EACBaseRolesLib.sol */
export const ALL_ROLES =
  0x1111111111111111111111111111111111111111111111111111111111111111n;

const admin = (role: bigint) => role << 128n;

/** contracts/src/resolver/libraries/PermissionedResolverLib.sol */
export const ResolverRoles = {
  ROLE_SET_ADDRESS: 1n << 0n,
  ROLE_SET_TEXT: 1n << 4n,
  ROLE_SET_CONTENTHASH: 1n << 8n,
  ROLE_SET_ABI: 1n << 12n,
  ROLE_SET_INTERFACE: 1n << 16n,
  ROLE_SET_NAME: 1n << 20n,
  ROLE_SET_DATA: 1n << 24n,
  ROLE_LINK: 1n << 28n,
  ROLE_CAN_NAME: 1n << 120n,
  ROLE_UPGRADE: 1n << 124n,
} as const;

/** contracts/src/registry/libraries/RegistryRolesLib.sol */
export const RegistryRoles = {
  ROLE_REGISTRAR: 1n << 0n,
  ROLE_REGISTER_RESERVED: 1n << 4n,
  ROLE_SET_PARENT: 1n << 8n,
  ROLE_UNREGISTER: 1n << 12n,
  ROLE_RENEW: 1n << 16n,
  ROLE_SET_SUBREGISTRY: 1n << 20n,
  ROLE_SET_RESOLVER: 1n << 24n,
  ROLE_CAN_TRANSFER: 1n << 28n,
  ROLE_SET_URI: 1n << 36n,
  ROLE_UPGRADE: 1n << 124n,
} as const;

const withAdmin = (...roles: bigint[]) =>
  roles.reduce((acc, r) => acc | r | admin(r), 0n);

const R = ResolverRoles;

/**
 * Seller's root roles on its main resolver (design doc section 5.1): every setter
 * except text, plus their admins. No ROLE_SET_TEXT(_ADMIN), ROLE_LINK or
 * ROLE_UPGRADE, so the `jobhook.*` score records stay JobHookRecords' alone.
 */
export const SELLER_MAIN_RESOLVER_ROLES = withAdmin(
  R.ROLE_SET_ADDRESS,
  R.ROLE_SET_CONTENTHASH,
  R.ROLE_SET_DATA,
  R.ROLE_SET_ABI,
  R.ROLE_SET_INTERFACE,
  R.ROLE_SET_NAME,
);

/** JobHookRecords' root roles on every seller's main resolver. */
export const RECORDS_WRITER_ROLES = withAdmin(R.ROLE_SET_TEXT);

/** Roles the seller must NOT hold on its main resolver for registerSeller to pass. */
export const FORBIDDEN_SELLER_RESOLVER_ROLES =
  R.ROLE_SET_TEXT | admin(R.ROLE_SET_TEXT) | R.ROLE_LINK | R.ROLE_UPGRADE;

const G = RegistryRoles;

/**
 * Seller's root roles on its executor UserRegistry: issue, renew and revoke
 * executor subnames, grant ROLE_UNREGISTER per token to the buyer and
 * JobMarket, and set the canonical parent. Nobody gets ROLE_UPGRADE(_ADMIN).
 * ROLE_RENEW lets one executor per buyer outlive its first order; registries
 * deployed before it was added register executors with a long expiry instead.
 */
export const SELLER_EXECUTOR_REGISTRY_ROLES =
  G.ROLE_REGISTRAR |
  G.ROLE_RENEW |
  G.ROLE_UNREGISTER |
  admin(G.ROLE_UNREGISTER) |
  G.ROLE_SET_PARENT;
