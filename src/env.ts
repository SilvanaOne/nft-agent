import type { Cloud } from "@silvana-one/prover";

/**
 * The settings of the agent. Read them when a job runs, not when a module is loaded:
 * the process can be shared with other agents.
 */
export type AgentEnv = Readonly<Record<string, string | undefined>>;

export function agentEnv(cloud: Cloud): AgentEnv {
  // `cloud.env` is undefined in a cloud that does not support it yet
  return cloud.env ?? process.env;
}
