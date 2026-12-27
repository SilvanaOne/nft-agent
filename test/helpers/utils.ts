import { CanonicalBlockchain } from "@silvana-one/api";

export interface TestArguments {
  chain: Exclude<CanonicalBlockchain, "mina:mainnet">;
  useLocalCloudWorker: boolean;
  deploy: boolean;
  mint: boolean;
  transfer: boolean;
  sell: boolean;
  buy: boolean;
  /** The file with the keys of a collection that exists already. */
  keysFile: string | undefined;
}

export function processArguments(): TestArguments {
  const chain = process.env.CHAIN ?? "mina:local";
  if (
    chain !== "mina:local" &&
    chain !== "mina:devnet" &&
    chain !== "mina:lightnet"
  )
    throw new Error("CHAIN must be mina:local, mina:devnet or mina:lightnet");

  return {
    chain,
    useLocalCloudWorker: process.env.CLOUD === "local",
    deploy: process.env.DEPLOY === "true",
    mint: process.env.MINT === "true",
    transfer: process.env.TRANSFER === "true",
    sell: process.env.SELL === "true",
    buy: process.env.BUY === "true",
    keysFile: process.env.KEYS,
  };
}
