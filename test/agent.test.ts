import { describe, it } from "node:test";
import assert from "node:assert";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  AccountUpdate,
  Mina,
  PrivateKey,
  PublicKey,
  setNumberOfWorkers,
  TokenId,
  Transaction,
} from "o1js";
import { NftAPI } from "@silvana-one/mina-prover";
import {
  accountBalanceMina,
  createTransactionPayloads,
  fee,
  fetchMinaAccount,
  initBlockchain,
  Memory,
  sendTx,
} from "@silvana-one/mina-utils";
import { NftMintParams, NftTransaction } from "@silvana-one/api";
import {
  buildNftCollectionLaunchTransaction,
  buildNftMintTransaction,
  buildNftTransaction,
  LAUNCH_FEE,
  TRANSACTION_FEE,
} from "@silvana-one/abi";
import { zkcloudworker } from "../index.js";
import {
  checkContract,
  checkOwner,
  ownerOf,
  waitForInclusion,
} from "./helpers/checks.js";
import {
  loadTestAccounts,
  TestAccounts,
  testAccounts,
} from "./helpers/config.js";
import { useLocalIpfs } from "./helpers/local-ipfs.js";
import {
  randomBanner,
  randomImage,
  randomName,
  randomText,
} from "./helpers/metadata.js";
import { processArguments } from "./helpers/utils.js";

type TestPublicKey = Mina.TestPublicKey;
const { TestPublicKey } = Mina;

setNumberOfWorkers(8);

const args = processArguments();
console.log("args:", args);
const {
  chain,
  useLocalCloudWorker,
  deploy,
  mint,
  transfer,
  sell,
  buy,
  keysFile,
} = args;

const isPublicChain = chain === "mina:devnet";
const SYMBOL = "NFT";
/** In MINA. */
const PRICE = 25;

// The agent has the same WALLET, it gets the fees for the proofs
if (!isPublicChain) {
  useLocalIpfs();
  process.env.WALLET ??= PrivateKey.random().toPublicKey().toBase58();
}
if (!process.env.WALLET) throw new Error("WALLET is not set");
const WALLET = process.env.WALLET;

const jwt = useLocalCloudWorker ? "local" : process.env.JWT;
if (!jwt) throw new Error("JWT is not set");
const api = new NftAPI({
  jwt,
  zkcloudworker,
  chain,
  repo: process.env.AGENT_REPO,
  apiUrl: process.env.ZKCW_API_URL,
});

interface SavedKey {
  publicKey: string;
  privateKey: string;
}
/** The keys of the contracts. Only their owner can upgrade them, so they must not be lost. */
interface SavedKeys {
  collectionContract: SavedKey;
  adminContract: SavedKey;
  /** This NFT goes from the buyer to the bidder and back, each time the test runs with KEYS. */
  pingPongNft: SavedKey;
  nfts: SavedKey[];
  offers: SavedKey[];
}

const toSave = (key: TestPublicKey): SavedKey => ({
  publicKey: key.toBase58(),
  privateKey: key.key.toBase58(),
});

function readKeys(file: string): SavedKeys {
  if (!existsSync(file)) throw new Error(`KEYS file not found: ${file}`);
  const { collectionContract, adminContract, pingPongNft, nfts, offers } =
    JSON.parse(readFileSync(file, "utf8")) as Partial<SavedKeys>;
  if (!collectionContract || !adminContract || !pingPongNft)
    throw new Error(
      `KEYS file ${file} must contain collectionContract, adminContract and pingPongNft`
    );
  return {
    collectionContract,
    adminContract,
    pingPongNft,
    nfts: nfts ?? [],
    offers: offers ?? [],
  };
}

const saved: SavedKeys = keysFile
  ? readKeys(keysFile)
  : {
      collectionContract: toSave(TestPublicKey.random()),
      adminContract: toSave(TestPublicKey.random()),
      pingPongNft: toSave(TestPublicKey.random()),
      nfts: [],
      offers: [],
    };
const collectionKey = TestPublicKey.fromBase58(
  saved.collectionContract.privateKey
);
const adminKey = TestPublicKey.fromBase58(saved.adminContract.privateKey);
const pingPongNftKey = TestPublicKey.fromBase58(saved.pingPongNft.privateKey);
const collectionAddress = collectionKey.toBase58();
const tokenId = TokenId.derive(collectionKey);

/** Call it before the transaction is sent. The keys of the other chains are of no use later. */
function saveKeys(): void {
  if (!isPublicChain) return;
  mkdirSync("./data", { recursive: true });
  const file = keysFile ?? `./data/${collectionAddress}.json`;
  writeFileSync(file, JSON.stringify(saved, null, 2), { mode: 0o600 });
  console.log("saved the keys of the contracts to", file);
}

/** Signs the transaction, and lets the agent prove and send it. */
async function prove(params: {
  description: string;
  tx: Transaction<false, false>;
  request: NftTransaction["request"];
  collectionName: string;
  nftName: string;
  signers: TestPublicKey[];
}): Promise<{ hash: string; description: string }> {
  const { description, tx, request, collectionName, nftName, signers } = params;
  console.time(description);
  const signed = tx.sign(signers.map(({ key }) => key));
  const jobId = await api.proveTransaction({
    ...createTransactionPayloads(signed),
    request,
    collectionName,
    nftName,
    symbol: SYMBOL,
  });
  assert(jobId, `${description}: no jobId`);
  await api.waitForJobResults({ jobId, printLogs: true });
  const answer = await api.getResults(jobId);
  assert(answer.success, `${description}: ${JSON.stringify(answer)}`);
  const result = answer.results?.[0];
  assert(result?.success, `${description}: ${result?.error}`);
  assert(result.hash, `${description}: no hash`);
  console.timeEnd(description);
  return { hash: result.hash, description };
}

async function included(
  transactions: { hash: string; description: string }[]
): Promise<void> {
  for (const { hash, description } of transactions)
    await waitForInclusion({ hash, chain, description });
  Memory.info("included");
}

async function nonceOf(publicKey: PublicKey): Promise<number> {
  await fetchMinaAccount({ publicKey, force: true });
  return Number(Mina.getAccount(publicKey).nonce.toBigint());
}

function randomNFT(params: {
  nft: PublicKey;
  owner: PublicKey;
  banner?: string;
}): NftMintParams {
  const name = randomName();
  return {
    name,
    address: params.nft.toBase58(),
    data: { owner: params.owner.toBase58() },
    metadata: {
      name,
      image: randomImage(),
      banner: params.banner,
      description: randomText(),
    },
  };
}

describe("NFT Agent", async () => {
  /** The two NFTs of this run, with their owners at the moment. */
  const nfts: { name: string; key: TestPublicKey; owner: TestPublicKey }[] = [];
  const offers: TestPublicKey[] = [];
  let accounts: TestAccounts;

  /** Builds a transaction with an existing NFT. */
  async function nftTransaction(
    sender: TestPublicKey,
    nft: PublicKey,
    memo: string,
    params:
      | { txType: "nft:transfer"; nftTransferParams: { from: string; to: string } }
      | { txType: "nft:sell"; nftSellParams: { price: number; offerAddress: string } }
      | { txType: "nft:buy"; nftBuyParams: { price: number; buyer: string } },
    otherSigners: TestPublicKey[] = []
  ) {
    const { tx, request, collectionName, nftName } = await buildNftTransaction({
      chain,
      args: {
        ...params,
        nftAddress: nft.toBase58(),
        sender: sender.toBase58(),
        nonce: await nonceOf(sender),
        memo: memo.substring(0, 30),
        collectionAddress,
      },
      provingKey: WALLET,
      provingFee: TRANSACTION_FEE,
    });
    return await prove({
      description: memo,
      tx,
      request: request as NftTransaction["request"],
      collectionName,
      nftName,
      signers: [sender, ...otherSigners],
    });
  }

  async function printBalances(): Promise<void> {
    const wallet = PublicKey.fromBase58(WALLET);
    for (const [name, publicKey] of Object.entries({ ...accounts, wallet })) {
      await fetchMinaAccount({ publicKey, force: true });
      console.log(
        `${name} ${publicKey.toBase58()}: ${await accountBalanceMina(
          publicKey
        )} MINA`
      );
    }
  }

  it(`should initialize blockchain`, async () => {
    if (isPublicChain) {
      await initBlockchain({ chain });
      accounts = loadTestAccounts();
    } else {
      accounts = testAccounts(
        (await initBlockchain({ chain, deployersNumber: 8 })).keys
      );
    }
    const { topup, user1, user2 } = accounts;
    const wallet = PublicKey.fromBase58(WALLET);
    for (const [publicKey, amount] of [
      [wallet, 1e9],
      [user1, 10e9],
      [user2, 10e9],
    ] as const) {
      await fetchMinaAccount({ publicKey, force: true });
      if (Mina.hasAccount(publicKey)) continue;
      const tx = await Mina.transaction(
        { sender: topup, fee: await fee(), memo: "topup" },
        async () => {
          AccountUpdate.fundNewAccount(topup);
          AccountUpdate.createSigned(topup).send({ to: publicKey, amount });
        }
      );
      const sent = await sendTx({
        tx: tx.sign([topup.key]),
        description: "topup",
      });
      assert(sent?.status !== "rejected", "topup is rejected");
    }
    console.log("collection:", collectionAddress);
    console.log("admin contract:", adminKey.toBase58());
    await printBalances();
  });

  if (deploy && !keysFile) {
    it(`should deploy contract`, async () => {
      const { admin } = accounts;
      saveKeys();
      const masterNFT = randomNFT({
        nft: collectionKey,
        owner: admin,
        banner: randomBanner(),
      });
      const { tx, request, storage, metadataRoot, collectionName, nftName } =
        await buildNftCollectionLaunchTransaction({
          chain,
          args: {
            txType: "nft:launch",
            collectionName: masterNFT.name,
            adminContract: "standard",
            sender: admin.toBase58(),
            nonce: await nonceOf(admin),
            memo: `NFT collection ${masterNFT.name}`.substring(0, 30),
            symbol: SYMBOL,
            collectionAddress,
            adminContractAddress: adminKey.toBase58(),
            masterNFT,
          },
          provingKey: WALLET,
          provingFee: LAUNCH_FEE,
        });
      const sent = await prove({
        description: "launch",
        tx,
        // `request` has the expiry, with another one the signature is not valid
        request: {
          ...request,
          txType: "nft:launch",
          masterNFT: { ...request.masterNFT, storage, metadata: metadataRoot },
        } as NftTransaction["request"],
        collectionName,
        nftName,
        signers: [admin, adminKey, collectionKey],
      });
      await included([sent]);
      await checkContract("Collection", collectionKey);
      await checkContract("NFTAdmin", adminKey);
      await checkContract("NFT", collectionKey, tokenId);
      await printBalances();
    });
  }

  if (mint) {
    it(`should mint NFT`, async () => {
      const { admin, user1, user2, buyer } = accounts;
      const minted: { key: TestPublicKey; owner: TestPublicKey }[] = [
        { key: TestPublicKey.random(), owner: user1 },
        { key: TestPublicKey.random(), owner: user2 },
      ];
      saved.nfts.push(...minted.map(({ key }) => toSave(key)));
      saveKeys();
      // with KEYS, this NFT exists already
      if (!keysFile) minted.push({ key: pingPongNftKey, owner: buyer });

      let nonce = await nonceOf(admin);
      const sent = [];
      for (const { key, owner } of minted) {
        const nftMintParams = randomNFT({ nft: key, owner });
        const { tx, request, storage, metadataRoot, collectionName, nftName } =
          await buildNftMintTransaction({
            chain,
            args: {
              txType: "nft:mint",
              sender: admin.toBase58(),
              nonce: nonce++,
              memo: `mint NFT ${nftMintParams.name}`.substring(0, 30),
              collectionAddress,
              nftMintParams,
            },
            provingKey: WALLET,
            provingFee: LAUNCH_FEE,
          });
        sent.push(
          await prove({
            description: `mint ${nftName}`,
            tx,
            // `request` has the expiry, with another one the signature is not valid
            request: {
              ...request,
              txType: "nft:mint",
              nftMintParams: {
                ...request.nftMintParams,
                storage,
                metadata: metadataRoot,
              },
            } as NftTransaction["request"],
            collectionName,
            nftName,
            signers: [admin, key],
          })
        );
        if (key !== pingPongNftKey) nfts.push({ name: nftName, key, owner });
      }
      await included(sent);
      for (const { key, owner } of minted) {
        await checkContract("NFT", key, tokenId);
        await checkOwner(key, tokenId, owner);
      }
      await printBalances();
    });
  }

  if (transfer) {
    it(`should transfer NFT`, async () => {
      assert.strictEqual(nfts.length, 2, "the NFTs are not minted");
      const { user3, user4 } = accounts;
      const sent = [];
      for (const [i, to] of [user3, user4].entries()) {
        const { name, key, owner } = nfts[i];
        sent.push(
          await nftTransaction(owner, key, `transfer NFT ${name}`, {
            txType: "nft:transfer",
            nftTransferParams: { from: owner.toBase58(), to: to.toBase58() },
          })
        );
        nfts[i].owner = to;
      }
      await included(sent);
      for (const { key, owner } of nfts) await checkOwner(key, tokenId, owner);
      await printBalances();
    });
  }

  if (sell) {
    it(`should sell NFT`, async () => {
      assert.strictEqual(nfts.length, 2, "the NFTs are not minted");
      const sent = [];
      for (const { name, key, owner } of nfts) {
        const offer = TestPublicKey.random();
        saved.offers.push(toSave(offer));
        saveKeys();
        sent.push(
          await nftTransaction(
            owner,
            key,
            `sell NFT ${name}`,
            {
              txType: "nft:sell",
              nftSellParams: { price: PRICE, offerAddress: offer.toBase58() },
            },
            [offer]
          )
        );
        offers.push(offer);
      }
      await included(sent);
      for (const offer of offers)
        await checkContract("NonFungibleTokenOfferContract", offer);
      await printBalances();
    });
  }

  if (buy) {
    it(`should buy NFT`, async () => {
      assert.strictEqual(offers.length, 2, "the NFTs are not for sale");
      const { user1, user2 } = accounts;
      const sent = [];
      for (const [i, newOwner] of [user1, user2].entries()) {
        const { name, key } = nfts[i];
        sent.push(
          await nftTransaction(newOwner, key, `buy NFT ${name}`, {
            txType: "nft:buy",
            nftBuyParams: { price: PRICE, buyer: newOwner.toBase58() },
          })
        );
        nfts[i].owner = newOwner;
      }
      await included(sent);
      for (const { key, owner } of nfts) await checkOwner(key, tokenId, owner);
      await printBalances();
    });
  }

  if (keysFile) {
    it(`should ping-pong NFT by current owner`, async () => {
      const { buyer, bidder } = accounts;
      const owner = await ownerOf(pingPongNftKey, tokenId);
      const from = [buyer, bidder].find(
        (key) => key.toBase58() === owner.toBase58()
      );
      assert(from, `the ping-pong NFT has another owner: ${owner.toBase58()}`);
      const to = from === buyer ? bidder : buyer;
      const sent = await nftTransaction(from, pingPongNftKey, "ping-pong NFT", {
        txType: "nft:transfer",
        nftTransferParams: { from: from.toBase58(), to: to.toBase58() },
      });
      await included([sent]);
      await checkOwner(pingPongNftKey, tokenId, to);
      await printBalances();
    });
  }
});
