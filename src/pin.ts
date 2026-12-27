import type { AgentEnv } from "./env.js";
import { isPinned, pinToPinata, PinKeyvalues } from "./pinata.js";

/** Returns true if the file was not in the Pinata account and Pinata has accepted the request to add it. */
export async function pinIfNeeded(params: {
  hash: string;
  keyvalues: PinKeyvalues;
  env: AgentEnv;
}): Promise<boolean> {
  const { hash, env } = params;
  try {
    if (await isPinned({ hash, env })) return false;
    console.log("Pinning to Pinata", hash);
    const status = await pinToPinata(params);
    console.log("Pinata pin result:", { hash, status });
    return true;
  } catch (error: any) {
    console.error("pinIfNeeded error", { hash, error: error?.message });
    return false;
  }
}
