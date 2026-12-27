import { join } from "node:path";
import type { Cache } from "o1js";
import type { Cloud } from "@silvana-one/prover";
import { atomicFileSystemCache } from "@silvana-one/mina-utils";

/** The prover keys of one version of o1js do not fit another one. Change it together with o1js. */
export const O1JS_VERSION = "3.1.0";

/** The folder of the cloud can be shared by all agents, so every chain and version of o1js gets its own one in it. */
export function proverCache(
  cloud: Pick<Cloud, "cache" | "cacheReadOnly" | "chain">
): Cache {
  const folder = join(
    cloud.cache,
    cloud.chain.replace("mina:", ""),
    `o1js-${O1JS_VERSION}`
  );
  return atomicFileSystemCache(folder, { readOnly: cloud.cacheReadOnly });
}
