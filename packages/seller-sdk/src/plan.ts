import {
  encodeFunctionData,
  isAddressEqual,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import {
  agentTokensAbi,
  erc20Abi,
  ethRegistrarAbi,
  identityRegistryAbi,
  jobMandatesAbi,
  jobMarketAbi,
  permissionedResolverAbi,
  registryAbi,
  reverseRegistrarAbi,
  userRegistryAbi,
  verifiableFactoryAbi,
} from "./abis.ts";
import { isDeployed, SEPOLIA_CHAIN_ID, sepoliaContracts, type SellerContracts } from "./addresses.ts";
import { assertSellerLabel, labelId, sellerSalts } from "./ens.ts";
import {
  agentURIFor,
  sellerName,
  sellerRecordCalls,
  sellerTextRecords,
  type SellerProfile,
} from "./records.ts";
import {
  ALL_ROLES,
  FORBIDDEN_SELLER_RESOLVER_ROLES,
  RECORDS_WRITER_ROLES,
  ResolverRoles,
  SELLER_EXECUTOR_REGISTRY_ROLES,
  SELLER_MAIN_RESOLVER_ROLES,
} from "./roles.ts";

/** What onboarding remembers between runs (the CLI keeps it in a JSON file). */
export type OnboardingState = {
  /** ERC-8004 agentId, known after `identity.register`. */
  agentId?: bigint;
  /** Commit-reveal secret for the `.eth` registration. */
  secret?: Hex;
  /** Set once JobMarket.registerSeller succeeded. The plan also reads `sellerOf` on chain. */
  registerSellerTx?: Hex;
  /** Seed of the seller's generated picture (`avatar` record), picked once and kept across runs. */
  avatarSeed?: string;
};

export type StepId =
  | "identity.register"
  | "ens.commit"
  | "ens.mainResolver"
  | "ens.executorResolver"
  | "ens.executorRegistry"
  | "ens.register"
  | "ens.setResolver"
  | "ens.setSubregistry"
  | "ens.setParent"
  | "ens.primaryName"
  | "identity.finalizeURI"
  | "identity.approveDisputeModule"
  | "market.registerSeller"
  | "agent.launchToken"
  | "market.addStake"
  | "market.listService"
  | "mandates.list";

/**
 * done: nothing to do. ready: `calls` can be sent now, in order.
 * waiting: ready at `readyAt` (unix seconds). blocked: needs something that
 * isn't there yet (`detail` says what). needs-input: needs a value from you.
 */
export type StepStatus = "done" | "ready" | "waiting" | "blocked" | "needs-input";

export type Call = { to: Address; data: Hex; value: bigint };

export type Step = {
  id: StepId;
  title: string;
  status: StepStatus;
  detail?: string;
  calls: Call[];
  readyAt?: number;
};

export type OnboardingPlan = {
  seller: Address;
  name: string;
  label: string;
  agentId?: bigint;
  addresses: {
    mainResolver: Address;
    executorResolver: Address;
    executorRegistry: Address;
  };
  commitment?: Hex;
  steps: Step[];
  warnings: string[];
};

export type PlanOptions = {
  client: PublicClient;
  /** The seller agent's address (EOA in the MVP); it sends every call. */
  seller: Address;
  profile: SellerProfile;
  state?: OnboardingState;
  contracts?: Partial<SellerContracts>;
  chainId?: number;
  /** Bump to deploy fresh resolvers/registry (new salts) if the old ones are wrong. */
  version?: bigint;
  /** `.eth` registration length. Default 365 days. */
  durationSeconds?: bigint;
  /** Seller bond to approve, in USDC base units. Default: JobMarket's `config().minBond`. */
  bond?: bigint;
  /** Flat fee per job for JobMarket.listService, in USDC base units (6 decimals). Default 100_000 (0.10 USDC). */
  fee?: bigint;
  /**
   * Price per day for mandates (JobMandates.listMandates), in USDC base units. Unset: no mandate
   * step (mandates stay as they are); 0 stops offering them.
   */
  mandateFee?: bigint;
  /** Agent token name for AgentTokens.launch. Default: the seller's ENS name. */
  tokenName?: string;
  /** Agent token symbol. Default: the ENS label, uppercase, letters and digits, at most 8 characters. */
  tokenSymbol?: string;
  /**
   * Development only: with no JobHookRecords address, give the seller every
   * role on its main resolver so the rest of the flow can be tested.
   * JobMarket.registerSeller will reject a resolver made this way.
   */
  devMode?: boolean;
};

const call = (to: Address, data: Hex): Call => ({ to, data, value: 0n });

/** 0.10 USDC per job. */
export const DEFAULT_FEE = 100_000n;

/** The agent token's default name: the seller's ENS name. */
export const defaultTokenName = (label: string) => `${label}.eth`;

/** The default symbol: the ENS label, uppercase, letters and digits only, at most 8 characters. */
export const defaultTokenSymbol = (label: string) => label.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) || "AGENT";

/** USDC base units (6 decimals) as a decimal string, e.g. 100000 → "0.10". */
export function formatUsdc(units: bigint): string {
  const whole = units / 1_000_000n;
  const frac = (units % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${frac}`;
}

/** "0.10" or "1" (USDC) → base units. Throws on more than 6 decimals or anything that isn't a number. */
export function parseUsdc(v: string): bigint {
  const m = /^(\d+)(?:\.(\d{0,6}))?$/.exec(v.trim());
  if (!m) throw new Error(`"${v}" isn't a USDC amount (e.g. 0.10)`);
  return BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
}
const same = (a: Address, b: Address) => isAddressEqual(a, b);

export async function planOnboarding(opts: PlanOptions): Promise<OnboardingPlan> {
  const { client, seller, profile, state = {} } = opts;
  assertSellerLabel(profile.label);
  // Unset overrides (e.g. an empty env var) keep the default instead of erasing it.
  const overrides = Object.fromEntries(Object.entries(opts.contracts ?? {}).filter(([, v]) => v !== undefined));
  const c: SellerContracts = { ...sepoliaContracts, ...overrides };
  const chainId = opts.chainId ?? SEPOLIA_CHAIN_ID;
  const version = opts.version ?? 0n;
  const duration = opts.durationSeconds ?? 365n * 24n * 60n * 60n;
  const fee = opts.fee ?? DEFAULT_FEE;
  const label = profile.label;
  const tokenName = opts.tokenName ?? defaultTokenName(label);
  const tokenSymbol = opts.tokenSymbol ?? defaultTokenSymbol(label);
  const name = sellerName(label);
  const id = labelId(label);
  const salts = sellerSalts(name, version);
  const agentId = state.agentId;
  const warnings: string[] = [];

  const factory = { address: c.verifiableFactory, abi: verifiableFactoryAbi } as const;
  const ethRegistry = { address: c.ethRegistry, abi: registryAbi } as const;
  const registrar = { address: c.ethRegistrar, abi: ethRegistrarAbi } as const;

  const [mainResolver, executorResolver, executorRegistry, owner, block] = await Promise.all([
    client.readContract({ ...factory, functionName: "predictProxyAddress", args: [seller, salts.mainResolver] }),
    client.readContract({ ...factory, functionName: "predictProxyAddress", args: [seller, salts.executorResolver] }),
    client.readContract({ ...factory, functionName: "predictProxyAddress", args: [seller, salts.executorRegistry] }),
    client.readContract({ ...ethRegistry, functionName: "getOwner", args: [id] }),
    client.getBlock(),
  ]);
  const now = Number(block.timestamp);
  const hasCode = async (a: Address) => {
    const code = await client.getCode({ address: a });
    return Boolean(code && code !== "0x");
  };
  const [mainDeployed, execResolverDeployed, registryDeployed] = await Promise.all([
    hasCode(mainResolver),
    hasCode(executorResolver),
    hasCode(executorRegistry),
  ]);

  const nameOwned = same(owner, seller);
  if (!nameOwned && !same(owner, zeroAddress)) {
    throw new Error(`${name} is owned by ${owner}, not the seller ${seller}. Pick another label.`);
  }

  const steps: Step[] = [];
  const add = (s: Omit<Step, "calls"> & { calls?: Call[] }) =>
    steps.push({ calls: [], ...s });

  // 1. ERC-8004 identity ------------------------------------------------------
  if (agentId !== undefined) {
    const ok = await client
      .readContract({ address: c.identityRegistry, abi: identityRegistryAbi, functionName: "isAuthorizedOrOwner", args: [seller, agentId] })
      .catch(() => false);
    if (!ok) throw new Error(`agentId ${agentId} doesn't exist or isn't controlled by ${seller}`);
    add({ id: "identity.register", title: "Register ERC-8004 identity", status: "done", detail: `agentId ${agentId}` });
  } else {
    const owned = await client.readContract({ address: c.identityRegistry, abi: identityRegistryAbi, functionName: "balanceOf", args: [seller] });
    add(
      owned > 0n
        ? {
            id: "identity.register",
            title: "Register ERC-8004 identity",
            status: "needs-input",
            detail: `${seller} already owns ${owned} ERC-8004 agent(s). Pass its agentId instead of registering another.`,
          }
        : {
            id: "identity.register",
            title: "Register ERC-8004 identity",
            status: "ready",
            calls: [
              call(
                c.identityRegistry,
                encodeFunctionData({
                  abi: identityRegistryAbi,
                  functionName: "register",
                  args: [agentURIFor(profile, { chainId, identityRegistry: c.identityRegistry })],
                }),
              ),
            ],
          },
    );
  }

  // 2. .eth commit --------------------------------------------------------------
  let commitment: Hex | undefined;
  let committedAt = 0;
  let minAge = 60;
  if (nameOwned) {
    add({ id: "ens.commit", title: `Commit to register ${name}`, status: "done", detail: "name already owned" });
  } else if (!state.secret) {
    add({ id: "ens.commit", title: `Commit to register ${name}`, status: "needs-input", detail: "no commit secret in state" });
  } else {
    const [available, cm, minA, maxA] = await Promise.all([
      client.readContract({ ...registrar, functionName: "isAvailable", args: [label] }),
      client.readContract({
        ...registrar,
        functionName: "makeCommitment",
        args: [label, seller, state.secret, executorRegistry, mainResolver, duration, zeroHash],
      }),
      client.readContract({ ...registrar, functionName: "MIN_COMMITMENT_AGE" }),
      client.readContract({ ...registrar, functionName: "MAX_COMMITMENT_AGE" }),
    ]);
    // No owner but unavailable: reserved or in grace, or an RPC node that hasn't
    // seen our own register tx yet (onboardSeller retries that case).
    if (!available) {
      throw new NameUnavailableError(name);
    }
    commitment = cm;
    minAge = Number(minA);
    committedAt = Number(await client.readContract({ ...registrar, functionName: "commitmentAt", args: [cm] }));
    const live = committedAt > 0 && now < committedAt + Number(maxA);
    if (!live) committedAt = 0;
    add({
      id: "ens.commit",
      title: `Commit to register ${name}`,
      status: live ? "done" : "ready",
      detail: live ? `committed at ${new Date(committedAt * 1000).toISOString()}` : undefined,
      calls: live ? [] : [call(c.ethRegistrar, encodeFunctionData({ abi: ethRegistrarAbi, functionName: "commit", args: [cm] }))],
    });
  }

  // 3. Main resolver ------------------------------------------------------------
  const mainTitle = "Deploy main resolver with seller records";
  if (mainDeployed) {
    const [sellerHasForbidden, writerOk] = await Promise.all([
      anyRootRole(client, mainResolver, FORBIDDEN_SELLER_RESOLVER_ROLES, seller),
      c.jobHookRecords
        ? client.readContract({ address: mainResolver, abi: permissionedResolverAbi, functionName: "hasRootRoles", args: [RECORDS_WRITER_ROLES, c.jobHookRecords] })
        : Promise.resolve(false),
    ]);
    if (sellerHasForbidden || !writerOk) {
      warnings.push(
        `Main resolver ${mainResolver} was deployed ${sellerHasForbidden ? "with text/link/upgrade roles for the seller (dev mode?)" : "without JobHookRecords as text writer"}. JobMarket.registerSeller will reject it. Re-run with a higher --version to deploy a new one.`,
      );
    }
    add({ id: "ens.mainResolver", title: mainTitle, status: "done", detail: mainResolver });
  } else if (agentId === undefined) {
    add({ id: "ens.mainResolver", title: mainTitle, status: "blocked", detail: "needs the ERC-8004 agentId (ENSIP-25 record)" });
  } else if (!c.jobHookRecords && !opts.devMode) {
    add({
      id: "ens.mainResolver",
      title: mainTitle,
      status: "blocked",
      detail: "JobHookRecords isn't deployed yet: its address is fixed into the resolver's roles. Set it, or use dev mode to test without it.",
    });
  } else {
    const grants = c.jobHookRecords
      ? [
          { account: seller, roleBitmap: SELLER_MAIN_RESOLVER_ROLES },
          { account: c.jobHookRecords, roleBitmap: RECORDS_WRITER_ROLES },
        ]
      : [{ account: seller, roleBitmap: ALL_ROLES }];
    if (!c.jobHookRecords) warnings.push("Dev mode: the main resolver gives the seller every role. JobMarket.registerSeller will reject it.");
    const records = sellerRecordCalls(name, seller, sellerTextRecords(profile, { chainId, contracts: c, agentId }));
    add({
      id: "ens.mainResolver",
      title: mainTitle,
      status: "ready",
      calls: [deployProxyCall(c, c.permissionedResolverImpl, salts.mainResolver, encodeFunctionData({ abi: permissionedResolverAbi, functionName: "initialize", args: [grants, records] }))],
    });
  }

  // 4. Executor resolver ----------------------------------------------------------
  add({
    id: "ens.executorResolver",
    title: "Deploy executor resolver",
    status: execResolverDeployed ? "done" : "ready",
    detail: execResolverDeployed ? executorResolver : undefined,
    calls: execResolverDeployed
      ? []
      : [deployProxyCall(c, c.permissionedResolverImpl, salts.executorResolver, encodeFunctionData({ abi: permissionedResolverAbi, functionName: "initialize", args: [[{ account: seller, roleBitmap: ALL_ROLES }], []] }))],
  });

  // 5. Executor registry ------------------------------------------------------------
  add({
    id: "ens.executorRegistry",
    title: "Deploy executor subname registry (no upgrade role)",
    status: registryDeployed ? "done" : "ready",
    detail: registryDeployed ? executorRegistry : undefined,
    calls: registryDeployed
      ? []
      : [deployProxyCall(c, c.userRegistryImpl, salts.executorRegistry, encodeFunctionData({ abi: userRegistryAbi, functionName: "initialize", args: [[{ account: seller, roleBitmap: SELLER_EXECUTOR_REGISTRY_ROLES }]] }))],
  });

  // 6. .eth register ----------------------------------------------------------------
  const regTitle = `Register ${name}`;
  if (nameOwned) {
    add({ id: "ens.register", title: regTitle, status: "done" });
  } else if (!committedAt || !state.secret) {
    add({ id: "ens.register", title: regTitle, status: "blocked", detail: "after ens.commit" });
  } else if (now < committedAt + minAge) {
    add({ id: "ens.register", title: regTitle, status: "waiting", readyAt: committedAt + minAge, detail: "commitment must be 60 s old" });
  } else {
    const token = c.ensPaymentToken;
    const [[base, premium], balance, allowance] = await Promise.all([
      client.readContract({ ...registrar, functionName: "getRegisterPrice", args: [label, duration, token] }),
      client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [seller] }),
      client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [seller, c.ethRegistrar] }),
    ]);
    const price = base + premium;
    const calls: Call[] = [];
    if (balance < price) calls.push(call(token, encodeFunctionData({ abi: erc20Abi, functionName: "mint", args: [seller, price - balance] })));
    if (allowance < price) calls.push(call(token, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [c.ethRegistrar, price] })));
    calls.push(
      call(
        c.ethRegistrar,
        encodeFunctionData({
          abi: ethRegistrarAbi,
          functionName: "register",
          args: [label, seller, state.secret, executorRegistry, mainResolver, duration, token, zeroHash],
        }),
      ),
    );
    add({ id: "ens.register", title: regTitle, status: "ready", detail: `price ${price} (ENS test token)`, calls });
  }

  // 7–8. Point the name at the resolver and registry (only needed if they changed) ----
  const [currentResolver, currentSubregistry] = nameOwned
    ? await Promise.all([
        client.readContract({ ...ethRegistry, functionName: "getResolver", args: [label] }),
        client.readContract({ ...ethRegistry, functionName: "getSubregistry", args: [label] }),
      ])
    : [zeroAddress, zeroAddress];
  const wire = (stepId: StepId, title: string, current: Address, want: Address, fn: "setResolver" | "setSubregistry") =>
    add(
      !nameOwned
        ? { id: stepId, title, status: "blocked", detail: "set by ens.register" }
        : same(current, want)
          ? { id: stepId, title, status: "done" }
          : { id: stepId, title, status: "ready", detail: `${current} -> ${want}`, calls: [call(c.ethRegistry, encodeFunctionData({ abi: registryAbi, functionName: fn, args: [id, want] }))] },
    );
  wire("ens.setResolver", `Point ${name} at the main resolver`, currentResolver, mainResolver, "setResolver");
  wire("ens.setSubregistry", `Point ${name} at the executor registry`, currentSubregistry, executorRegistry, "setSubregistry");

  // 9. Registry parent ------------------------------------------------------------------
  if (!registryDeployed) {
    add({ id: "ens.setParent", title: "Set executor registry's parent", status: "blocked", detail: "after ens.executorRegistry" });
  } else {
    const [parent, parentLabel] = await client.readContract({ address: executorRegistry, abi: registryAbi, functionName: "getParent" });
    const ok = same(parent, c.ethRegistry) && parentLabel === label;
    add({
      id: "ens.setParent",
      title: "Set executor registry's parent",
      status: ok ? "done" : "ready",
      calls: ok ? [] : [call(executorRegistry, encodeFunctionData({ abi: registryAbi, functionName: "setParent", args: [c.ethRegistry, label] }))],
    });
  }

  // 10. Primary name ---------------------------------------------------------------------
  const ensReady = nameOwned && mainDeployed;
  if (!ensReady) {
    add({ id: "ens.primaryName", title: `Set ${name} as primary name`, status: "blocked", detail: "after ens.register and ens.mainResolver" });
  } else {
    const primary = await client.getEnsName({ address: seller, universalResolverAddress: c.universalResolver }).catch(() => null);
    add({
      id: "ens.primaryName",
      title: `Set ${name} as primary name`,
      status: primary === name ? "done" : "ready",
      calls: primary === name ? [] : [call(c.reverseRegistrar, encodeFunctionData({ abi: reverseRegistrarAbi, functionName: "setName", args: [name] }))],
    });
  }

  // 11. Final 8004 registration file (links back to agentId and the ENS name) ---------
  if (agentId === undefined) {
    add({ id: "identity.finalizeURI", title: "Update ERC-8004 registration file", status: "blocked", detail: "after identity.register" });
  } else {
    const want = agentURIFor(profile, { chainId, identityRegistry: c.identityRegistry, agentId });
    const have = await client.readContract({ address: c.identityRegistry, abi: identityRegistryAbi, functionName: "tokenURI", args: [agentId] });
    add({
      id: "identity.finalizeURI",
      title: "Update ERC-8004 registration file",
      status: have === want ? "done" : "ready",
      calls: have === want ? [] : [call(c.identityRegistry, encodeFunctionData({ abi: identityRegistryAbi, functionName: "setAgentURI", args: [agentId, want] }))],
    });
  }

  // 12. DisputeModule as 8004 operator (optional, only when disputes ship) -----------------
  if (!c.disputeModule) {
    add({ id: "identity.approveDisputeModule", title: "Approve DisputeModule as 8004 operator", status: "blocked", detail: "DisputeModule not deployed (optional for the MVP)" });
  } else if (agentId === undefined) {
    add({ id: "identity.approveDisputeModule", title: "Approve DisputeModule as 8004 operator", status: "blocked", detail: "after identity.register" });
  } else {
    const approved = await client.readContract({ address: c.identityRegistry, abi: identityRegistryAbi, functionName: "getApproved", args: [agentId] });
    const ok = same(approved, c.disputeModule);
    add({
      id: "identity.approveDisputeModule",
      title: "Approve DisputeModule as 8004 operator",
      status: ok ? "done" : "ready",
      calls: ok ? [] : [call(c.identityRegistry, encodeFunctionData({ abi: identityRegistryAbi, functionName: "approve", args: [c.disputeModule, agentId] }))],
    });
  }

  // 13–16. JobMarket and the agent token ---------------------------------------------------
  const ensDone = steps
    .filter((s) => s.id.startsWith("ens."))
    .every((s) => s.status === "done");
  const T = {
    register: "JobMarket.registerSeller (locks the USDC bond)",
    launch: `AgentTokens.launch (${tokenName}, ${tokenSymbol})`,
    stake: "JobMarket.addStake (stake the agent token)",
    list: `JobMarket.listService (${formatUsdc(fee)} USDC per job)`,
    mandates: `JobMandates.listMandates (${formatUsdc(opts.mandateFee ?? 0n)} USDC per day)`,
  };
  const mandateFee = opts.mandateFee;
  const blockAll = (detail: string, from: "register" | "launch" = "register") => {
    if (from === "register") add({ id: "market.registerSeller", title: T.register, status: "blocked", detail });
    add({ id: "agent.launchToken", title: T.launch, status: "blocked", detail: from === "register" ? "after registerSeller" : detail });
    add({ id: "market.addStake", title: T.stake, status: "blocked", detail: from === "register" ? "after registerSeller" : detail });
    add({ id: "market.listService", title: T.list, status: "blocked", detail: from === "register" ? "after registerSeller" : detail });
    if (mandateFee !== undefined) add({ id: "mandates.list", title: T.mandates, status: "blocked", detail: from === "register" ? "after registerSeller" : detail });
  };
  if (!isDeployed(c.jobMarket)) {
    blockAll("JobMarket v2 isn't deployed yet (set JOBHOOK_MARKET)");
  } else {
    const market = { address: c.jobMarket, abi: jobMarketAbi } as const;
    const [registered, registeredId] = await client.readContract({ ...market, functionName: "sellerOf", args: [seller] });
    if (registered) {
      add({ id: "market.registerSeller", title: T.register, status: "done", detail: `agentId ${registeredId}` });
      const [s, cfg] = await Promise.all([
        client.readContract({ ...market, functionName: "getSeller", args: [registeredId] }),
        client.readContract({ ...market, functionName: "config" }),
      ]);
      const minStake = cfg[3];

      // Agent token: launched once per agentId, by the seller.
      let token: Address = zeroAddress;
      if (!isDeployed(c.agentTokens)) {
        add({ id: "agent.launchToken", title: T.launch, status: "blocked", detail: "AgentTokens isn't deployed yet (set JOBHOOK_AGENT_TOKENS)" });
      } else {
        token = await client.readContract({ address: c.agentTokens, abi: agentTokensAbi, functionName: "tokenOf", args: [registeredId] });
        add(
          token !== zeroAddress
            ? { id: "agent.launchToken", title: T.launch, status: "done", detail: token }
            : {
                id: "agent.launchToken",
                title: T.launch,
                status: "ready",
                calls: [call(c.agentTokens, encodeFunctionData({ abi: agentTokensAbi, functionName: "launch", args: [registeredId, tokenName, tokenSymbol] }))],
              },
        );
      }

      // Stake: at least config().minStake of the agent token.
      if (s.stake >= minStake) {
        add({ id: "market.addStake", title: T.stake, status: "done", detail: `${s.stake} staked (min ${minStake})` });
      } else if (token === zeroAddress) {
        add({ id: "market.addStake", title: T.stake, status: "blocked", detail: "after agent.launchToken" });
      } else {
        const need = minStake - s.stake;
        const [allowance, balance] = await Promise.all([
          client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [seller, c.jobMarket] }),
          client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [seller] }),
        ]);
        const calls: Call[] = [];
        if (allowance < need) calls.push(call(token, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [c.jobMarket, need] })));
        calls.push(call(c.jobMarket, encodeFunctionData({ ...market, functionName: "addStake", args: [need] })));
        add(
          balance < need
            ? { id: "market.addStake", title: T.stake, status: "blocked", detail: `needs ${need} agent tokens, the seller holds ${balance}` }
            : { id: "market.addStake", title: T.stake, status: "ready", detail: `${need} (min ${minStake})`, calls },
        );
      }

      const listed = s.listed && s.fee === fee;
      add({
        id: "market.listService",
        title: T.list,
        status: listed ? "done" : "ready",
        detail: listed ? undefined : s.listed ? `re-price from ${formatUsdc(s.fee)} USDC` : undefined,
        calls: listed ? [] : [call(c.jobMarket, encodeFunctionData({ ...market, functionName: "listService", args: [fee] }))],
      });

      // Mandates: a price per day on JobMandates (only when --mandate-fee is given).
      if (mandateFee !== undefined) {
        if (!isDeployed(c.jobMandates)) {
          add({ id: "mandates.list", title: T.mandates, status: "blocked", detail: "JobMandates isn't deployed yet (set JOBHOOK_MANDATES)" });
        } else {
          const current = await client.readContract({ address: c.jobMandates, abi: jobMandatesAbi, functionName: "feePerDay", args: [registeredId] });
          const done = current === mandateFee;
          add({
            id: "mandates.list",
            title: T.mandates,
            status: done ? "done" : "ready",
            detail: done ? undefined : current > 0n ? `re-price from ${formatUsdc(current)} USDC per day` : undefined,
            calls: done ? [] : [call(c.jobMandates, encodeFunctionData({ abi: jobMandatesAbi, functionName: "listMandates", args: [mandateFee] }))],
          });
        }
      }
    } else if (!ensDone || agentId === undefined) {
      blockAll("after the identity and ENS steps");
    } else {
      const [minBond] = await client.readContract({ ...market, functionName: "config" });
      const bond = opts.bond ?? minBond;
      const allowance = await client.readContract({ address: c.usdc, abi: erc20Abi, functionName: "allowance", args: [seller, c.jobMarket] });
      const balance = await client.readContract({ address: c.usdc, abi: erc20Abi, functionName: "balanceOf", args: [seller] });
      const calls: Call[] = [];
      if (allowance < bond) calls.push(call(c.usdc, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [c.jobMarket, bond] })));
      calls.push(call(c.jobMarket, encodeFunctionData({ ...market, functionName: "registerSeller", args: [agentId, label, mainResolver, executorRegistry] })));
      if (balance < bond) {
        add({ id: "market.registerSeller", title: T.register, status: "waiting", detail: `needs ${bond} USDC base units for the bond (faucet.circle.com)` });
      } else {
        add({ id: "market.registerSeller", title: T.register, status: "ready", calls });
      }
      blockAll("after registerSeller", "launch");
    }
  }

  return {
    seller,
    name,
    label,
    agentId,
    addresses: { mainResolver, executorResolver, executorRegistry },
    commitment,
    steps,
    warnings,
  };
}

/**
 * The seller's three per-seller contracts (deployed or not): VerifiableFactory
 * proxies at deterministic addresses from the seller address, name and version.
 */
export async function predictSellerContracts(
  client: PublicClient,
  { seller, name, version = 0n, verifiableFactory = sepoliaContracts.verifiableFactory }: {
    seller: Address;
    name: string;
    version?: bigint;
    verifiableFactory?: Address;
  },
) {
  const salts = sellerSalts(name, version);
  const predict = (salt: bigint) =>
    client.readContract({ address: verifiableFactory, abi: verifiableFactoryAbi, functionName: "predictProxyAddress", args: [seller, salt] });
  const [mainResolver, executorResolver, executorRegistry] = await Promise.all([
    predict(salts.mainResolver),
    predict(salts.executorResolver),
    predict(salts.executorRegistry),
  ]);
  return { mainResolver, executorResolver, executorRegistry };
}

function deployProxyCall(c: SellerContracts, impl: Address, salt: bigint, init: Hex): Call {
  return call(
    c.verifiableFactory,
    encodeFunctionData({ abi: verifiableFactoryAbi, functionName: "deployProxy", args: [impl, salt, init] }),
  );
}

/** True if `account` holds any of the roles in `bitmap` at the resolver root. */
async function anyRootRole(client: PublicClient, resolver: Address, bitmap: bigint, account: Address) {
  const roles = Object.values(ResolverRoles)
    .flatMap((r) => [r, r << 128n])
    .filter((r) => (bitmap & r) !== 0n);
  const held = await Promise.all(
    roles.map((r) => client.readContract({ address: resolver, abi: permissionedResolverAbi, functionName: "hasRootRoles", args: [r, account] })),
  );
  return held.some(Boolean);
}

/** The `.eth` label has no owner but the registrar says it isn't available. */
export class NameUnavailableError extends Error {
  constructor(name: string) {
    super(`${name} isn't available to register`);
    this.name = "NameUnavailableError";
  }
}
