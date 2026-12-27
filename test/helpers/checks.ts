import assert from "node:assert";
import {
  checkZkappTransaction,
  Field,
  Mina,
  Permissions,
  PublicKey,
  TransactionVersion,
} from "o1js";
import {
  assertContractState,
  contractStateSize,
  tokenVerificationKeys,
} from "@silvana-one/abi";
import { fetchMinaAccount, sleep } from "@silvana-one/mina-utils";
import { NFTData, NFTStateStruct } from "@silvana-one/nft";

/** The number of state fields of an account since the Mesa hard fork. */
const STATE_FIELDS = 32;

const permissionKinds = {
  none: Permissions.none(),
  proof: Permissions.proof(),
  signature: Permissions.signature(),
  proofOrSignature: Permissions.proofOrSignature(),
  impossible: Permissions.impossible(),
};
type PermissionKind = keyof typeof permissionKinds;

const UPGRADABLE = {
  access: "proof",
  setVerificationKey: "proof",
  setPermissions: "impossible",
} as const;

/** The permissions that differ from `Permissions.default()`. */
const CONTRACTS: Record<
  string,
  Partial<Record<keyof Permissions, PermissionKind>>
> = {
  Collection: {
    ...UPGRADABLE,
    send: "proof",
    setZkappUri: "proof",
    setTokenSymbol: "proof",
  },
  NFTAdmin: { ...UPGRADABLE, setZkappUri: "proof", setTokenSymbol: "proof" },
  NFT: {
    ...UPGRADABLE,
    send: "impossible",
    setZkappUri: "impossible",
    setTokenSymbol: "impossible",
  },
  NonFungibleTokenOfferContract: {
    ...UPGRADABLE,
    setVerificationKey: "impossible",
  },
};

function permissionNames(
  permissions: Permissions
): Record<string, PermissionKind> {
  const flags = (permission: Permissions["access"]) =>
    [
      permission.constant,
      permission.signatureNecessary,
      permission.signatureSufficient,
    ].join();
  return Object.fromEntries(
    Object.entries(permissions).map(([name, permission]) => {
      const actual = flags("auth" in permission ? permission.auth : permission);
      const kind = Object.entries(permissionKinds).find(
        ([, permission]) => flags(permission) === actual
      );
      assert(kind, `unknown permission ${name}`);
      return [name, kind[0] as PermissionKind];
    })
  );
}

/** Checks the key, the state and the permissions of a contract on the blockchain. */
export async function checkContract(
  name: string,
  publicKey: PublicKey,
  tokenId?: Field
): Promise<void> {
  await fetchMinaAccount({ publicKey, tokenId, force: true });
  const account = Mina.getAccount(publicKey, tokenId);
  const { zkapp } = account;
  const where = `${name} ${publicKey.toBase58()}`;
  assert(zkapp?.verificationKey, `${where}: no contract`);

  // the tests never run on mainnet
  const key = tokenVerificationKeys.devnet.vk[name];
  assert.strictEqual(zkapp.verificationKey.hash.toJSON(), key.hash, where);
  assert(zkapp.verificationKey.data === key.data, `${where}: wrong key data`);

  assert.strictEqual(zkapp.appState.length, STATE_FIELDS, where);
  assert(contractStateSize[name] < STATE_FIELDS, where);
  assertContractState(name, zkapp.appState);

  assert.deepStrictEqual(
    permissionNames(account.permissions),
    { ...permissionNames(Permissions.default()), ...CONTRACTS[name] },
    where
  );
  // with an older version the permission to change the key falls back to a signature
  assert.deepStrictEqual(
    account.permissions.setVerificationKey.txnVersion,
    TransactionVersion.current(),
    where
  );
}

export async function checkOwner(
  nft: PublicKey,
  tokenId: Field,
  owner: PublicKey
): Promise<void> {
  assert.strictEqual((await ownerOf(nft, tokenId)).toBase58(), owner.toBase58());
}

export async function ownerOf(
  nft: PublicKey,
  tokenId: Field
): Promise<PublicKey> {
  await fetchMinaAccount({ publicKey: nft, tokenId, force: true });
  const account = Mina.getAccount(nft, tokenId);
  return NFTData.unpack(NFTStateStruct.fromAccount(account).packedData).owner;
}

/** Waits until the transaction is in a block. Throws if it has failed there, or after the timeout. */
export async function waitForInclusion(params: {
  hash: string;
  chain: string;
  description: string;
  minutes?: number;
}): Promise<void> {
  const { hash, chain, description, minutes = 45 } = params;
  // the local blockchain has checked the transaction already
  if (chain === "mina:local") return;
  console.log(`Waiting for ${description} to be included...`, hash);
  const end = Date.now() + minutes * 60_000;
  while (Date.now() < end) {
    try {
      const { success, failureReason } = await checkZkappTransaction(hash);
      if (success) return console.log(`${description} is included`);
      if (failureReason)
        return assert.fail(
          `${description} failed: ${JSON.stringify(failureReason)}`
        );
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error;
      console.error("The node did not answer", String(error));
    }
    await sleep(15_000);
  }
  throw new Error(
    `${description} is not in a block after ${minutes} minutes: ${hash}`
  );
}
