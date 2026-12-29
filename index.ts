import { Cloud, zkCloudWorker } from "@silvana-one/prover";
import { initBlockchain } from "@silvana-one/mina-utils";
import { getBackendPreference, initializeBindings, setBackend } from "o1js";
import { NFTAgent } from "./src/agent.js";

// Always the native prover: o1js would use the WebAssembly one. It must be set before the bindings are loaded.
// If the cache has no prover keys yet, compiling needs much more memory: run the task "warmup" before other jobs then.
setBackend("native");

export async function zkcloudworker(cloud: Cloud): Promise<zkCloudWorker> {
  await initializeBindings();
  console.log(`o1js prover: ${getBackendPreference()}`);
  await initBlockchain({ chain: cloud.chain });
  return new NFTAgent(cloud);
}
