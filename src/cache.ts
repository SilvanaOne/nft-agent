import { join } from "node:path";
import type { Cache } from "o1js";
import type { Cloud } from "@silvana-one/prover";
import { atomicFileSystemCache } from "@silvana-one/mina-utils";

/** The prover keys of one version of o1js do not fit another one. Change it together with o1js. */
export const O1JS_VERSION = "3.1.0";

/** The cloud gives a folder for this agent, chain and version of o1js. The local cloud gives one for everything. */
export function proverCache(
  cloud: Pick<Cloud, "cache" | "cacheReadOnly" | "chain" | "isLocalCloud">
): Cache {
  const folder = cloud.isLocalCloud
    ? join(
        cloud.cache,
        cloud.chain.replace("mina:", ""),
        `o1js-${O1JS_VERSION}`
      )
    : cloud.cache;
  return atomicFileSystemCache(folder, { readOnly: cloud.cacheReadOnly });
}
