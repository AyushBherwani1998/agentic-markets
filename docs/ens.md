# JobHook × ENSv2 (Sepolia)

Every JobHook user gets an ENS name. Right after signing in with email or a social account, they pick a username and tap **Continue**. One sponsored ERC-4337 user operation then does all of this:

- deploys their MetaMask smart account (Hybrid DeleGator) through the factory initCode,
- deploys the account's own ENSv2 `PermissionedResolver` with `addr` pointing at the account,
- mints `<label>.jobhook.eth` to the account as an ERC-1155 token in the jobhook.eth **ENSv2 `UserRegistry`**,
- sets `<label>.jobhook.eth` as the account's primary name (reverse record).

The user only sees "Welcome, `<label>`.jobhook.eth". They never see a smart account, a gas prompt or a seed phrase. Seller agents and the Bazaar show the buyer's name everywhere instead of an address, and any ENS-aware app can resolve it.

**Scope: `jobhook.eth` hosts buyer usernames only.** Seller agents bring their own ENSv2 names (for example `trader-agent.eth`) and never get a name under `jobhook.eth`. Seller names, their agent records (ENSIP-25/26/31) and the per-buyer executor subnames issued under each seller's name are separate work and are not part of this page.

Everything runs on **ENSv2 on Sepolia**, using the [ensdomains/contracts-v2 `v1.0.1`](https://github.com/ensdomains/contracts-v2/tree/v1.0.1) deployment. No ENSv1 NameWrapper is involved, and there is no L2 or offchain gateway.

## Deployed addresses (Sepolia, 2026-12-05)

Values come from `packages/contracts/deployments/sepolia/jobhook.eth.json`, written by the deploy scripts. Transaction hashes are in `packages/contracts/broadcast/*/11155111/run-latest.json`.

| What | Value |
|---|---|
| Parent name | `jobhook.eth` |
| Parent token in ENSv2 `ETHRegistry` | tokenId `30588615432184983279339076034125776682866851127967652051712473646476350717952`, registration tx [`0x2c390c9abe9daa24bfa1e0375f018b2ba84eef13a90ef66b135e7c78737fea1e`](https://sepolia.etherscan.io/tx/0x2c390c9abe9daa24bfa1e0375f018b2ba84eef13a90ef66b135e7c78737fea1e) |
| **Where all subnames are minted:** jobhook.eth `UserRegistry` | [`0x82B82f04deE491544bf2B833a2b39D572C988fBE`](https://sepolia.explorer.ens.domains/registry/0x82B82f04deE491544bf2B833a2b39D572C988fBE) ([Etherscan](https://sepolia.etherscan.io/address/0x82B82f04deE491544bf2B833a2b39D572C988fBE)) |
| `ETHRegistry.setSubregistry(jobhook → UserRegistry)` | tx [`0x32ccd91af4edab682ba1383bc6a61c323de1d34cf414a3b7277d3ace2d0d2f85`](https://sepolia.etherscan.io/tx/0x32ccd91af4edab682ba1383bc6a61c323de1d34cf414a3b7277d3ace2d0d2f85) |
| `JobHookSubnameRegistrar` | [`0x9fd40E89f4AA7D3384939355628B543a4f9407f1`](https://sepolia.etherscan.io/address/0x9fd40E89f4AA7D3384939355628B543a4f9407f1) |
| Parent owner (deployer) | [`0xAfD0AeDb40DcDd5E725b487DaB40a8A5dBB60Dd9`](https://sepolia.etherscan.io/address/0xAfD0AeDb40DcDd5E725b487DaB40a8A5dBB60Dd9) · commit tx [`0xebc9…d0e5`](https://sepolia.etherscan.io/tx/0xebc9578a3aee27d293fa628520ad3e020777c97a764e791bdd84acfcf81bd0e5) |
| `registrar.setReserved(...)` | tx [`0x5f28…40cb`](https://sepolia.etherscan.io/tx/0x5f283437778fee45a8942659fa5581dc0f5da834f0c6d7ad4b1466ecf35440cb) (sent before the role grant) |
| `UserRegistry.grantRootRoles(ROLE_REGISTRAR, registrar)` | tx [`0x2dfea6bca0dd95d2ec29828bed09f7ec6bba22d7681af7ed30efd5a2d627fbdf`](https://sepolia.etherscan.io/tx/0x2dfea6bca0dd95d2ec29828bed09f7ec6bba22d7681af7ed30efd5a2d627fbdf) |
| Example name | [`<label>.jobhook.eth`](https://sepolia.app.ens.domains/<label>.jobhook.eth), claim user op tx [`<CLAIM_TX>`](https://sepolia.etherscan.io/tx/<CLAIM_TX>) |
| Live demo | `<VERCEL_URL>` |

## Where subnames live

```
RootRegistry 0xB458…C43f
└── "eth"      → ETHRegistry 0xD4eB…8B4                  (ENSv2 .eth registry)
    └── "jobhook" → token owned by the JobHook deployer
        ├── subregistry → jobhook.eth UserRegistry 0x82B82f04deE491544bf2B833a2b39D572C988fBE   ← all JobHook usernames
        │   ├── "alice" → ERC-1155 token owned by alice's smart account
        │   │            resolver → alice's PermissionedResolver (addr = account)
        │   └── "bob"   → …
        └── canonical parent: UserRegistry.getParent() = (ETHRegistry, "jobhook")
```

- The jobhook.eth `UserRegistry` is an ENSv2 `PermissionedRegistry` (UUPS proxy of the current `UserRegistryImpl`) deployed through `VerifiableFactory`, so explorers can verify it.
- Each username is a token in that registry, owned by the user's smart account. Ownership isn't a row in our database: `UserRegistry.ownerOf(tokenId)` and `balanceOf(account, tokenId)` say who owns it.
- `UserRegistry.setParent(ETHRegistry, "jobhook")` makes `findCanonicalName` and the ENS explorer show the full name.

## ENSv2 contracts used

All on Sepolia, from contracts-v2 `v1.0.1` (`contracts/deployments/sepolia/addresses.md`). Every address can be overridden through env vars (see [Switching the parent name](#switching-the-parent-name)).

| Contract | Address | Used for |
|---|---|---|
| Universal Resolver (proxy) | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` | All reads: forward (`resolve`) and reverse (`reverse`). viem's default for Sepolia. Proxies to `UniversalResolverV2` `0x24e1…2d72`, which walks the v2 registry tree |
| RootRegistry | `0xB458D6a3a77919449d03e7A6903C26827c1eC43f` | Root of the v2 tree (read by the UR) |
| ETHRegistry | `0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4` | Holds the jobhook.eth token; `setSubregistry` points it at our UserRegistry |
| ETHRegistrar | `0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3` | Commit/reveal registration of jobhook.eth (paid in MockUSDC) |
| MockUSDC | `0x240b0316Df57887DBBE58b586508b19e633a14aa` | Payment token for the ETHRegistrar on Sepolia (public mint) |
| VerifiableFactory | `0xDa70306C98E97eCe36F997a21368e53298572991` | Deploys the UserRegistry proxy and every user's resolver proxy at predictable CREATE2 addresses (`predictProxyAddress`) |
| UserRegistryImpl | `0x0822d199699f0a9D378617817a1439663234a126` | Implementation behind the jobhook.eth registry |
| PermissionedResolverImpl | `0x115eb53F0c60696633855F90b138178Fb40b2b2C` | Implementation behind each user's resolver |
| ReverseRegistrar (v1, `addr.reverse`) | `0xA0a1AbcDAe1a2a4A2EF8e9113Ff0e02DD81DC0C6` | `setName` for primary names. The v2 UR reads `addr.reverse` through the `ENSV1Resolver` mirror |

Why these addresses:

- **Use the v1.0.1 set, not the `main` README.** The addresses in contracts-v2's `main` README (`0x11b5…`, `0x67b7…`, `0xa444…`) are from an older (June 2026) Sepolia deployment.
- **UserRegistryImpl `0x0822…`, not `0x9bd8…`.** The tag's `deployments/sepolia/UserRegistryImpl.json` still records `0x9bd8a887…`, but `addresses.md` lists `0x0822d199…` (redeployed 2026-11-11, `deployments/sepolia-adhoc/`). The ENS explorer rejects registries on the old implementation.
- **`addr.reverse`, not `default.reverse`.** On Sepolia `owner(default.reverse)` is `0x0` in the v1 registry, so the `DefaultReverseRegistrarAdapter` path doesn't work. The v1 `ReverseRegistrar` owns `addr.reverse`, and a smart account can call `setName` on it directly with no extra auth.
- **A resolver per user, not a shared one.** Each user's records sit in their own `PermissionedResolver`, and the user holds every role on it. That matches how the ENS app and contracts-v2 set up names (`computeOwnedResolverSalt`), lets users edit their records with any ENS tool, and lets them later delegate specific record keys to agents with Enhanced Access Control. Because `VerifiableFactory` addresses are predictable, the resolver's address is known before it exists and can be passed to `claim` in the same batch.

## The batched claim

`JobHookSubnameRegistrar` ([source](../packages/contracts/src/JobHookSubnameRegistrar.sol)) holds `ROLE_REGISTRAR` on the jobhook.eth `UserRegistry`. It exposes:

- `claim(label, resolver)`: mints `<label>.jobhook.eth` to `msg.sender` with no expiry (`type(uint64).max`). One name per account. Free.
- `available(label)`: the label is well formed, not reserved and not registered (used for the live check in the UI).
- `nameOf(account)`, `labelOf(account)`, `isValidLabel(label)`: views.
- `setReserved(labels, bool)`, `transferOwnership`: owner only.

Labels are 3 to 32 characters of `[a-z0-9-]`, with no leading, trailing or double hyphen. That's a strict subset of ENSIP-15 normalized names, so no client-side normalization is needed.

```mermaid
sequenceDiagram
    actor U as User
    participant W as Web app (Privy embedded wallet signs)
    participant B as /api/bundler → Pimlico (bundler + paymaster)
    participant EP as EntryPoint v0.7
    participant SF as DeleGator SimpleFactory
    participant A as User's Hybrid smart account
    participant VF as VerifiableFactory
    participant R as User's PermissionedResolver
    participant J as JobHookSubnameRegistrar
    participant UR as jobhook.eth UserRegistry
    participant RR as ReverseRegistrar (addr.reverse)

    U->>W: pick "alice", Continue
    W->>W: registrar.available("alice"), VF.predictProxyAddress(account, salt)
    W->>B: one user op: initCode + execute(batch[3])
    B->>EP: handleOps (gas sponsored)
    EP->>SF: initCode: deploy account
    EP->>A: execute(batch)
    A->>VF: 1. deployProxy(PermissionedResolverImpl, salt, initialize([account: ALL_ROLES], [setAddress(alice.jobhook.eth, 60, account)]))
    VF->>R: create + initialize
    A->>J: 2. claim("alice", resolver)
    J->>UR: register("alice", owner=account, resolver, roles, expiry=max)
    UR-->>A: ERC-1155 mint (onERC1155Received)
    A->>RR: 3. setName("alice.jobhook.eth")
    W->>W: getEnsName(account) and getEnsAddress(name) via Universal Resolver → "Welcome, alice.jobhook.eth"
```

The calls are built in [`apps/web/src/lib/ens/claim-calls.ts`](../apps/web/src/lib/ens/claim-calls.ts). The batch is atomic: if any call fails (say the label was taken a second earlier), nothing from it sticks. If the resolver already exists, step 1 becomes a plain `setAddress` on it.

### Roles (Enhanced Access Control)

| Who | Where | Roles |
|---|---|---|
| Registrar contract | UserRegistry root | `ROLE_REGISTRAR` only |
| Parent owner (deployer) | UserRegistry root | `ROLE_REGISTRAR_ADMIN`, `ROLE_SET_PARENT(+admin)`, `ROLE_SET_URI(+admin)`, `ROLE_UPGRADE(+admin)`. No root `UNREGISTER`, `SET_RESOLVER` or `SET_SUBREGISTRY`, so the operator can't take over or repoint users' names through the registry. `ROLE_UPGRADE` is the exception: see [trust assumptions](#trust-assumptions) |
| User's smart account | its own name token | `ROLE_SET_RESOLVER(+admin)`, `ROLE_SET_SUBREGISTRY(+admin)` |
| User's smart account | its own resolver | all roles (`EACBaseRolesLib.ALL_ROLES`) |

The user doesn't get `ROLE_CAN_TRANSFER_ADMIN`, so usernames are soulbound to the account. The name is the account's identity and reputation handle on JobHook, so it shouldn't be resold. Names have no expiry and no unregister role, so they're permanent, but they still depend on jobhook.eth staying registered (see [caveats](#caveats)).

## Verify it yourself

With viem (no custom config needed, since Sepolia's default Universal Resolver is the v2 one):

```ts
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";

const client = createPublicClient({ chain: sepolia, transport: http() });
const address = await client.getEnsAddress({ name: "<label>.jobhook.eth" }); // forward
const name = await client.getEnsName({ address: address! });                // reverse, forward-checked
```

With cast:

```bash
RPC=https://ethereum-sepolia-rpc.publicnode.com
UR=0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe
NAME=<label>.jobhook.eth
DNS=$(node -e 'const n=process.argv[1];console.log("0x"+n.split(".").map(l=>Buffer.from([l.length]).toString("hex")+Buffer.from(l).toString("hex")).join("")+"00")' $NAME)
NODE=$(cast namehash $NAME)

# Forward: returns (abi-encoded address, resolver)
cast call $UR "resolve(bytes,bytes)(bytes,address)" $DNS $(cast calldata "addr(bytes32)" $NODE) --rpc-url $RPC

# Reverse: returns (primary name, resolver, reverse resolver)
cast call $UR "reverse(bytes,uint256)(string,address,address)" <account address> 60 --rpc-url $RPC

# Who owns the name token in the jobhook.eth UserRegistry
USER_REGISTRY=0x82B82f04deE491544bf2B833a2b39D572C988fBE
cast call $USER_REGISTRY "getOwner(uint256)(address)" $(cast keccak <label>) --rpc-url $RPC
cast call $USER_REGISTRY "getResolver(string)(address)" <label> --rpc-url $RPC

# jobhook.eth points at that registry
cast call 0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4 "getSubregistry(string)(address)" jobhook --rpc-url $RPC
```

In a browser: [sepolia.app.ens.domains/`<label>`.jobhook.eth](https://sepolia.app.ens.domains/) and the registry page at [sepolia.explorer.ens.domains/registry/`0x82B82f04deE491544bf2B833a2b39D572C988fBE`](https://sepolia.explorer.ens.domains/registry/0x82B82f04deE491544bf2B833a2b39D572C988fBE).

## Proof: Sepolia fork tests

`packages/contracts/test/fork/JobHookEnsFork.t.sol` runs the whole flow in memory against live Sepolia state (nothing is broadcast):

1. commit, wait, register `jobhook.eth` on the v2 ETHRegistrar with MockUSDC,
2. deploy the UserRegistry through VerifiableFactory, `setSubregistry`, `setParent`,
3. deploy the registrar and grant `ROLE_REGISTRAR`,
4. send the claim **user operation through EntryPoint v0.7 from a real MetaMask Hybrid DeleGator** (v1.3.0, the version `@metamask/smart-accounts-kit` 2.0.0 uses on Sepolia). The account address, factory initCode and `execute` calldata come from the kit itself, and the batch from the web app's `claim-calls.ts` (both run via `ffi`). The op is signed with the same EIP-712 `PackedUserOperation` typed data the kit uses,
5. assert that the account was deployed, that it owns the ERC-1155 token (`ownerOf`, `balanceOf`), the token roles and expiry, the resolver's implementation, `UR.resolve` → account (`addr(bytes32)` and `addr(bytes32,60)`), and `UR.reverse(account, 60)` → the name.

It also checks that a taken label reverts the whole batch (no resolver deployed, no primary name) and that a second claim from the same account is refused.

```bash
cd packages/contracts
pnpm install                                   # kit + viem for the ffi helper (Node ≥ 22.18)
forge test --match-path 'test/fork/*' --fork-url $SEPOLIA_RPC_URL -vv
```

The real paymaster isn't exercised in the fork test (the account prefunds its own gas instead). The web app sends the same op through Pimlico.

## ENSIPs used

| ENSIP | Where |
|---|---|
| [ENSIP-1](https://docs.ens.domains/ensip/1) namehash | Records are keyed by namehash; `EnsNameLib.namehash` |
| [ENSIP-3](https://docs.ens.domains/ensip/3) reverse resolution | `addr.reverse` primary name via ReverseRegistrar `setName` |
| [ENSIP-9](https://docs.ens.domains/ensip/9) multichain addresses | `setAddress(name, 60, account)`; `addr(node, 60)` |
| [ENSIP-10](https://docs.ens.domains/ensip/10) wildcard / extended resolution | DNS-encoded names for PermissionedResolver setters and `UR.resolve(bytes,bytes)` |
| [ENSIP-15](https://docs.ens.domains/ensip/15) normalization | Label rules are a strict ASCII subset of normalized names; the UR normalizes reverse results |
| [ENSIP-19](https://docs.ens.domains/ensip/19) multichain primary names | `UR.reverse(address, coinType 60)` (what viem's `getEnsName` calls) |
| [ENSIP-23](https://docs.ens.domains/ensip/23) Universal Resolver | All reads go through the Sepolia Universal Resolver |

Planned for the agent side of JobHook: ENSIP-26 agent text records and EAC-delegated record editing (an agent can be granted `setText` for specific keys on the user's resolver via `grantSetterRoles`).

## Deploying

The parent is registered by the JobHook deployer with two scripts (commit, then register and set up). Full steps are in [`packages/contracts/README.md`](../packages/contracts/README.md). Then set these in Vercel:

```
NEXT_PUBLIC_ENS_PARENT_NAME=jobhook.eth
NEXT_PUBLIC_ENS_SUBNAME_REGISTRAR=0x9fd40E89f4AA7D3384939355628B543a4f9407f1
NEXT_PUBLIC_ENS_USER_REGISTRY=0x82B82f04deE491544bf2B833a2b39D572C988fBE
```

## Switching the parent name

Nothing in the web app or contracts hard-codes `jobhook.eth`:

1. In `packages/contracts/.env`, set `ENS_PARENT_LABEL=<newlabel>` (parent becomes `<newlabel>.eth`).
2. Run `CommitParent`, wait 60 s, run `RegisterParent`. This registers the new parent, deploys its own UserRegistry (salt includes the parent's namehash, so the address is new), wires it and deploys a new registrar. Output goes to `deployments/sepolia/<newlabel>.eth.json`.
3. Update `NEXT_PUBLIC_ENS_PARENT_NAME`, `NEXT_PUBLIC_ENS_SUBNAME_REGISTRAR` and `NEXT_PUBLIC_ENS_USER_REGISTRY`, then redeploy the web app. The app refuses to claim if the registrar's on-chain `parentName()` doesn't match the env var.

Existing users keep their names under the old parent. Their primary name still points there until they claim again under the new parent (the new registrar has its own one-per-account record).

To redeploy a UserRegistry for the same parent (for example after a Sepolia reset), bump `ENS_USER_REGISTRY_VERSION`.

## Trust assumptions

- **Registry upgrades.** The jobhook.eth owner holds `ROLE_UPGRADE` on the UserRegistry, so it could replace the implementation and, with it, rewrite any username. This is deliberate for the hackathon, so registry bugs can be fixed. Dropping `ROLE_UPGRADE` and `ROLE_UPGRADE_ADMIN` from `REGISTRY_ADMIN_ROLES` before deploying makes the registry immutable. Root roles can't be re-granted afterwards without the matching admin role.
- **Parent ownership.** The jobhook.eth owner also holds `ROLE_SET_SUBREGISTRY` on jobhook.eth in the ETHRegistry, so it could point jobhook.eth at a different registry. Users' tokens would still exist but would stop resolving.

## Caveats

- **Sepolia resets.** The ENS explorer warns that names registered on Sepolia "may be reset periodically". The last ENSv2 Sepolia redeploy was 2026-10-01. After a reset, re-run the two scripts (with new addresses in env vars if ENS publishes a new deployment) and update the Vercel env.
- **Parent expiry.** Subnames don't expire, but they only resolve while jobhook.eth is registered in the ETHRegistry (default: one year). Renew the parent before it lapses.
- **Primary-name path.** Primary names use the v1 `addr.reverse` ReverseRegistrar, which the v2 Universal Resolver reads through its `ENSV1Resolver` mirror. If ENS moves Sepolia to `default.reverse` or a v2-native reverse registrar, the reverse address can be changed with `NEXT_PUBLIC_ENS_REVERSE_REGISTRAR`. The call shape (`setName(string)`) may differ.
