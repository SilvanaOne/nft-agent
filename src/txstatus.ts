import { checkZkappTransaction } from "o1js";
import { getZkAppTxFromBlockBerry } from "@silvana-one/mina-utils";
import type { CanonicalBlockchain } from "@silvana-one/api";
import type { AgentEnv } from "./env.js";

/** After this time, a transaction that nobody has seen in a block is "replaced". */
const TIMEOUT = 1000 * 60 * 120;

const BLOCKBERRY_CHAINS = {
  "mina:devnet": "devnet",
  "mina:mainnet": "mainnet",
} as const;

export interface TxStatus {
  status: "applied" | "failed" | "replaced" | "pending";
  failureReason?: string;
}

export async function txStatus(params: {
  hash: string;
  time: number;
  chain: CanonicalBlockchain;
  env: AgentEnv;
}): Promise<TxStatus> {
  const { hash, chain, time, env } = params;
  let answered = false;

  // The node knows only the last 20 blocks
  try {
    const { success, failureReason } = await checkZkappTransaction(hash);
    if (success) return { status: "applied" };
    if (failureReason)
      return { status: "failed", failureReason: JSON.stringify(failureReason) };
    answered = true;
  } catch (error: any) {
    console.error("txStatus: the node did not answer", {
      chain,
      hash,
      error: error?.message,
    });
  }

  if (
    env.BLOCKBERRY_API &&
    (chain === "mina:devnet" || chain === "mina:mainnet")
  ) {
    // undefined if there is no answer, and the fields are null for an unknown transaction
    const tx = await getZkAppTxFromBlockBerry({
      hash,
      chain: BLOCKBERRY_CHAINS[chain],
      blockBerryApiKey: env.BLOCKBERRY_API,
    });
    if (tx?.txStatus === "applied") return { status: "applied" };
    if (tx?.txStatus === "failed")
      return { status: "failed", failureReason: JSON.stringify(tx.failures) };
    answered ||= tx !== undefined;
  }

  // Without an answer nobody knows what happened to the transaction
  if (answered && Date.now() - time > TIMEOUT) {
    console.error("txStatus: Timeout while checking tx", { chain, hash });
    return { status: "replaced" };
  }
  return { status: "pending" };
}
