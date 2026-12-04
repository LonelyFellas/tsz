import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildConsumerContract } from "../packages/api-client/scripts/consumer-contract.mjs";

export async function contractFixture(t) {
  const root = await mkdtemp(join(tmpdir(), "tsz-api-contract."));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packageRoot = join(root, "packages/api-client");
  const bin = join(root, "bin");
  const calls = join(root, "calls");
  const specFile = join(root, "backend.json");
  const manifestFile = join(root, "manifest.json");
  const targetFile = join(root, "target with spaces.json");
  await mkdir(join(packageRoot, "scripts"), { recursive: true });
  await mkdir(join(root, "deploy"));
  await mkdir(join(root, "scripts"));
  await mkdir(bin);
  const sha = "a".repeat(40);
  const target = {
    version: 1,
    environment: "tshb-test",
    repository: "Nyaapet/tsz-rust",
    sha
  };
  const spec = {
    openapi: "3.1.0",
    paths: {
      "/api/v1/used": {
        get: {
          responses: {
            200: {
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/Used" }
                }
              }
            }
          }
        }
      }
    },
    components: { schemas: { Used: { type: "string" } } }
  };
  await writeFile(specFile, JSON.stringify(spec));
  await writeFile(targetFile, JSON.stringify(target));
  await writeFile(
    manifestFile,
    JSON.stringify({
      component: "api",
      source: {
        repository: target.repository,
        remote_ref: "refs/heads/main",
        git_sha: sha
      }
    })
  );
  for (const filename of [
    "api-contract.mjs",
    "active-api.mjs",
    "check-api-contract.mjs",
    "preflight-api-contract.mjs"
  ]) {
    await copyFile(
      new URL(filename, import.meta.url),
      join(root, "deploy", filename)
    );
  }
  await copyFile(
    new URL("../scripts/check-node-runtime.mjs", import.meta.url),
    join(root, "scripts/check-node-runtime.mjs")
  );
  await copyFile(
    new URL("../.node-version", import.meta.url),
    join(root, ".node-version")
  );
  await copyFile(
    new URL(
      "../packages/api-client/scripts/consumer-contract.mjs",
      import.meta.url
    ),
    join(packageRoot, "scripts/consumer-contract.mjs")
  );
  const contractFile = join(packageRoot, "scripts/web.contract.json");
  await writeFile(
    contractFile,
    JSON.stringify(buildConsumerContract(spec, "web", ["get /api/v1/used"], []))
  );
  const command = async (name, code) =>
    writeFile(
      join(bin, name),
      `#!/usr/bin/env node\nconst fs=require('node:fs');\nfs.appendFileSync(${JSON.stringify(calls)},${JSON.stringify(name + " ")}+JSON.stringify(process.argv.slice(2))+'\\n');\n${code}\n`,
      { mode: 0o755 }
    );
  await command(
    "ssh",
    `if(process.env.TEST_FORBID_SSH==='1')process.exit(97);if(process.env.TEST_SSH_FAIL==='1')process.exit(17);process.stdout.write(fs.readFileSync(${JSON.stringify(manifestFile)},'utf8'));`
  );
  await command(
    "gh",
    `if(!process.argv.some(arg=>arg.includes(${JSON.stringify(`?ref=${sha}`)})))process.exit(98);process.stdout.write(fs.readFileSync(${JSON.stringify(specFile)},'utf8'));`
  );
  const shim = join(root, "fetch-shim.mjs");
  await writeFile(
    shim,
    `import {appendFileSync,readFileSync} from 'node:fs';
globalThis.fetch=async(url,options)=>{appendFileSync(${JSON.stringify(calls)},'fetch '+JSON.stringify({url,headers:options.headers,redirect:options.redirect})+'\\n');return new Response(readFileSync(${JSON.stringify(specFile)}),{status:200});};\n`
  );
  return {
    root,
    contractFile,
    sha,
    target,
    spec,
    specFile,
    manifestFile,
    targetFile,
    calls: () => readFile(calls, "utf8").catch(() => ""),
    run(name, { args = [], env = {}, shimFetch = false } = {}) {
      return spawnSync(
        process.execPath,
        [
          ...(shimFetch ? ["--import", shim] : []),
          join(root, "deploy", name),
          ...args
        ],
        {
          cwd: root,
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            GITHUB_STEP_SUMMARY: join(root, "summary.md"),
            ...env
          },
          encoding: "utf8",
          timeout: 20000
        }
      );
    }
  };
}
