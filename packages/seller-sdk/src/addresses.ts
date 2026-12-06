import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address } from "viem";

export const SEPOLIA_CHAIN_ID = 11155111;

/**
 * Contracts the onboarding flow and the agent touch. Everything except the JobHook
 * v2 contracts is already deployed on Sepolia (design doc section 15). A JobHook
 * address that is missing or the zero address counts as not deployed: the
 * onboarding steps that need it show up as `blocked`, and the agent refuses to start.
 */
export type SellerContracts = {
  // ERC-8004 (erc-8004/erc-8004-contracts, v2.0.0)
  identityRegistry: Address;
  // ENSv2 (ensdomains/contracts-v2 v1.0.1)
  ethRegistry: Address;
  ethRegistrar: Address;
  universalResolver: Address;
  verifiableFactory: Address;
  permissionedResolverImpl: Address;
  userRegistryImpl: Address;
  reverseRegistrar: Address;
  /** contracts-v2 MockUSDC: the ETHRegistrar's payment token on Sepolia, permissionless mint. */
  ensPaymentToken: Address;
  /** Circle test USDC: the seller bond and the payout asset. */
  usdc: Address;
  // JobHook
  /** v1 JobHookRecords, reused by v2: sellers' main resolvers fix its address as the text writer. */
  jobHookRecords?: Address;
  /** JobMarket v2: registry, bond and stake, fee escrow, challenge window. */
  jobMarket?: Address;
  /** AgentTokens: launches each seller's token and its JobHook pool. */
  agentTokens?: Address;
  /** The v2 Uniswap v4 hook on every agent-token pool. */
  jobHook?: Address;
  /** JobMarketEnforcer: the caveat on every hire delegation (no venue registry: any call, result checked). */
  jobMarketEnforcer?: Address;
  /** JobMandates: position management over time (streamed fee, delegation redeemed many times). */
  jobMandates?: Address;
  /** JobSwapAdapter: the swap venue sellers call from the buyer's account. */
  jobSwapAdapter?: Address;
  /**
   * ERC-4626 vaults a yield seller considers (config, env JOBHOOK_VAULTS): DemoVaultA/B from the
   * deployment by default. There is no on-chain list: a seller may use any ERC-4626 vault, and
   * the enforcer values every call target whose `asset()` is the order's asset.
   */
  demoVaults?: Address[];
  disputeModule?: Address;
  // Third-party contracts the v2 job flow uses
  /** Uniswap v4 V4Quoter: quotes a pool by simulating the swap (eth_call). */
  v4Quoter?: Address;
  /** Delegation Framework v1.3 ERC20BalanceChangeEnforcer (hire delegation caveat). */
  erc20BalanceChangeEnforcer?: Address;
  /** Delegation Framework v1.3 NativeBalanceChangeEnforcer (hire delegation caveat, ETH out). */
  nativeBalanceChangeEnforcer?: Address;
};

export const sepoliaContracts: SellerContracts = {
  identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
  ethRegistry: "0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4",
  ethRegistrar: "0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3",
  universalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
  verifiableFactory: "0xDa70306C98E97eCe36F997a21368e53298572991",
  permissionedResolverImpl: "0x115eb53F0c60696633855F90b138178Fb40b2b2C",
  userRegistryImpl: "0x0822d199699f0a9D378617817a1439663234a126",
  reverseRegistrar: "0xA0a1AbcDAe1a2a4A2EF8e9113Ff0e02DD81DC0C6",
  ensPaymentToken: "0x240b0316Df57887DBBE58b586508b19e633a14aa",
  usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
  v4Quoter: "0x61b3f2011a92d183c7dbadbda940a7555ccf9227",
  erc20BalanceChangeEnforcer: "0xcdF6aB796408598Cea671d79506d7D48E97a5437",
  nativeBalanceChangeEnforcer: "0xbD7B277507723490Cd50b12EaaFe87C616be6880",
  // v1, reused by v2 (packages/contracts/deployments/sepolia/jobhook-contracts.json)
  jobHookRecords: "0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0",
  // ---- JobHook v2 ------------------------------------------------------------------------
  // DeployJobHook v2, Sepolia block 12280453 (packages/contracts/deployments/sepolia/jobhook-contracts.json)
  jobMarket: "0xA3b36Fa7Bc6656BEF5BcF694924Ccb80fd30BbA3",
  agentTokens: "0xf17f1E4580efCC6EE127cd27b954F1E70Ef0B300",
  jobHook: "0x5e7Ef5f739E9512a0062Aa723Dc35AeC6cda60c4",
  jobMarketEnforcer: "0x01E66F52dBeF24b80378ab44BC363F761F16FFb4",
  jobMandates: "0xEf18FE2526c2F27154A5fEE3AE3A0cf103E1db12",
  jobSwapAdapter: "0x4F8089468AAb6545C4E6D3a572b1D4C3fA4e5441",
  // DemoVaultA, DemoVaultB (set rates, testnet demos) and CompoundUSDCVault (real Compound III yield
  // on Circle USDC, packages/contracts/deployments/sepolia/compound-usdc-vault.json).
  demoVaults: [
    "0x3183694776132B4bbd59Cccd7aa54D554Fa6D918",
    "0x7AeE1565399311636b57420BfbC8B5499745b936",
    "0x77DE942F6C59bC24382700c02eF96172D73EDb75",
  ],
  // ---------------------------------------------------------------------------------------
};

/** Uniswap v4 on Sepolia (developers.uniswap.org/docs/protocols/v4/deployments). */
export const uniswapV4Sepolia = {
  poolManager: "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543",
  stateView: "0xe1dd9c3fa50edb962e442f60dfbc432e24537e4c",
} as const satisfies Record<string, Address>;

/** Native ETH as a v4 currency and as an order's `tokenOut` (Balance outcome). */
export const NATIVE_ETH: Address = zeroAddress;

/** True for a configured (non-empty, non-zero) address. */
export const isDeployed = (a: Address | undefined | null): a is Address => !!a && !isAddressEqual(a, zeroAddress);

/**
 * Env overrides for the v2 contracts, each under its JOBHOOK_* name (with the older
 * *_ADDRESS name as an alias where one existed):
 *   JOBHOOK_MARKET (JOB_MARKET_ADDRESS), JOBHOOK_AGENT_TOKENS, JOBHOOK_ENFORCER,
 *   JOBHOOK_MANDATES, JOBHOOK_SWAP_ADAPTER, JOBHOOK_HOOK, JOBHOOK_VAULTS (comma-separated),
 *   JOBHOOK_RECORDS (JOBHOOK_RECORDS_ADDRESS)
 * Unset or empty variables keep the default. Throws on a malformed address.
 */
export function v2ContractsFromEnv(env: Record<string, string | undefined>): Partial<SellerContracts> {
  const one = (...names: string[]): Address | undefined => {
    for (const n of names) {
      const v = env[n]?.trim();
      if (!v) continue;
      if (!isAddress(v)) throw new Error(`${n} is not an address: ${v}`);
      return getAddress(v);
    }
    return undefined;
  };
  const vaults = env.JOBHOOK_VAULTS?.trim();
  const out: Partial<SellerContracts> = {
    jobMarket: one("JOBHOOK_MARKET", "JOB_MARKET_ADDRESS"),
    agentTokens: one("JOBHOOK_AGENT_TOKENS"),
    jobMarketEnforcer: one("JOBHOOK_ENFORCER"),
    jobMandates: one("JOBHOOK_MANDATES"),
    jobSwapAdapter: one("JOBHOOK_SWAP_ADAPTER"),
    jobHook: one("JOBHOOK_HOOK"),
    jobHookRecords: one("JOBHOOK_RECORDS", "JOBHOOK_RECORDS_ADDRESS"),
    demoVaults: vaults
      ? vaults.split(",").map((v, i) => {
          if (!isAddress(v.trim())) throw new Error(`JOBHOOK_VAULTS[${i}] is not an address: ${v}`);
          return getAddress(v.trim());
        })
      : undefined,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as Partial<SellerContracts>;
}

/** The Sepolia defaults with env overrides applied (see v2ContractsFromEnv). */
export function contractsFromEnv(env: Record<string, string | undefined>): SellerContracts {
  return { ...sepoliaContracts, ...v2ContractsFromEnv(env) };
}

const ENV_NAME: Partial<Record<keyof SellerContracts, string>> = {
  jobMarket: "JOBHOOK_MARKET",
  agentTokens: "JOBHOOK_AGENT_TOKENS",
  jobMarketEnforcer: "JOBHOOK_ENFORCER",
  jobMandates: "JOBHOOK_MANDATES",
  demoVaults: "JOBHOOK_VAULTS",
  jobSwapAdapter: "JOBHOOK_SWAP_ADAPTER",
  jobHook: "JOBHOOK_HOOK",
};

/**
 * Throws one readable error listing every needed v2 contract that is still unset (the zero
 * address until DeployJobHook v2 broadcasts) and the env var that overrides it.
 */
export function assertV2Deployed(c: SellerContracts, needed: (keyof SellerContracts)[]) {
  const missing = needed.filter((k) => !isDeployed(c[k] as Address | undefined));
  if (missing.length) {
    throw new Error(
      `JobHook v2 isn't configured: ${missing.map((k) => `${k} (set ${ENV_NAME[k] ?? k})`).join(", ")}. ` +
        "The Sepolia defaults are filled in after DeployJobHook v2 broadcasts; until then set the env vars.",
    );
  }
}
