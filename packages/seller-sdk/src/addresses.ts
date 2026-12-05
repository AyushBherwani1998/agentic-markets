import type { Address } from "viem";

export const SEPOLIA_CHAIN_ID = 11155111;

/**
 * Contracts the onboarding flow touches. Everything except the JobHook
 * contracts is already deployed on Sepolia (design doc section 15). The JobHook
 * contracts are optional until they are deployed: the steps that need them
 * show up as `blocked` in the plan.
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
  // JobHook (packages/contracts, deployed 2026-12-06)
  jobHookRecords?: Address;
  jobMarket?: Address;
  /** The Uniswap v4 hook every job pool uses. */
  jobHook?: Address;
  /** The executor's entry point for fills. */
  jobRouter?: Address;
  disputeModule?: Address;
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
  // packages/contracts/deployments/sepolia/jobhook-contracts.json
  jobHookRecords: "0x4359De2D4FFb07628D035C5c0eE5Eb984FADb4f0",
  jobMarket: "0xCeAc7edA33e14A9843522d375026AF7F3edA26d4",
  jobHook: "0xc3206B03A047097db57cF72a756Dd5a4255c00C0",
  jobRouter: "0xa270abC65439e2fE646f0d7fca2811c716384a48",
};

/** Uniswap v4 on Sepolia (developers.uniswap.org/docs/protocols/v4/deployments). */
export const uniswapV4Sepolia = {
  poolManager: "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543",
  stateView: "0xe1dd9c3fa50edb962e442f60dfbc432e24537e4c",
} as const satisfies Record<string, Address>;
