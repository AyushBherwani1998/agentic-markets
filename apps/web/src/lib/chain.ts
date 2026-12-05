import { sepolia } from "viem/chains";

export const chain = sepolia;

const explorer = sepolia.blockExplorers.default.url;

export const etherscanAddress = (address: string) =>
  `${explorer}/address/${address}`;

export const etherscanTx = (hash: string) => `${explorer}/tx/${hash}`;

export const ensAppName = (name: string) =>
  `https://sepolia.app.ens.domains/${name}`;

export const ensExplorerRegistry = (address: string) =>
  `https://sepolia.explorer.ens.domains/registry/${address}`;

export const shortAddress = (address: string) =>
  `${address.slice(0, 6)}…${address.slice(-4)}`;
