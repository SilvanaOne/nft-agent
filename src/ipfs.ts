import type { AgentEnv } from "./env.js";
import { pinataClient } from "./pinata.js";

function checkEnv(env: AgentEnv): void {
  if (
    !env.PINATA_JWT ||
    !env.PINATA_GATEWAY_URL ||
    !env.PINATA_GATEWAY_API_KEY
  ) {
    throw new Error(
      "PINATA_JWT, PINATA_GATEWAY_URL, or PINATA_GATEWAY_API_KEY is not set"
    );
  }
}

export async function saveToIPFS(params: {
  data: string;
  filename?: string;
  owner?: string;
  days?: number;
  description?: string;
  env: AgentEnv;
}): Promise<string | undefined> {
  try {
    const { data, filename, owner, days, description, env } = params;
    checkEnv(env);
    if (data === undefined || data === null) throw new Error("data is not set");
    if (typeof data !== "string") throw new Error("data is not a string");
    if (data.length === 0) throw new Error("data is empty");

    const file = new File([data], filename ?? "da", {
      type: "text/plain",
    });
    const expiry = days ? Date.now() + days * 24 * 60 * 60 * 1000 : undefined;
    const keyvalues = {
      app: "dex:devnet",
      owner: owner ?? "",
      expires: expiry ? new Date(expiry).toISOString() : "never",
      expiry: expiry ? expiry.toString() : "0",
      description: description ?? "",
      type: "text/plain",
      mime_type: "text/plain",
    };

    const upload = await pinataClient(env).upload.public
      .file(file, {
        metadata: {
          name: filename ?? "da",
          keyvalues,
        },
      })
      .name(filename ?? "da");

    console.log("IPFS: ", upload.cid);
    return upload.cid;
  } catch (error: any) {
    console.error("Save to IPFS failed", error.message);
    return undefined;
  }
}

export async function readFromIPFS(params: {
  blobId: string;
  env: AgentEnv;
}): Promise<string | undefined> {
  const { blobId, env } = params;
  if (!blobId) {
    throw new Error("blobId is not set");
  }
  try {
    checkEnv(env);
    const url = getIPFSUrl({ blobId, env });
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error("Failed to fetch from IPFS");
    }
    const data = await response.text();
    return data;
  } catch (error: any) {
    // the error can contain the address with the token of the gateway
    console.error("Read from IPFS failed", error?.message);
    return undefined;
  }
}

/** The address contains the token of the gateway: do not log it. */
export function getIPFSUrl(params: { blobId: string; env: AgentEnv }): string {
  const { blobId, env } = params;
  if (!blobId) {
    throw new Error("blobId is not set");
  }
  const gateway = env.PINATA_GATEWAY_URL ?? "gateway.pinata.cloud";
  const apiToken = env.PINATA_GATEWAY_API_KEY;

  return (
    "https://" +
    gateway +
    "/ipfs/" +
    blobId +
    (apiToken ? "?pinataGatewayToken=" + apiToken : "")
  );
}
