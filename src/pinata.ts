import { PinataSDK } from "pinata";
import type { AgentEnv } from "./env.js";

/** The metadata of a file in the Pinata account. */
export interface PinKeyvalues {
  name: string;
  collectionAddress: string;
  nftAddress?: string;
  address?: string;
  chain: string;
  developer: string;
  repo: string;
  project: string;
}

export function pinataClient(env: AgentEnv): PinataSDK {
  if (!env.PINATA_JWT) throw new Error("PINATA_JWT is not set");
  return new PinataSDK({
    pinataJwt: env.PINATA_JWT,
    pinataGateway: env.PINATA_GATEWAY_URL,
    pinataGatewayKey: env.PINATA_GATEWAY_API_KEY,
  });
}

/** Tells whether the file is in the Pinata account already. */
export async function isPinned(params: {
  hash: string;
  env: AgentEnv;
}): Promise<boolean> {
  const { hash, env } = params;
  const { files } = await pinataClient(env).files.public.list().cid(hash);
  return files.length > 0;
}

/** Asks Pinata to find the file on IPFS and to keep it. Pinata does it later, and returns the status of the request. */
export async function pinToPinata(params: {
  hash: string;
  keyvalues: PinKeyvalues;
  env: AgentEnv;
}): Promise<string> {
  const { hash, keyvalues, env } = params;
  const { name, ...rest } = keyvalues;
  // Pinata accepts only strings
  const metadata = Object.fromEntries(
    Object.entries(rest).filter(([_, value]) => typeof value === "string")
  );
  const { status } = await pinataClient(env).upload.public.cid(hash, {
    metadata: { name, keyvalues: metadata },
  });
  return status;
}
