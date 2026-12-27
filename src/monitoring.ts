import {
  NftTransactionType,
  config,
  getNftInfo,
  NftRequestAnswer,
} from "@silvana-one/api";
import type { AgentEnv } from "./env.js";
import { pinIfNeeded } from "./pin.js";

export interface NFTtransaction {
  hash: string;
  chain: "mina:devnet" | "mina:mainnet";
  collectionAddress: string;
  nftAddress?: string;
  jobId: string;
  sender: string;
  operation: NftTransactionType;
  price?: string;
  name: string;
}

/** Asks the site to read the NFT from the blockchain again, and pins its metadata. */
export async function updateNftInfo(params: {
  tx: NFTtransaction;
  repo: string;
  env: AgentEnv;
}): Promise<NftRequestAnswer | undefined> {
  const { tx, repo, env } = params;
  const { collectionAddress, nftAddress, chain } = tx;
  try {
    if (!env.MINATOKENS_JWT_KEY)
      throw new Error("MINATOKENS_JWT_KEY is not set");
    config({
      apiKey: env.MINATOKENS_JWT_KEY,
      chain,
      // another server with the same API, for example a preview deployment
      baseUrl: env.MINATOKENS_API_URL,
    });
    const info = (
      await getNftInfo({
        body: {
          nftAddress,
          collectionAddress,
        },
      })
    ).data;
    console.log("updateNftInfo", info);
    if (info && info?.nft?.storage) {
      await pinIfNeeded({
        hash: info?.nft.storage,
        keyvalues: {
          name: info.nft?.name,
          collectionAddress: collectionAddress,
          nftAddress: nftAddress,
          chain,
          developer: "DFST",
          repo,
          project: "NFT",
        },
        env,
      });
    }
    return info;
  } catch (error: any) {
    console.error("updateNftInfo", error?.message);
    return undefined;
  }
}
