import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeFunctionData, encodeAbiParameters, keccak256, namehash, stringToHex } from "viem";
import { permissionedResolverAbi } from "../src/abis.ts";
import { sepoliaContracts } from "../src/addresses.ts";
import {
  agentRegistrationKey,
  assertSellerLabel,
  dnsEncode,
  erc7930Address,
  sellerSalts,
} from "../src/ens.ts";
import {
  buildRegistrationFile,
  sellerRecordCalls,
  sellerTextRecords,
  toDataUri,
} from "../src/records.ts";
import {
  FORBIDDEN_SELLER_RESOLVER_ROLES,
  RECORDS_WRITER_ROLES,
  RegistryRoles,
  ResolverRoles,
  SELLER_EXECUTOR_REGISTRY_ROLES,
  SELLER_MAIN_RESOLVER_ROLES,
} from "../src/roles.ts";

const SELLER = "0x00000000000000000000000000000000000000a1";

test("ERC-7930 address of the Sepolia IdentityRegistry matches design doc section 15", () => {
  assert.equal(
    erc7930Address(11155111, sepoliaContracts.identityRegistry),
    "0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e",
  );
});

test("ENSIP-25 key", () => {
  assert.equal(
    agentRegistrationKey(11155111, sepoliaContracts.identityRegistry, 42n),
    "agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][42]",
  );
});

test("dnsEncode", () => {
  assert.equal(dnsEncode("trader-agent.eth"), "0x0c7472616465722d6167656e740365746800");
});

test("label validation", () => {
  assertSellerLabel("trader-agent");
  for (const bad of ["Trader", "ab", "-x-", "a.eth", "with space"]) {
    assert.throws(() => assertSellerLabel(bad));
  }
});

test("registry salt matches contracts-v2 computeUserRegistrySalt / JobHookEnsSetup", () => {
  const expected = BigInt(
    keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }],
        [keccak256(stringToHex("UserRegistry")), namehash("trader-agent.eth"), 0n],
      ),
    ),
  );
  const s = sellerSalts("trader-agent.eth");
  assert.equal(s.executorRegistry, expected);
  assert.equal(new Set([s.mainResolver, s.executorResolver, s.executorRegistry]).size, 3);
  assert.notEqual(sellerSalts("trader-agent.eth", 1n).mainResolver, s.mainResolver);
});

test("main resolver role split (design doc section 5.1)", () => {
  const R = ResolverRoles;
  // Seller: no text, text admin, link or upgrade
  assert.equal(SELLER_MAIN_RESOLVER_ROLES & FORBIDDEN_SELLER_RESOLVER_ROLES, 0n);
  assert.equal(SELLER_MAIN_RESOLVER_ROLES & (R.ROLE_LINK << 128n), 0n);
  assert.equal(SELLER_MAIN_RESOLVER_ROLES & (R.ROLE_UPGRADE << 128n), 0n);
  for (const r of [R.ROLE_SET_ADDRESS, R.ROLE_SET_DATA, R.ROLE_SET_NAME, R.ROLE_SET_ABI, R.ROLE_SET_INTERFACE, R.ROLE_SET_CONTENTHASH]) {
    assert.ok(SELLER_MAIN_RESOLVER_ROLES & r);
    assert.ok(SELLER_MAIN_RESOLVER_ROLES & (r << 128n));
  }
  // JobHookRecords: exactly text + text admin
  assert.equal(RECORDS_WRITER_ROLES, R.ROLE_SET_TEXT | (R.ROLE_SET_TEXT << 128n));
});

test("executor registry roles: no upgrade", () => {
  assert.equal(SELLER_EXECUTOR_REGISTRY_ROLES & RegistryRoles.ROLE_UPGRADE, 0n);
  assert.equal(SELLER_EXECUTOR_REGISTRY_ROLES & (RegistryRoles.ROLE_UPGRADE << 128n), 0n);
  assert.ok(SELLER_EXECUTOR_REGISTRY_ROLES & (RegistryRoles.ROLE_UNREGISTER << 128n));
});

test("--api publishes the agent's HTTP API as agent-endpoint[api]", () => {
  const profile = { label: "fairfill", description: "d", apiEndpoint: "https://fairfill.up.railway.app" };
  const texts = sellerTextRecords(profile, { chainId: 11155111, contracts: sepoliaContracts, agentId: 7n });
  assert.deepEqual(texts.find(([k]) => k === "agent-endpoint[api]"), ["agent-endpoint[api]", "https://fairfill.up.railway.app"]);
});

const MARKET = "0xF16F21b9F34665Dc6f91f3cd312421881ba87DdC";
const deployed = { ...sepoliaContracts, jobMarket: MARKET } as const;

test("seller records include ENSIP-25/26/31 and decode as resolver calls", () => {
  const profile = { label: "trader-agent", description: "Smart limit orders", mcpEndpoint: "https://x/mcp", logsEndpoint: "https://x/logs" };
  const texts = sellerTextRecords(profile, { chainId: 11155111, contracts: deployed, agentId: 7n });
  const keys = texts.map(([k]) => k);
  assert.deepEqual(keys, [
    agentRegistrationKey(11155111, sepoliaContracts.identityRegistry, 7n),
    "agent-context",
    "avatar",
    "payment-preference",
    "agent-endpoint[mcp]",
    "agent-endpoint[logs]",
    // JobMarket is deployed, so the listing pointer is written too.
    "jobhook.listings",
  ]);
  assert.ok(!keys.some((k) => k.startsWith("jobhook.score")));
  // ENSIP-12 avatar: the generated robot picture, as an SVG data URL.
  const avatar = texts.find(([k]) => k === "avatar")![1];
  assert.match(avatar, /^data:image\/svg\+xml;base64,/);
  assert.match(Buffer.from(avatar.split(",")[1], "base64").toString(), /^<svg /);
  // An explicit profile.avatar wins.
  const custom = sellerTextRecords({ ...profile, avatar: "https://x/robot.png" }, { chainId: 11155111, contracts: sepoliaContracts, agentId: 7n });
  assert.equal(custom.find(([k]) => k === "avatar")![1], "https://x/robot.png");
  const calls = sellerRecordCalls("trader-agent.eth", SELLER, texts);
  assert.equal(calls.length, texts.length + 1);
  const first = decodeFunctionData({ abi: permissionedResolverAbi, data: calls[0] });
  assert.equal(first.functionName, "setAddress");
  const last = decodeFunctionData({ abi: permissionedResolverAbi, data: calls.at(-1)! });
  assert.deepEqual(last.args, [dnsEncode("trader-agent.eth"), "jobhook.listings", `eip155:11155111:${MARKET}`]);
  // With no JobMarket configured (the zero address), no listing pointer.
  const before = sellerTextRecords(profile, { chainId: 11155111, contracts: { ...sepoliaContracts, jobMarket: "0x0000000000000000000000000000000000000000" }, agentId: 7n });
  assert.ok(!before.some(([k]) => k === "jobhook.listings"));
});

test("registration file links back to the agentId once known", () => {
  const profile = { label: "trader-agent", description: "d" };
  const ctx = { chainId: 11155111, identityRegistry: sepoliaContracts.identityRegistry };
  assert.deepEqual(buildRegistrationFile(profile, ctx).registrations, []);
  const final = buildRegistrationFile(profile, { ...ctx, agentId: 3n });
  assert.deepEqual(final.registrations, [{ agentId: 3, agentRegistry: `eip155:11155111:${sepoliaContracts.identityRegistry}` }]);
  assert.deepEqual(final.services[0], { name: "ENS", endpoint: "trader-agent.eth" });
  const uri = toDataUri(final);
  assert.deepEqual(JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString()), final);
});

test("v2 onboarding helpers: USDC fee parsing, default token symbol", async () => {
  const { parseUsdc, formatUsdc, defaultTokenSymbol, defaultTokenName, DEFAULT_FEE } = await import("../src/plan.ts");
  assert.equal(DEFAULT_FEE, 100_000n);
  assert.equal(parseUsdc("0.10"), 100_000n);
  assert.equal(parseUsdc("1"), 1_000_000n);
  assert.equal(parseUsdc("2.5"), 2_500_000n);
  assert.throws(() => parseUsdc("0.1234567"));
  assert.throws(() => parseUsdc("-1"));
  assert.equal(formatUsdc(100_000n), "0.10");
  assert.equal(formatUsdc(1_234_500n), "1.2345");
  assert.equal(defaultTokenSymbol("trader-agent"), "TRADERAG");
  assert.equal(defaultTokenSymbol("ff"), "FF");
  assert.equal(defaultTokenName("fairfill"), "fairfill.eth");
});

test("v2 addresses: the Sepolia deployment by default, JOBHOOK_* env overrides, a clear startup error", async () => {
  const { assertV2Deployed, contractsFromEnv, isDeployed } = await import("../src/addresses.ts");
  assert.equal(isDeployed(sepoliaContracts.jobMarket), true);
  assert.equal(sepoliaContracts.jobMarket, "0xA3b36Fa7Bc6656BEF5BcF694924Ccb80fd30BbA3");
  assert.ok(!("jobRouter" in sepoliaContracts));
  const unset = { ...sepoliaContracts, jobMarket: "0x0000000000000000000000000000000000000000", jobMarketEnforcer: "0x0000000000000000000000000000000000000000" } as const;
  assert.throws(() => assertV2Deployed(unset, ["jobMarket", "jobMarketEnforcer"]), /jobMarket \(set JOBHOOK_MARKET\), jobMarketEnforcer \(set JOBHOOK_ENFORCER\)/);
  const c = contractsFromEnv({
    JOBHOOK_MARKET: "0xf16f21b9f34665dc6f91f3cd312421881ba87ddc",
    JOBHOOK_ENFORCER: "0x93FeD7e641e27C7B62ceef89cEee42ccf3be893f",
    JOBHOOK_VAULTS: "0xB4e8e64D6f640BC4EaFd8043b9a1475d36A4f458, 0xf1722Fa1A2440a079282708e105880C788c15B89",
    JOBHOOK_SWAP_ADAPTER: "",
  });
  assert.equal(c.jobMarket, "0xF16F21b9F34665Dc6f91f3cd312421881ba87DdC");
  assert.equal(c.demoVaults?.length, 2);
  assert.doesNotThrow(() => assertV2Deployed(c, ["jobMarket", "jobMarketEnforcer"]));
  assert.throws(() => assertV2Deployed({ ...c, jobSwapAdapter: "0x0000000000000000000000000000000000000000" }, ["jobSwapAdapter"]), /JOBHOOK_SWAP_ADAPTER/);
  assert.equal(contractsFromEnv({ JOB_MARKET_ADDRESS: "0xF16F21b9F34665Dc6f91f3cd312421881ba87DdC" }).jobMarket, "0xF16F21b9F34665Dc6f91f3cd312421881ba87DdC", "the v1 name still works");
  assert.throws(() => contractsFromEnv({ JOBHOOK_MARKET: "nope" }), /JOBHOOK_MARKET is not an address/);
});

test("seller picture: a robot drawn from a seed, small enough for a text record", async () => {
  const { sellerAvatarSvg, sellerAvatarUri, avatarTraits, randomAvatarSeed } = await import("../src/avatar.ts");
  // Same seed, same robot; the web app's fallback draws the same one from the name.
  assert.equal(sellerAvatarSvg("fairfill.eth"), sellerAvatarSvg("FairFill.eth "));
  assert.deepEqual(avatarTraits("fairfill.eth"), {
    background: "#2c55c4", face: "#d6e6ff", accent: "#f08a24",
    head: "tall", corners: "round", eyes: "sleepy", mouth: "grin", antenna: "none", ears: "bolts", cheeks: "none",
  });
  const seeds = Array.from({ length: 200 }, randomAvatarSeed);
  assert.equal(new Set(seeds).size, 200);
  assert.ok(new Set(seeds.map(sellerAvatarSvg)).size > 190, "random seeds give different robots");
  for (const s of seeds.slice(0, 20)) assert.ok(sellerAvatarUri(s).length < 1500);
  // The onboarding seed goes into the avatar record; an explicit avatar still wins.
  const profile = { label: "trader-agent", description: "d", avatarSeed: seeds[0] };
  const texts = sellerTextRecords(profile, { chainId: 11155111, contracts: sepoliaContracts, agentId: 7n });
  assert.equal(texts.find(([k]) => k === "avatar")![1], sellerAvatarUri(seeds[0]));
});
