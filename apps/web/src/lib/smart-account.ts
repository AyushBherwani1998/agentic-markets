import {
  Implementation,
  toMetaMaskSmartAccount,
  type MetaMaskSmartAccount,
} from "@metamask/smart-accounts-kit";
import {
  createClient,
  http,
  zeroAddress,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";
import {
  createBundlerClient,
  createPaymasterClient,
} from "viem/account-abstraction";

export type BuyerSmartAccount = MetaMaskSmartAccount<Implementation.Hybrid>;

// Follows https://docs.metamask.com/smart-accounts-kit/development/guides/smart-accounts/signers/privy/
// The Privy embedded wallet (exposed through wagmi) is the sole EOA owner of a
// Hybrid DeleGator. The address is counterfactual until the first user operation.
export async function createBuyerSmartAccount({
  publicClient,
  walletClient,
}: {
  publicClient: PublicClient;
  walletClient: WalletClient<Transport, Chain | undefined, Account>;
}): Promise<BuyerSmartAccount> {
  return toMetaMaskSmartAccount({
    client: publicClient,
    implementation: Implementation.Hybrid,
    deployParams: [walletClient.account.address, [], [], []],
    deploySalt: "0x",
    signer: { walletClient },
  });
}

type PimlicoGasPrice = {
  slow: { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex };
  standard: { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex };
  fast: { maxFeePerGas: Hex; maxPriorityFeePerGas: Hex };
};

function bundlerTransport(accessToken: string | null) {
  // Same-origin proxy (app/api/bundler) that holds the Pimlico key server-side.
  const url = new URL("/api/bundler", window.location.origin).toString();
  return http(url, {
    fetchOptions: accessToken
      ? { headers: { Authorization: `Bearer ${accessToken}` } }
      : undefined,
  });
}

export async function deploySmartAccount({
  smartAccount,
  publicClient,
  accessToken,
}: {
  smartAccount: BuyerSmartAccount;
  publicClient: PublicClient;
  accessToken: string | null;
}): Promise<{ userOpHash: Hex; transactionHash: Hex; sender: Address }> {
  const transport = bundlerTransport(accessToken);
  const rpc = createClient({ transport });

  const bundlerClient = createBundlerClient({
    client: publicClient,
    transport,
    paymaster: createPaymasterClient({ transport }),
    userOperation: {
      estimateFeesPerGas: async () => {
        const price = await rpc.request<{
          Method: "pimlico_getUserOperationGasPrice";
          Parameters: [];
          ReturnType: PimlicoGasPrice;
        }>({ method: "pimlico_getUserOperationGasPrice", params: [] });
        return {
          maxFeePerGas: BigInt(price.fast.maxFeePerGas),
          maxPriorityFeePerGas: BigInt(price.fast.maxPriorityFeePerGas),
        };
      },
    },
  });

  // The first user operation carries the factory initCode, which deploys the
  // account. The call itself is a zero-value no-op.
  // TODO: batch the ENS username claim into this same user operation once the
  // buyer name registrar is deployed (design doc §5.2).
  const userOpHash = await bundlerClient.sendUserOperation({
    account: smartAccount,
    calls: [{ to: zeroAddress, value: 0n }],
  });

  const receipt = await bundlerClient.waitForUserOperationReceipt({
    hash: userOpHash,
  });
  if (!receipt.success) {
    throw new Error(
      `User operation reverted (tx ${receipt.receipt.transactionHash})`,
    );
  }

  return {
    userOpHash,
    transactionHash: receipt.receipt.transactionHash,
    sender: receipt.sender,
  };
}
