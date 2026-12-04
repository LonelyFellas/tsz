import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { buildConsumerContract } from "./consumer-contract.mjs";

const [surface, source] = process.argv.slice(2);
assert.ok(
  (surface === "web" || surface === "admin") && source,
  "Usage: sync-consumer-contract.mjs <web|admin> <docs/openapi.json>"
);
const inventory = JSON.parse(
  await readFile(new URL("./consumer-operations.json", import.meta.url), "utf8")
);
const spec = JSON.parse(await readFile(source, "utf8"));
const errorCodes = JSON.parse(
  await readFile(
    new URL("./consumer-error-codes.json", import.meta.url),
    "utf8"
  )
);
const contract = buildConsumerContract(
  spec,
  surface,
  inventory[surface],
  errorCodes[surface]
);
await writeFile(
  new URL(`./${surface}.contract.json`, import.meta.url),
  JSON.stringify(contract, null, 2) + "\n"
);
console.log(
  `${surface}: ${Object.keys(contract.operations).length} API operations`
);
