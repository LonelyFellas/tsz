import assert from "node:assert/strict";
import {
  cp,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { buildConfig, packRelease } from "./release-artifact.mjs";

const sha = "a".repeat(40);
const originalApi = "d".repeat(40);
const updatedApi = "e".repeat(40);
const identity = {
  repository: "LonelyFellas/tsz",
  sha,
  tree: "b".repeat(40),
  runId: 123,
  attempt: 1
};

// Exercise real entrypoints, archive verification and provenance. Only external IO is replaced.
async function run(component, scenario, approved = true) {
  const root = await mkdtemp(join(tmpdir(), "tsz-release-gate."));
  try {
    const bin = join(root, "bin");
    await mkdir(bin);
    await cp(new URL("./", import.meta.url), join(root, "deploy"), {
      recursive: true
    });
    await mkdir(join(root, "scripts"));
    await cp(
      new URL("../scripts/check-node-runtime.mjs", import.meta.url),
      join(root, "scripts/check-node-runtime.mjs")
    );
    await writeFile(join(root, ".node-version"), process.version.slice(1));
    const artifact = join(root, "fixture");
    await mkdir(artifact);
    const releaseId = `${sha}-ci-123-1-${component}`;
    await writeFile(
      join(artifact, "version.json"),
      JSON.stringify({ release_id: releaseId })
    );
    await writeFile(join(artifact, "index.html"), "artifact");
    if (component === "web") {
      await mkdir(join(artifact, "apps/web/public/font-licenses"), {
        recursive: true
      });
      await writeFile(
        join(artifact, "apps/web/public/font-licenses/Andika-OFL.txt"),
        "font license"
      );
    }
    const bundle = join(root, "bundle");
    await packRelease({
      component,
      artifact,
      output: bundle,
      identity,
      config: buildConfig(
        component,
        scenario === "auto-config" ? { DEPLOY_VOICE_EDITOR: "false" } : {}
      ),
      releaseId,
      checks: { entry: "passed", boot: "passed", sharp: "passed" }
    });
    if (scenario === "corrupt")
      await writeFile(join(bundle, "release.tar.gz"), "corrupt");
    if (scenario === "manifest-source") {
      const file = join(bundle, "release.json");
      const data = JSON.parse(await readFile(file));
      data.identity.sha = "c".repeat(40);
      await writeFile(file, JSON.stringify(data));
    }
    const state = {
      schema_version: 1,
      manifest: {
        ...JSON.parse(await readFile(join(bundle, "candidate.json"))),
        accepted_at: "2026-11-15T00:00:00.000Z"
      },
      receipt: JSON.parse(await readFile(join(bundle, "release.json")))
    };
    if (scenario === "select-missing") state.receipt = null;
    if (scenario === "select-config")
      state.receipt.config = buildConfig(component, {
        DEPLOY_VOICE_EDITOR: "false"
      });
    await writeFile(join(root, "accepted-state.json"), JSON.stringify(state));
    const zip = join(root, "package.zip");
    assert.equal(
      spawnSync("python3", [
        "-I",
        "-c",
        "import pathlib,sys,zipfile\nwith zipfile.ZipFile(sys.argv[2],'w') as z:\n for p in pathlib.Path(sys.argv[1]).iterdir(): z.write(p,p.name)",
        bundle,
        zip
      ]).status,
      0
    );
    const log = join(root, "calls");
    const phase = join(root, "phase");
    if (scenario.startsWith("api-changed")) {
      await writeFile(
        join(root, "deploy/check-api-contract.mjs"),
        `import { appendFileSync, existsSync } from "node:fs";
          appendFileSync(${JSON.stringify(log)}, "check API contract\\n");
          if (!existsSync(${JSON.stringify(phase)})) throw new Error("checked before upload");
          if (${scenario === "api-changed-incompatible"}) throw new Error("incompatible API");
          console.log(${JSON.stringify(updatedApi)});
        `
      );
    }
    const script = async (name, body) =>
      writeFile(join(bin, name), `#!/bin/bash\nset -euo pipefail\n${body}\n`, {
        mode: 0o755
      });
    await script(
      "git",
      `case "$*" in
      'status --porcelain') ;;
      'rev-parse HEAD') echo ${sha} ;;
      'remote get-url origin') echo https://github.com/LonelyFellas/tsz.git ;;
      'ls-remote --exit-code origin refs/heads/main')
        if [[ ( '${scenario}' = main-* || '${scenario}' = auto-main-* ) && -f '${phase}' ]]; then echo '${"c".repeat(40)} refs/heads/main'; else echo '${sha} refs/heads/main'; fi ;;
      'cat-file -e '*) ;;
      'rev-parse '*'^'{tree}) echo ${identity.tree} ;;
      'merge-base --is-ancestor '*) ;;
      'diff --name-only '*) [[ '${scenario}' != select-input ]] || printf 'packages/ui/changed.tsx\\0' ;;
      'show '*) echo '${process.version.slice(1)}' ;;
      'archive --format=tar '*) tar -cf - -C '${root}' deploy scripts .node-version ;;
      *) exit 91 ;;
    esac`
    );
    const record = {
      id: 9,
      name: `tsz-${component}-${sha}-attempt-1`,
      expired: scenario === "expired",
      workflow_run: { id: 123, head_sha: sha, head_branch: "main" }
    };
    await script(
      "gh",
      `printf 'gh %s\\n' "$*" >> '${log}'
      case "$*" in
      *'/artifacts/9/zip') cat '${zip}'; [[ '${scenario}' != *-download ]] || touch '${phase}' ;;
      *'/artifacts?per_page=100') printf '%s' '${JSON.stringify([{ artifacts: scenario === "missing" ? [] : [record] }])}'
        [[ '${scenario}' != *-discovery ]] || touch '${phase}' ;;
      *) attempt=1; id=123; conclusion=success
        if [[ -f '${phase}' ]]; then
          case '${scenario}' in attempt-* | auto-attempt-*) attempt=2;; run-* | auto-run-*) id=124;; failure-* | auto-failure-*) conclusion=failure;; skipped-*) conclusion=skipped;; unknown-* | auto-unknown-*) exit 0;; esac
        fi
        printf '%s\tcompleted\t%s\thttps://github.com/LonelyFellas/tsz/actions/runs/%s\t%s\t${sha}\tmain\n' "$id" "$conclusion" "$id" "$attempt" ;;
    esac`
    );
    await script("pnpm", `echo forbidden-build >> '${log}'; exit 98`);
    await script(
      "ssh",
      `printf 'ssh %s\n' "$*" >> '${log}'
      case "$*" in
        *'timeout --kill-after=3s 45s /usr/bin/node --input-type=module -'*)
          if [[ '${scenario}' = select-failure ]]; then echo 'accepted artifact mismatch' >&2; exit 43; fi
          cat '${root}/accepted-state.json' ;;
        *'/usr/bin/node --version')
          [[ '${scenario}' != ssh-failure ]] || exit 255
          if [[ '${scenario}' = node-mismatch ]]; then echo v0.0.0; else echo '${process.version}'; fi ;;
        *'mktemp -d '*) echo /opt/tsz-release-stage.ABC123 ;;
        *publish-compatible.sh*)
          [[ '${scenario}' != publish-failure ]] || exit 42
          if [[ '${scenario}' = api-changed* ]]; then
            [[ "$*" = *"'${updatedApi}'"* ]] || { echo 'API changed during upload' >&2; exit 1; }
          fi ;;
        *'rm -rf '*) [[ '${scenario}' != cleanup-failure ]] || exit 37 ;;
        *'-O exit '*) ;;
        *) exit 92 ;;
      esac`
    );
    await script(
      "rsync",
      `printf 'rsync %s\n' "$*" >> '${log}'
      [[ '${scenario}' != upload-failure ]] || exit 23
      [[ '${scenario}' != *-upload ]] || touch '${phase}'
      [[ '${scenario}' != api-changed* ]] || touch '${phase}'
      args=("$@"); count=\${#args[@]}
      cp -R "\${args[count-2]}" '${root}/uploaded'
      if [[ '${component}' = web ]]; then
        cp "\${args[count-2]}artifact/apps/web/public/font-licenses/Andika-OFL.txt" '${root}/uploaded-license'
      fi`
    );
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    for (const key of Object.keys(env))
      if (key.startsWith("DEPLOY_")) delete env[key];
    if (approved)
      Object.assign(env, {
        DEPLOY_EXPECTED_SHA: sha,
        DEPLOY_EXPECTED_CI_RUN_ID: "123",
        DEPLOY_EXPECTED_CI_RUN_ATTEMPT: "1",
        DEPLOY_EXPECTED_API_SHA: originalApi
      });
    const resultMarker = join(root, "component-result");
    if (scenario.startsWith("api-changed"))
      env.DEPLOY_COMPONENT_RESULT_MARKER = resultMarker;
    if (scenario === "stale" || scenario === "auto-stale")
      env.DEPLOY_EXPECTED_SHA = "c".repeat(40);
    if (scenario === "auto-config") env.DEPLOY_AUTO_CONFIG = "1";
    if (scenario === "shared-ssh")
      env.DEPLOY_SSH_CONTROL_PATH = join(root, "shared-control");
    if (scenario.startsWith("select-")) env.DEPLOY_SELECT_COMPONENTS = "1";
    if (scenario.startsWith("auto-")) env.DEPLOY_AUTO_SKIP_STALE = "1";
    env.GITHUB_STEP_SUMMARY = join(root, "summary.md");
    const result = spawnSync(
      "bash",
      [join(root, `deploy/deploy-${component}.sh`)],
      { env, encoding: "utf8", timeout: 20000 }
    );
    return {
      ...result,
      calls: await readFile(log, "utf8").catch(() => ""),
      summary: await readFile(env.GITHUB_STEP_SUMMARY, "utf8").catch(() => ""),
      accepted: await readFile(resultMarker, "utf8").catch(() => ""),
      uploaded: await readdir(join(root, "uploaded")).catch(() => []),
      uploadMode: await stat(join(root, "uploaded"))
        .then((value) => value.mode & 0o777)
        .catch(() => undefined),
      license: await readFile(join(root, "uploaded-license"), "utf8").catch(
        () => undefined
      )
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function runSmokeProbe(kind, scenario) {
  let requests = 0;
  const root = await mkdtemp(join(tmpdir(), "tsz-smoke-probe."));
  const server = createServer((request, response) => {
    requests++;
    if (
      scenario === "drop-always" ||
      (scenario === "drop-first" && requests === 1)
    ) {
      request.socket.destroy();
      return;
    }
    response.statusCode =
      scenario === "bad-status" ? 503 : kind === "page" ? 200 : 401;
    if (
      scenario === "partial-always" ||
      (scenario === "partial-first" && requests === 1)
    ) {
      response.setHeader("Content-Length", "100");
      response.flushHeaders();
      response.write("partial response");
      setTimeout(() => request.socket.destroy(), 25);
      return;
    }
    response.end("complete response");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const script = await readFile(
      new URL("./publish-release.sh", import.meta.url),
      "utf8"
    );
    const line = script
      .split("\n")
      .find((value) =>
        kind === "page"
          ? value.startsWith("curl --noproxy '*'")
          : value.startsWith('code="$(curl --noproxy')
      );
    assert.ok(line);
    const port = server.address().port;
    const command = line
      .replace('--resolve "$host:443:127.0.0.1" ', "")
      .replace(/https:\/\/\$host/g, `http://127.0.0.1:${port}`);
    const result = await new Promise((resolve) => {
      const child = spawn(
        "bash",
        [
          "-c",
          `set -euo pipefail\napi_path=auth/me\n${command}\n${kind === "api" ? '[[ "$code" = 401 ]]' : ""}`
        ],
        {
          stdio: ["ignore", "pipe", "pipe"],
          cwd: root
        }
      );
      let stderr = "";
      child.stderr.on("data", (data) => {
        stderr += data;
      });
      child.on("exit", (status) => resolve({ status, stderr }));
      child.on("error", (error) =>
        resolve({ status: -1, stderr: error.message })
      );
    });
    return { ...result, requests };
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}

for (const kind of ["page", "api"]) {
  test(`${kind}: reload smoke retries a dropped connection and still checks the status`, async () => {
    const result = await runSmokeProbe(kind, "drop-first");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.requests, 2);
  });
  test(`${kind}: reload smoke retries a partially received response`, async () => {
    const result = await runSmokeProbe(kind, "partial-first");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.requests, 2);
  });
  for (const scenario of ["drop-always", "partial-always", "bad-status"]) {
    test(`${kind}: reload smoke rejects ${scenario} within the retry limit`, async () => {
      const result = await runSmokeProbe(kind, scenario);
      assert.notEqual(result.status, 0, result.stderr);
      assert.equal(result.requests, 4);
    });
  }
}

for (const component of ["admin", "web"]) {
  for (const approved of [true, false])
    test(`${component}: publish verified CI bytes without a local build (${approved})`, async () => {
      const result = await run(component, "stable", approved);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.calls, /ssh .*publish-compatible.sh/);
      if (approved) assert.match(result.calls, new RegExp("d{40}"));
      assert.doesNotMatch(result.calls, /forbidden-build/);
      assert.equal(
        result.calls.split("\n").filter((line) => line.startsWith("rsync "))
          .length,
        1
      );
      assert.match(result.calls, /ControlMaster=auto/);
      assert.match(result.calls, /StrictHostKeyChecking=yes/);
      assert.match(result.calls, /--no-o --no-g --timeout=180/);
      assert.ok(result.uploaded.includes("artifact"));
      assert.equal(result.uploadMode, 0o700);
      assert.ok(result.uploaded.includes("candidate.json"));
      assert.ok(result.uploaded.includes("ci-release.json"));
      assert.ok(result.uploaded.includes("publish-compatible.sh"));
      assert.ok(result.uploaded.includes("deploy-metrics.mjs"));
      assert.ok(!result.uploaded.includes("download.zip"));
      assert.match(result.summary, /local \| upload \| success/);
      assert.match(result.summary, /local \| total \| success/);
      if (component === "web") assert.equal(result.license, "font license");
    });
  for (const scenario of [
    "stale",
    "manifest-source",
    "missing",
    "expired",
    "corrupt",
    "main-download",
    "attempt-download",
    "run-download",
    "failure-download",
    "skipped-download",
    "unknown-download",
    "main-upload",
    "attempt-upload"
  ]) {
    test(`${component}: stop before publishing on ${scenario}`, async () => {
      const result = await run(component, scenario);
      assert.notEqual(result.status, 0, result.stdout + result.stderr);
      assert.doesNotMatch(result.calls, /ssh .*publish-compatible.sh/);
      if (!scenario.endsWith("-upload"))
        assert.doesNotMatch(result.calls, /mktemp|tshb-test:/);
      else assert.match(result.calls, /mktemp/);
    });
  }
}

for (const [scenario, phase, status] of [
  ["ssh-failure", "node-check", 1],
  ["upload-failure", "upload", 23],
  ["publish-failure", "remote-publish", 42],
  ["cleanup-failure", "remote-cleanup", 37]
]) {
  test(`transport failure: ${scenario} keeps its exit status and records the failed phase`, async () => {
    const result = await run("admin", scenario);
    assert.equal(result.status, status, result.stdout + result.stderr);
    assert.match(result.summary, new RegExp(`local \\| ${phase} \\| failure`));
    assert.match(result.summary, /local \| total \| failure/);
    assert.match(result.calls, /-O exit tshb-test/);
    if (scenario === "upload-failure") {
      assert.doesNotMatch(result.calls, /publish-compatible.sh|rm -rf/);
    }
  });
}

test("Web checks the API that became active during upload and publishes those staged bytes", async () => {
  const result = await run("web", "api-changed-compatible");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.calls, /rsync .*\ncheck API contract\n/);
  assert.match(
    result.calls,
    new RegExp(`publish-compatible.sh.*${updatedApi}`)
  );
  assert.equal(result.accepted, `${sha}\t${updatedApi}\n`);
  assert.equal(result.calls.match(/^rsync /gm)?.length, 1);
});

test("Web leaves the staged package unpublished when the API changes incompatibly", async () => {
  const result = await run("web", "api-changed-incompatible");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /incompatible API/);
  assert.doesNotMatch(result.calls, /publish-compatible.sh|rm -rf/);
  assert.equal(result.accepted, "");
});

test("a component reuses the CI socket without closing another component's connection", async () => {
  const result = await run("admin", "shared-ssh");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.calls, /-S .*shared-control/);
  assert.doesNotMatch(result.calls, /-O exit/);
});

for (const component of ["web", "admin"]) {
  test(`${component}: a mismatched server Node version stops before staging or uploading`, async () => {
    const result = await run(component, "node-mismatch");
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /server Node must be/);
    assert.match(result.summary, /local \| node-check \| failure/);
    assert.doesNotMatch(result.calls, /mktemp|rsync|publish-compatible.sh/);
  });
}

test("admin: automatic deployment uses the verified package flags", async () => {
  const result = await run("admin", "auto-config");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.calls, /ssh .*publish-compatible.sh/);
});

for (const component of ["web", "admin"]) {
  test(`${component}: unchanged verified inputs skip before remote staging and preserve actual identity`, async () => {
    const result = await run(component, "select-skip");
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /"action":"skip"/);
    assert.match(result.stdout, /remote writes=0/);
    assert.doesNotMatch(
      result.calls,
      /ssh .*mktemp -d|rsync|publish-compatible.sh|rm -rf/
    );
    assert.match(result.summary, /Action: \*\*skip\*\*/);
    assert.match(result.summary, /Actual accepted:/);
  });
  for (const scenario of ["select-missing", "select-input"]) {
    test(`${component}: ${scenario} requires a complete verified publication`, async () => {
      const result = await run(component, scenario);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.calls, /rsync/);
      assert.match(result.calls, /publish-compatible.sh/);
    });
  }
  test(`${component}: a failed live verification cannot be treated as unchanged`, async () => {
    const result = await run(component, "select-failure");
    assert.equal(result.status, 43, result.stdout + result.stderr);
    assert.match(result.stderr, /accepted artifact mismatch/);
    assert.doesNotMatch(
      result.calls,
      /ssh .*mktemp -d|rsync|publish-compatible.sh/
    );
  });
}

test("admin: identical source with changed build settings publishes", async () => {
  const result = await run("admin", "select-config");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /build-config-changed/);
  assert.match(result.calls, /publish-compatible.sh/);
});

for (const component of ["web", "admin"]) {
  for (const scenario of [
    "auto-stale",
    "auto-main-discovery",
    "auto-attempt-discovery",
    "auto-run-discovery",
    "auto-main-download"
  ]) {
    test(`${component}: ${scenario} records superseded before any remote staging`, async () => {
      const result = await run(component, scenario);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /outcome=superseded/);
      assert.doesNotMatch(result.stdout, /✓ .* accepted/);
      assert.doesNotMatch(
        result.calls,
        /ssh .*mktemp -d|rsync|publish-compatible.sh/
      );
      assert.match(result.summary, /Outcome: \*\*superseded\*\*/);
      if (scenario === "auto-stale")
        assert.doesNotMatch(result.calls, /^ssh |\/artifacts/m);
      if (scenario.endsWith("-discovery"))
        assert.doesNotMatch(result.calls, /artifacts\/9\/zip/);
    });
  }
  for (const scenario of [
    "auto-main-upload",
    "auto-attempt-upload",
    "auto-failure-download",
    "auto-unknown-download"
  ]) {
    test(`${component}: ${scenario} stays failed and cannot claim a harmless skip`, async () => {
      const result = await run(component, scenario);
      assert.notEqual(result.status, 0, result.stdout + result.stderr);
      assert.doesNotMatch(result.stdout, /outcome=superseded/);
      assert.doesNotMatch(result.calls, /ssh .*publish-compatible.sh/);
      if (scenario.endsWith("-upload")) {
        assert.match(
          result.stderr,
          /remote stage retained for recovery: \/opt\/tsz-release-stage.ABC123/
        );
        assert.doesNotMatch(result.calls, /ssh .*rm -rf/);
      } else assert.doesNotMatch(result.calls, /ssh .*mktemp -d|rsync/);
    });
  }
}

test("automatic current candidate still publishes normally", async () => {
  const result = await run("admin", "auto-stable");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.calls, /publish-compatible.sh/);
  assert.doesNotMatch(result.stdout, /outcome=superseded/);
});
