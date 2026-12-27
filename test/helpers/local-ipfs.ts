import { createHash } from "node:crypto";

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** CIDv1 (raw, sha-256), the id that IPFS itself gives to these bytes. */
function cidOf(content: Buffer): string {
  const bytes = Buffer.concat([
    Buffer.from([0x01, 0x55, 0x12, 0x20]),
    createHash("sha256").update(content).digest(),
  ]);
  let bits = 0;
  let value = 0;
  let cid = "b";
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      cid += BASE32[(value >> bits) & 31];
    }
  }
  if (bits > 0) cid += BASE32[(value << (5 - bits)) & 31];
  return cid;
}

export interface LocalIpfs {
  /** The files in the account, with the metadata of Pinata. */
  files: Map<string, { name: string; keyvalues: Record<string, string> }>;
  /** The files that Pinata was asked to find on IPFS. */
  pinRequests: { cid: string; name: string; keyvalues: unknown }[];
}

let ipfs: LocalIpfs | undefined;

/**
 * Replaces the V3 API of Pinata with a store in memory, so that the tests need neither a key nor the network.
 * All other requests go through unchanged.
 */
export function useLocalIpfs(): LocalIpfs {
  if (ipfs) return ipfs;
  const files: LocalIpfs["files"] = new Map();
  const pinRequests: LocalIpfs["pinRequests"] = [];
  ipfs = { files, pinRequests };
  const contents = new Map<string, Buffer>();
  // The packages insist on a key. These values are never sent anywhere.
  process.env.PINATA_JWT = "local-ipfs";
  process.env.PINATA_GATEWAY_URL = "gateway.pinata.cloud";
  process.env.PINATA_GATEWAY_API_KEY = "local-ipfs";
  delete process.env.PINATA_IPFS_GATEWAY;
  delete process.env.PINATA_GATEWAY_TOKEN;

  const checkKeyvalues = (keyvalues: unknown): Record<string, string> => {
    const isValid =
      typeof keyvalues === "object" &&
      keyvalues !== null &&
      !Array.isArray(keyvalues) &&
      Object.values(keyvalues).every((value) => typeof value === "string");
    if (!isValid) throw new Error("Local IPFS: keyvalues must be strings");
    return keyvalues as Record<string, string>;
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.hostname.endsWith("pinata.cloud"))
      return originalFetch(input, init);
    const request = `${init?.method ?? "GET"} ${url.hostname}${url.pathname}`;

    if (request === "POST uploads.pinata.cloud/v3/files") {
      const form = init?.body as FormData;
      const file = form.get("file") as File;
      const content = Buffer.from(await file.arrayBuffer());
      const cid = cidOf(content);
      contents.set(cid, content);
      files.set(cid, {
        name: String(form.get("name")),
        keyvalues: checkKeyvalues(
          JSON.parse(String(form.get("keyvalues") ?? "{}"))
        ),
      });
      return Response.json({ data: { id: cid, cid } });
    }
    if (request === "GET api.pinata.cloud/v3/files/public") {
      const cid = url.searchParams.get("cid");
      if (!cid) throw new Error("Local IPFS: only a search by cid");
      return Response.json({
        data: { files: files.has(cid) ? [{ id: cid, cid }] : [] },
      });
    }
    if (request === "POST api.pinata.cloud/v3/files/public/pin_by_cid") {
      const { cid, name, keyvalues } = JSON.parse(String(init?.body));
      checkKeyvalues(keyvalues);
      pinRequests.push({ cid, name, keyvalues });
      return Response.json({ data: { id: cid, cid, status: "prechecking" } });
    }
    if (request.startsWith("GET gateway.pinata.cloud/ipfs/")) {
      const content = contents.get(url.pathname.slice("/ipfs/".length));
      return content
        ? new Response(new Uint8Array(content))
        : new Response("not found", { status: 404 });
    }
    throw new Error(`Local IPFS: no answer for ${request}`);
  };
  return ipfs;
}
