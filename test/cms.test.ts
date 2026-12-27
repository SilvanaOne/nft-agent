import { describe, it } from "node:test";
import assert from "node:assert";

import {
  Mina,
  AccountUpdate,
  UInt64,
  PublicKey,
  setNumberOfWorkers,
  TokenId,
} from "o1js";
import { NftAPI } from "@silvana-one/mina-prover";
import { loadTestAccounts } from "./helpers/config.js";
import {
  randomBanner,
  randomImage,
  randomName,
  randomText,
} from "./helpers/metadata.js";
import { processArguments } from "./helpers/utils.js";
import fs from "node:fs";
import path from "node:path";
import {
  NftMintParams,
  NftData,
  CollectionData,
  CollectionInfo,
  NftInfo,
} from "@silvana-one/api";

const JWT: string = process.env.JWT!;

//Authorization: Bearer key
const CMS_API_KEY = process.env.CMS_API_KEY!;
const CMS_ENDPOINT = process.env.CMS_ENDPOINT!;

async function queryCms(query: string): Promise<unknown> {
  const response = await fetch(CMS_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${CMS_API_KEY}`,
    },
    body: JSON.stringify({ query }),
  });
  if (!response.ok) throw new Error(`CMS: ${response.status}`);
  const { data, errors } = (await response.json()) as {
    data?: unknown;
    errors?: unknown;
  };
  if (errors) throw new Error(`CMS: ${JSON.stringify(errors)}`);
  return data;
}

const { TestPublicKey } = Mina;
type TestPublicKey = Mina.TestPublicKey;
const collectionKey = TestPublicKey.random();
const nftKey = TestPublicKey.random();
const tokenId = TokenId.derive(collectionKey);
const { admin } = loadTestAccounts();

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
} = args;

describe("CMS", async () => {
  it.skip("should read schema", async () => {
    try {
      // Define the GraphQL query to fetch the schema
      const GET_SCHEMA = `
        {
          __schema {
            types {
              name
              kind
              description
              fields {
                name
                description
                type {
                  name
                  kind
                  ofType {
                    name
                    kind
                  }
                }
              }
            }
          }
        }
      `;

      const data = await queryCms(GET_SCHEMA);

      const helpersDir = "./test/helpers";
      const schemaPath = path.join(helpersDir, "schema.json");
      await fs.promises.writeFile(
        schemaPath,
        JSON.stringify(data, null, 2),
        "utf8"
      );

      console.log(`Schema saved to ${schemaPath}`);
      assert(data, "No data received from CMS");
    } catch (error) {
      console.error("Error fetching data from CMS:", error);
      throw error;
    }
  });
  it("create a write a collection", async () => {
    const collectionName = randomName();
    const adminType = "standard";
    const nftData: NftData = {
      owner: admin.toBase58(),
    };
    const mintParams: NftMintParams = {
      name: collectionName,
      address: collectionKey.toBase58(),
      data: nftData,
      metadata: {
        name: collectionName,
        image: randomImage(),
        banner: randomBanner(),
        description: randomText(),
      },
    };
    console.log("mintParams:", mintParams);
  });
});
