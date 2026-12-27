import { existsSync, readFileSync } from "node:fs";
import { Mina } from "o1js";

type TestPublicKey = Mina.TestPublicKey;

/** The order of the accounts in the file with the keys. */
const ROLES = [
  "admin",
  "user1",
  "user2",
  "user3",
  "user4",
  "topup",
  "bidder",
  "buyer",
] as const;

export type TestAccounts = Record<(typeof ROLES)[number], TestPublicKey>;

export function testAccounts(keys: TestPublicKey[]): TestAccounts {
  if (keys.length < ROLES.length) throw new Error("Not enough test accounts");
  return Object.fromEntries(
    ROLES.map((role, i) => [role, keys[i]])
  ) as TestAccounts;
}

/** Reads the accounts from the file in TEST_KEYS_FILE: `{ accounts: [{ role, publicKey, privateKey }] }`. */
export function loadTestAccounts(): TestAccounts {
  const file = process.env.TEST_KEYS_FILE;
  if (!file || !existsSync(file))
    throw new Error("TEST_KEYS_FILE must be the file with the test accounts");
  const { accounts } = JSON.parse(readFileSync(file, "utf8")) as {
    accounts: { role: string; publicKey: string; privateKey: string }[];
  };
  return testAccounts(
    ROLES.map((role) => {
      const account = accounts.find((item) => item.role === role);
      if (!account) throw new Error(`No test account for ${role}`);
      const key = Mina.TestPublicKey.fromBase58(account.privateKey);
      if (key.toBase58() !== account.publicKey)
        throw new Error(`The keys of ${role} do not belong together`);
      return key;
    })
  );
}
