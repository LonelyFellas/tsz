import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import test from "node:test";
import { contractFixture } from "./api-contract-fixture.mjs";

test("live checks leave the selected Web snapshot untouched", async (t) => {
  const f = await contractFixture(t);
  const before = await readFile(f.contractFile, "utf8");
  const spec = structuredClone(f.spec);
  spec.components.schemas.Used.type = "number";
  await writeFile(f.specFile, JSON.stringify(spec));
  const result = f.run("check-api-contract.mjs");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /web API contract differs: .*\/Used/);
  assert.equal(await readFile(f.contractFile, "utf8"), before);
});

test("production CLI still reads the live manifest and emits only its verified SHA", async (t) => {
  const f = await contractFixture(t);
  const result = f.run("check-api-contract.mjs", {
    env: { SYNC_OPENAPI_RUNTIME_ONLY: "1" }
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${f.sha}\n`);
  assert.match(await f.calls(), /^ssh /m);
  assert.match(await f.calls(), /gh .*\?ref=aaaaaaaa/);
});

test("production CLI cannot substitute a pinned target for the live API check", async (t) => {
  const f = await contractFixture(t);
  const override = f.run("check-api-contract.mjs", {
    args: ["--target", f.targetFile]
  });
  assert.notEqual(override.status, 0);
  assert.equal(await f.calls(), "");
  const unavailable = f.run("check-api-contract.mjs", {
    env: { TEST_SSH_FAIL: "1" }
  });
  assert.notEqual(unavailable.status, 0);
  assert.match(unavailable.stderr, /deployed API or API deployment is active/);
  assert.doesNotMatch(await f.calls(), /^gh /m);
});

test("a wrong live API source is rejected before retrieving a contract", async (t) => {
  const f = await contractFixture(t);
  await writeFile(
    f.manifestFile,
    JSON.stringify({
      component: "api",
      source: {
        repository: "another/repository",
        remote_ref: "refs/heads/main",
        git_sha: f.sha
      }
    })
  );
  const result = f.run("check-api-contract.mjs");
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(await f.calls(), /^gh /m);
});
