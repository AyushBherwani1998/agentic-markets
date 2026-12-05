import { sepolia } from "viem/chains";

export const chain = sepolia;

const explorer = sepolia.blockExplorers.default.url;

export const etherscanAddress = (address: string) =>
  `${explorer}/address/${address}`;

export const etherscanTx = (hash: string) => `${explorer}/tx/${hash}`;

export const shortAddress = (address: string) =>
  `${address.slice(0, 6)}…${address.slice(-4)}`;
