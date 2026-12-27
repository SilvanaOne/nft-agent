import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { Field, Mina, PrivateKey, VerificationKey } from "o1js";
import { contractList, tokenVerificationKeys } from "@silvana-one/abi";
import { LocalCloud } from "@silvana-one/mina-prover";
import type { CanonicalBlockchain } from "@silvana-one/api";
import { NFTAgent, VerificationKeyMismatchError } from "../src/agent.js";
import { O1JS_VERSION, proverCache } from "../src/cache.js";
import { getIPFSUrl, readFromIPFS, saveToIPFS } from "../src/ipfs.js";
import { updateNftInfo } from "../src/monitoring.js";
import { pinIfNeeded } from "../src/pin.js";
import { txStatus } from "../src/txstatus.js";
import { useLocalIpfs } from "./helpers/local-ipfs.js";

const HASH = "5JtvphiJWvmDnPp66Lk4ZforMWpRkSA1XGC2UipnEYKeACLjBxrF";
const HOUR = 60 * 60 * 1000;
const env = {
  WALLET: PrivateKey.random().toPublicKey().toBase58(),
  PINATA_JWT: "secret-pinata",
  PINATA_GATEWAY_URL: "gateway.pinata.cloud",
  PINATA_GATEWAY_API_KEY: "secret-gateway",
  MINATOKENS_JWT_KEY: "secret-minatokens",
};

class TestCloud extends LocalCloud {
  restarts = 0;
  async forceWorkerRestart(): Promise<void> {
    this.restarts++;
  }
}

function createCloud(
  params: { task?: string; chain?: CanonicalBlockchain } = {}
): TestCloud {
  const { task = "prove", chain = "mina:devnet" } = params;
  return new TestCloud({
    job: {
      id: "secret-id",
      jobId: "job",
      developer: "DFST",
      repo: "nft-agent",
      task,
      taskId: "task",
    } as any,
    chain,
    localWorker: async () => {
      throw new Error("not used");
    },
    env,
  });
}

/** Everything that was written to the console. */
let logs: string[] = [];
beforeEach(() => {
  logs = [];
  for (const method of ["log", "error", "warn"] as const)
    mock.method(console, method, (...values: unknown[]) => {
      logs.push(
        values
          .map((value) => (typeof value === "string" ? value : inspect(value)))
          .join(" ")
      );
    });
});
afterEach(() => {
  mock.restoreAll();
  assert(!logs.join("\n").includes("secret-"), "a secret is in the logs");
});

describe("Settings", () => {
  it("should use the prover keys of the installed version of o1js", () => {
    const { dependencies } = JSON.parse(readFileSync("package.json", "utf8"));
    assert.strictEqual(dependencies.o1js, O1JS_VERSION);
  });

  it("should use the cache folder of the cloud", () => {
    const cache = "/mnt/cache";
    const folder = (chain: "mina:devnet" | "mina:mainnet") =>
      proverCache({ cache, chain }).cacheDirectory;
    assert.strictEqual(folder("mina:devnet"), "/mnt/cache/devnet/o1js-3.1.0");
    assert.strictEqual(folder("mina:mainnet"), "/mnt/cache/mainnet/o1js-3.1.0");
    const isWritable = (cacheReadOnly?: boolean) =>
      proverCache({ cache, chain: "mina:devnet", cacheReadOnly }).canWrite;
    assert.deepStrictEqual([isWritable(), isWritable(true)], [true, false]);
  });

  it("should not show the settings in the logs", () => {
    const agent = new NFTAgent(createCloud());
    assert.strictEqual(agent.env.WALLET, env.WALLET);
    assert(!inspect(agent, { depth: 5 }).includes("secret-pinata"));
  });
});

describe("Contracts", () => {
  const vk = tokenVerificationKeys.devnet.vk;
  const names = [
    "Collection",
    "AdvancedCollection",
    "NFT",
    "NFTAdmin",
    "NFTAdvancedAdmin",
    "NonFungibleTokenOfferContract",
    "NonFungibleTokenAdvancedOfferContract",
  ];

  /** Replaces `compile()` of all contracts, because it takes minutes. */
  function mockCompile(result: (name: string) => string): string[] {
    const compiled: string[] = [];
    for (const [name, contract] of Object.entries(contractList))
      mock.method(contract, "compile", async () => {
        compiled.push(name);
        const hash = Field(result(name));
        return { verificationKey: new VerificationKey({ data: "", hash }) };
      });
    return compiled;
  }
  const compile = (agent: NFTAgent, name: string, adminType = "standard") =>
    (agent as any).compile({ adminType, verificationKeyHashes: [vk[name].hash] });

  beforeEach(() => {
    NFTAgent.verificationKeys = {};
  });

  it("should compile a contract only once", async () => {
    const compiled = mockCompile((name) => vk[name].hash);
    const agent = new NFTAgent(createCloud());
    await compile(agent, "Collection");
    await compile(agent, "Collection");
    await compile(agent, "Collection", "advanced");
    await compile(agent, "NonFungibleTokenOfferContract");
    assert.deepStrictEqual(compiled, [
      "Collection",
      "AdvancedCollection",
      "NonFungibleTokenOfferContract",
    ]);
  });

  it("should not restart the worker for a wrong verification key", async () => {
    mockCompile(() => "1");
    const cloud = createCloud({ task: "warmup" });
    await assert.rejects(new NFTAgent(cloud).execute([]), (error) => {
      assert(error instanceof VerificationKeyMismatchError);
      assert.strictEqual(error.contract, "Collection");
      assert.strictEqual(error.expected, vk.Collection.hash);
      assert.strictEqual(error.actual, "1");
      return true;
    });
    assert.strictEqual(cloud.restarts, 0);
  });

  it("should restart the worker only if the process is damaged", async () => {
    for (const [message, restarts] of [
      ["RuntimeError: unreachable", 1],
      ["fetch failed", 0],
    ] as const) {
      mockCompile(() => {
        throw new Error(message);
      });
      const cloud = createCloud({ task: "warmup" });
      await assert.rejects(new NFTAgent(cloud).execute([]), { message });
      assert.strictEqual(cloud.restarts, restarts, message);
    }
  });

  it("should refuse contracts that do not belong to an NFT", async () => {
    const compiled = mockCompile((name) => vk[name].hash);
    const agent = new NFTAgent(createCloud());
    await assert.rejects(compile(agent, "FungibleToken"), /not supported/);
    assert.deepStrictEqual(compiled, []);
  });

  it("should compile all contracts in the warmup", async () => {
    const compiled = mockCompile((name) => vk[name].hash);
    const agent = new NFTAgent(createCloud({ task: "warmup" }));
    const { chain, contracts } = JSON.parse((await agent.execute([]))!);
    assert.strictEqual(chain, "mina:devnet");
    assert.deepStrictEqual(compiled, names);
    assert.deepStrictEqual(
      contracts.map(({ name, hash }: any) => [name, hash]),
      names.map((name) => [name, vk[name].hash])
    );
  });

  it("should refuse a job without transactions", async () => {
    await assert.rejects(
      new NFTAgent(createCloud()).execute([]),
      /transactions is empty/
    );
  });
});

describe("Sent transaction", () => {
  /** Sends a transaction that the node accepts, with a memo that is not a valid file name. */
  async function send(cloud: TestCloud) {
    const tx = {
      hash: HASH,
      status: "pending",
      errors: [],
      toJSON: () => "{}",
      safeSend: async () => tx,
      safeWait: async () => ({ hash: HASH, status: "included" }),
    };
    const result = await new NFTAgent(cloud)["sendTransaction"]({
      tx: tx as any,
      txJSON: "",
      memo: "mint NFT ../Tom & Jerry #1",
      metadata: {} as any,
      txType: "nft:mint",
      collectionAddress: "collection",
      nftAddress: "nft",
      sender: "sender",
    });
    const { success, hash } = JSON.parse(result);
    return { success, hash };
  }

  it("should save it under a name that every cloud accepts", async () => {
    const cloud = createCloud();
    const names: string[] = [];
    cloud.saveFile = async (name) => {
      names.push(name);
    };
    assert.deepStrictEqual(await send(cloud), { success: true, hash: HASH });
    assert.deepStrictEqual(names, [`mina-devnet-nft-mint-${HASH}.json`]);
    assert.match(names[0], /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
  });

  it("should not report it as failed if the cloud cannot save it", async () => {
    const refuse = async () => {
      throw new Error("the cloud does not work");
    };
    const cloud = createCloud();
    const followed: unknown[] = [];
    cloud.saveFile = refuse;
    cloud.sendTransactions = async (transactions) => {
      followed.push(...transactions);
      return [];
    };
    assert.deepStrictEqual(await send(cloud), { success: true, hash: HASH });
    // a copy that is not saved is no reason not to follow the transaction
    assert.strictEqual(followed.length, 1);

    cloud.addTask = refuse;
    assert.deepStrictEqual(await send(cloud), { success: true, hash: HASH });
  });
});

describe("Pinata", () => {
  const ipfs = useLocalIpfs();
  const keyvalues = {
    name: "nft",
    collectionAddress: "collection",
    nftAddress: undefined,
    chain: "mina:devnet",
    developer: "DFST",
    repo: "nft-agent",
    project: "NFT",
  };

  it("should save a file and read it", async () => {
    const cid = await saveToIPFS({ data: "text", filename: "a.json", env });
    assert(cid);
    assert.strictEqual(ipfs.files.get(cid)?.name, "a.json");
    assert.strictEqual(await readFromIPFS({ blobId: cid, env }), "text");
  });

  it("should not save a file without a key", async () => {
    assert.strictEqual(await saveToIPFS({ data: "text", env: {} }), undefined);
  });

  it("should create the address of a file", () => {
    assert.strictEqual(
      getIPFSUrl({ blobId: "cid", env: {} }),
      "https://gateway.pinata.cloud/ipfs/cid"
    );
    assert.strictEqual(
      getIPFSUrl({ blobId: "cid", env }),
      "https://gateway.pinata.cloud/ipfs/cid?pinataGatewayToken=secret-gateway"
    );
  });

  it("should pin only a file that is not in the account", async () => {
    const cid = await saveToIPFS({ data: "pinned", env });
    assert(cid);
    assert.strictEqual(await pinIfNeeded({ hash: cid, keyvalues, env }), false);
    assert.strictEqual(ipfs.pinRequests.length, 0);
    assert.strictEqual(
      await pinIfNeeded({ hash: "unknown", keyvalues, env }),
      true
    );
    const { name, nftAddress, ...rest } = keyvalues;
    assert.deepStrictEqual(ipfs.pinRequests, [
      { cid: "unknown", name, keyvalues: rest },
    ]);
  });

  it("should not throw if Pinata does not work", async () => {
    assert.strictEqual(
      await pinIfNeeded({ hash: "unknown", keyvalues, env: {} }),
      false
    );
  });
});

describe("Status of a transaction", () => {
  const originalFetch = globalThis.fetch;
  let requests: string[] = [];
  /** The transaction in the last blocks of the node, "down" if the node does not answer. */
  let node: "down" | "unknown" | "applied" | "failed" = "unknown";
  /** The answer of Blockberry, undefined if it does not answer. */
  let blockberry: object | undefined;

  before(() => {
    Mina.setActiveInstance(Mina.Network("https://node.test/graphql"));
  });
  beforeEach(() => {
    requests = [];
    node = "unknown";
    blockberry = { txStatus: null, failures: null };
    globalThis.fetch = async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      requests.push(url);
      if (url.startsWith("https://api.blockberry.one/"))
        return blockberry
          ? Response.json(blockberry)
          : new Response("", { status: 500 });
      assert(url.startsWith("https://node.test/"), url);
      if (node === "down") throw new Error("the node is down");
      const failureReason =
        node === "failed" ? [{ failures: ["Invalid_fee_excess"], index: 0 }] : null;
      return Response.json({
        data: {
          bestChain: [
            {
              protocolState: { consensusState: { blockHeight: "1" } },
              transactions: {
                zkappCommands:
                  node === "unknown" ? [] : [{ hash: HASH, failureReason }],
              },
            },
          ],
        },
      });
    };
  });
  after(() => {
    globalThis.fetch = originalFetch;
  });

  const status = (
    params: { age?: number; key?: string; chain?: CanonicalBlockchain } = {}
  ) =>
    txStatus({
      hash: HASH,
      time: Date.now() - (params.age ?? 0),
      chain: params.chain ?? "mina:devnet",
      env: { BLOCKBERRY_API: params.key },
    });

  it("should read the status from the node", async () => {
    node = "applied";
    assert.deepStrictEqual(await status({ key: "key" }), { status: "applied" });
    node = "failed";
    const { status: failed, failureReason } = await status({ key: "key" });
    assert.strictEqual(failed, "failed");
    assert.match(failureReason!, /Invalid_fee_excess/);
    assert(requests.every((url) => url.startsWith("https://node.test/")));
  });

  it("should ask Blockberry about older blocks", async () => {
    blockberry = { txStatus: "applied", failures: [] };
    assert.deepStrictEqual(await status({ key: "key" }), { status: "applied" });
    assert.strictEqual(
      requests.at(-1),
      `https://api.blockberry.one/mina-devnet/v1/zkapps/txs/${HASH}`
    );
    blockberry = { txStatus: "failed", failures: ["Overflow"] };
    assert.deepStrictEqual(await status({ key: "key", chain: "mina:mainnet" }), {
      status: "failed",
      failureReason: '["Overflow"]',
    });
    assert.match(requests.at(-1)!, /\/mina-mainnet\/v1\//);
  });

  it("should not ask Blockberry without a key", async () => {
    assert.deepStrictEqual(await status(), { status: "pending" });
    assert(requests.every((url) => url.startsWith("https://node.test/")));
  });

  it("should give up after two hours, but not if nobody has answered", async () => {
    assert.strictEqual((await status({ age: HOUR })).status, "pending");
    assert.strictEqual((await status({ age: 3 * HOUR })).status, "replaced");
    node = "down";
    assert.strictEqual((await status({ age: 3 * HOUR })).status, "pending");
    assert.strictEqual(
      (await status({ age: 3 * HOUR, key: "key" })).status,
      "replaced"
    );
    blockberry = undefined;
    assert.strictEqual(
      (await status({ age: 3 * HOUR, key: "key" })).status,
      "pending"
    );
  });
});

describe("Site", () => {
  const originalFetch = globalThis.fetch;
  after(() => {
    globalThis.fetch = originalFetch;
  });
  const tx = {
    hash: HASH,
    chain: "mina:devnet",
    collectionAddress: "collection",
    nftAddress: "nft",
    jobId: "job",
    sender: "sender",
    operation: "nft:mint",
    name: "nft",
  } as const;

  it("should ask the site of the settings about the NFT", async () => {
    const requests: Request[] = [];
    globalThis.fetch = async (input, init) => {
      requests.push(new Request(input, init));
      return Response.json({ nft: { name: "nft" } });
    };
    const ask = (env: Record<string, string>) =>
      updateNftInfo({ tx, repo: "nft-agent", env });
    const MINATOKENS_JWT_KEY = "secret-minatokens";

    assert.deepStrictEqual(await ask({ MINATOKENS_JWT_KEY }), {
      nft: { name: "nft" },
    });
    await ask({
      MINATOKENS_JWT_KEY,
      MINATOKENS_API_URL: "https://preview.test/api/v1/",
    });
    assert.deepStrictEqual(
      requests.map(({ url }) => new URL(url).host),
      ["devnet.minatokens.com", "preview.test"]
    );
    assert(
      requests.every(
        ({ headers }) => headers.get("x-api-key") === MINATOKENS_JWT_KEY
      )
    );
    assert.strictEqual(await ask({}), undefined);
    assert.strictEqual(requests.length, 2);
  });
});
