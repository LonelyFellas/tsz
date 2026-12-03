import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as prettier from "prettier";
import { ciTestModules } from "./ci-test-modules.mjs";

const workflowUrl = new URL("../.github/workflows/ci.yml", import.meta.url);
const deployWorkflowUrl = new URL(
  "../.github/workflows/deploy-tshb-test.yml",
  import.meta.url
);
const deployCompositionUrl = new URL(
  "../deploy/deploy-composition.sh",
  import.meta.url
);
const setupActionUrl = new URL(
  "../.github/actions/setup-node-pnpm/action.yml",
  import.meta.url
);
const turboUrl = new URL("../turbo.json", import.meta.url);

function extractJobBlocks(source) {
  const jobsIndex = source.indexOf("\njobs:\n");
  assert.notEqual(jobsIndex, -1, "workflow must define jobs");
  const jobsSource = source.slice(jobsIndex + 1);
  const matches = [...jobsSource.matchAll(/^  ([a-z0-9-]+):\s*$/gm)];
  return new Map(
    matches.map((match, index) => [
      match[1],
      jobsSource.slice(
        match.index,
        matches[index + 1]?.index ?? jobsSource.length
      )
    ])
  );
}

async function workflowFixture() {
  const source = await readFile(workflowUrl, "utf8");
  return { source, jobs: extractJobBlocks(source) };
}

test("automatic deployment is restricted to successful main push CI and binds its identity", async () => {
  const source = await readFile(deployWorkflowUrl, "utf8");
  assert.equal(await prettier.check(source, { parser: "yaml" }), true);
  for (const required of [
    "github.event.workflow_run.event == 'push'",
    "github.event.workflow_run.head_branch == 'main'",
    "github.event.workflow_run.conclusion == 'success'",
    "github.event.workflow_run.head_sha",
    "DEPLOY_EXPECTED_CI_RUN_ID",
    "DEPLOY_EXPECTED_CI_RUN_ATTEMPT",
    'DEPLOY_SELECT_COMPONENTS: "1"',
    "StrictHostKeyChecking yes",
    "./deploy/deploy-composition.sh"
  ])
    assert.ok(
      source.includes(required),
      `missing deployment safeguard: ${required}`
    );
});

test("frontend composition rechecks stale candidates around backend API recovery", async () => {
  const source = await readFile(deployCompositionUrl, "utf8");
  assert.match(source, /deploy_candidate_checkpoint before-api-contract/);
  assert.match(source, /deploy_candidate_checkpoint after-api-contract/);
  const waitIndex = source.indexOf("wait-api-contract.mjs --compatible");
  assert.ok(waitIndex > source.indexOf("before-api-contract"));
  assert.ok(source.indexOf("after-api-contract") > waitIndex);
  assert.match(source, /composition_superseded_marker=/);
  assert.match(
    source,
    /failed to persist superseded release composition state/
  );

  const sourceHelpers = await readFile(
    new URL("../deploy/deploy-source.sh", import.meta.url),
    "utf8"
  );
  assert.match(sourceHelpers, /cannot write superseded candidate marker/);
});

test("deployment shares one task-scoped SSH master and always closes it", async () => {
  const source = await readFile(deployWorkflowUrl, "utf8");
  for (const option of [
    "ControlMaster auto",
    "ControlPersist 60",
    "BatchMode yes",
    "ConnectTimeout 10"
  ]) {
    assert.ok(source.includes(option), `missing SSH option: ${option}`);
  }
  assert.match(source, /DEPLOY_SSH_CONTROL_PATH=.*tsz-deploy-control/);
  assert.match(
    source,
    /name: Close deployment SSH connection\n\s+if: \$\{\{ always\(\) \}\}/
  );
  assert.match(source, /ssh -S "\$DEPLOY_SSH_CONTROL_PATH".*-O exit tshb-test/);
});

test("superseded candidates are checked before setup and cannot configure SSH or deploy", async () => {
  const source = await readFile(deployWorkflowUrl, "utf8");
  const gate = source.indexOf("- name: Check deployment candidate");
  assert.ok(gate > source.indexOf("fetch-depth: 0"));
  assert.ok(gate < source.indexOf("- name: Setup Node and pnpm"));
  assert.match(source, /ref: \$\{\{ github.sha \}\}/);
  assert.match(
    source,
    /deploy_candidate_checkpoint before-setup\n\s+\[\[ "\$\(git rev-parse HEAD\)" = "\$DEPLOY_EXPECTED_SHA" \]\]\n\s+echo 'current=true'/
  );
  for (const name of [
    "Setup Node and pnpm",
    "Install contract generator dependencies",
    "Configure SSH",
    "Deploy verified CI packages"
  ]) {
    assert.ok(
      source.includes(
        `- name: ${name}\n        if: steps.candidate.outputs.current == 'true'`
      )
    );
  }
  assert.match(source, /DEPLOY_AUTO_SKIP_STALE: "1"/);
});

test("W01: workflow identity, triggers, permissions and concurrency stay stable", async () => {
  const { source } = await workflowFixture();
  assert.equal(await prettier.check(source, { parser: "yaml" }), true);
  assert.match(source, /^name: CI$/m);
  assert.match(
    source,
    /^  push:\n    branches: \[main\]\n    tags: \["v\*"\]$/m
  );
  assert.match(source, /^  pull_request:$/m);
  // main 的 push 事件偶发不触发 CI 时靠它补跑，否则部署门禁找不到精确 SHA 的运行。
  assert.match(source, /^  workflow_dispatch:$/m);
  assert.match(source, /voice_editor:\n\s+type: boolean/);
  assert.match(source, /^permissions:\n  contents: read$/m);
  assert.match(
    source,
    /group: ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}/
  );
  assert.match(
    source,
    /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/
  );
});

test("deploy packages are built once on matching Linux and published per attempt", async () => {
  const { jobs } = await workflowFixture();
  const quality = jobs.get("quality");
  assert.match(quality, /runs-on: ubuntu-22\.04/);
  assert.match(quality, /startsWith\(github\.ref, 'refs\/tags\/v'\)/);
  assert.match(quality, /release-artifact\.mjs build web/);
  assert.match(quality, /release-artifact\.mjs build admin/);
  assert.match(
    quality,
    /name: tsz-web-\$\{\{ github.sha \}\}-attempt-\$\{\{ github.run_attempt \}\}/
  );
  assert.match(
    quality,
    /name: tsz-admin-\$\{\{ github.sha \}\}-attempt-\$\{\{ github.run_attempt \}\}/
  );
});

test("W02: all test modules run in coverage mode and publish their results", async () => {
  const { jobs } = await workflowFixture();
  const block = jobs.get("unit-coverage");
  assert.ok(block);
  const selected = [...block.matchAll(/^\s+- module: ([a-z0-9-]+)$/gm)].map(
    (match) => match[1]
  );
  assert.deepEqual(
    selected.sort(),
    ciTestModules.map((module) => module.name).sort()
  );
  assert.match(block, /fail-fast: false/);
  assert.match(block, /pnpm ci:test-module/);
  assert.match(block, /\.ci-artifacts\/\$\{\{ matrix\.module \}\}\s+coverage/);
  assert.match(block, /actions\/upload-artifact@v7/);
  // 重跑后各 attempt 的同名产物并存，名字不带 attempt 就分不出新旧。
  assert.match(
    block,
    /name: vitest-blob-\$\{\{ matrix\.module \}\}-attempt-\$\{\{ github\.run_attempt \}\}/
  );
  assert.match(block, /include-hidden-files: true/);
});

test("W03: coverage merge downloads, picks latest attempts, validates and merges every module", async () => {
  const { jobs } = await workflowFixture();
  const block = jobs.get("coverage-merge");
  assert.ok(block);
  assert.match(block, /needs: \[unit-coverage, pr-test-reuse\]/);
  assert.match(block, /always\(\).*![ ]*cancelled\(\)/);
  assert.match(block, /actions\/download-artifact@v8/);
  assert.match(block, /pattern: vitest-blob-\*/);
  // 合并下载会把同一模块多个 attempt 的产物解压进同一目录互相覆盖。
  assert.doesNotMatch(block, /merge-multiple/);
  const collectIndex = block.indexOf("pnpm ci:collect-test-artifacts");
  assert.notEqual(collectIndex, -1);
  assert.ok(collectIndex < block.indexOf("pnpm ci:validate-test-inventories"));
  assert.match(block, /pnpm ci:validate-test-inventories/);
  assert.match(block, /--merge-reports=.*--coverage/);
  assert.match(
    block,
    /- name: Merge coverage report\n        if: github\.event_name != 'pull_request' \|\| github\.base_ref == 'main'/
  );
});

test("W04: verify is a fail-closed stable summary", async () => {
  const { jobs } = await workflowFixture();
  const block = jobs.get("verify");
  assert.ok(block);
  for (const dependency of [
    "quality",
    "tooling-tests",
    "unit-coverage",
    "coverage-merge",
    "pr-test-reuse"
  ]) {
    assert.match(block, new RegExp(dependency));
  }
  assert.match(block, /if: \$\{\{ always\(\) \}\}/);
  assert.match(block, /QUALITY_RESULT/);
  assert.match(block, /COVERAGE_MERGE_RESULT/);
  assert.match(block, /!= "success"/);
});

test("only verified PR tests can replace the main coverage jobs", async () => {
  const { jobs } = await workflowFixture();
  assert.match(
    jobs.get("pr-test-reuse"),
    /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/
  );
  for (const job of ["unit-coverage", "coverage-merge"]) {
    assert.match(
      jobs.get(job),
      /needs\.pr-test-reuse\.outputs\.reuse != 'true'/
    );
  }
  const verify = jobs.get("verify");
  assert.match(
    verify,
    /REUSE_PR_TESTS: \$\{\{ needs\.pr-test-reuse\.outputs\.reuse \}\}/
  );
  assert.match(
    verify,
    /test "\$UNIT_COVERAGE_RESULT" = "\$expected_test_result"/
  );
  assert.match(
    verify,
    /test "\$COVERAGE_MERGE_RESULT" = "\$expected_test_result"/
  );
});

test("pinned API compatibility runs before other tooling checks without deployment credentials", async () => {
  const { source, jobs } = await workflowFixture();
  const tooling = jobs.get("tooling-tests");
  const preflight = tooling.indexOf("- name: Check pinned API compatibility");
  assert.ok(preflight > tooling.indexOf("- name: Install"));
  assert.ok(preflight < tooling.indexOf("- name: Check Node runtime"));
  assert.match(
    tooling,
    /ci-metrics\.mjs run api-preflight --\s+pnpm ci:api-preflight/
  );
  assert.doesNotMatch(source, /secrets\.TSHB_TEST_|pull_request_target/);
  const deploy = await readFile(deployWorkflowUrl, "utf8");
  const composition = await readFile(
    new URL("../deploy/deploy-composition.sh", import.meta.url),
    "utf8"
  );
  const compositionManifest = await readFile(
    new URL("../deploy/release-composition.mjs", import.meta.url),
    "utf8"
  );
  assert.match(deploy, /\.\/deploy\/deploy-composition\.sh/);
  assert.match(deploy, /frontend-release-composition-/);
  assert.match(composition, /release-state\.mjs/);
  assert.match(composition, /release-composition\.mjs/);
  assert.match(compositionManifest, /buildReleaseComposition/);
  assert.doesNotMatch(deploy, /preflight-api-contract/);
});

test("W06: commitlint remains pull-request only", async () => {
  const { jobs } = await workflowFixture();
  const block = jobs.get("commitlint");
  assert.ok(block);
  assert.match(block, /if: github\.event_name == 'pull_request'/);
  assert.match(block, /pnpm commitlint/);
});

test("W07: pnpm cache is explicit, content-addressed and store-only", async () => {
  const source = await readFile(setupActionUrl, "utf8");
  assert.equal(await prettier.check(source, { parser: "yaml" }), true);
  assert.match(source, /pnpm\/action-setup@v6/);
  assert.match(source, /actions\/setup-node@v7/);
  assert.match(source, /actions\/cache\/restore@v6/);
  for (const fingerprint of [
    "runner.os",
    "runner.arch",
    "hashFiles('.nvmrc')",
    "hashFiles('package.json')",
    "hashFiles('pnpm-lock.yaml')"
  ]) {
    assert.ok(source.includes(fingerprint), `missing pnpm key: ${fingerprint}`);
  }
  assert.match(source, /pnpm store path --silent/);
  assert.match(source, /continue-on-error: true/);
  assert.match(source, /steps\.cache\.outcome == 'failure'/);
  assert.match(source, /npm_config_store_dir/);
  assert.match(source, /RUNNER_TEMP/);
  assert.match(source, /restore-outcome/);
  assert.ok(
    source.indexOf("Isolate failed pnpm restore") <
      source.indexOf("Record pnpm cache")
  );
  assert.doesNotMatch(source, /node_modules/);
  assert.doesNotMatch(source, /actions\/cache\/save@/);
});

test("W08: Turbo cache restores everywhere but saves only from trusted main", async () => {
  const { jobs } = await workflowFixture();
  const quality = jobs.get("quality");
  assert.match(quality, /\.\/\.github\/actions\/setup-node-pnpm/);
  assert.match(quality, /actions\/cache\/restore@v6/);
  assert.match(quality, /actions\/cache\/save@v6/);
  assert.match(quality, /turbo-v2-/);
  assert.match(quality, /runner\.os/);
  assert.match(quality, /runner\.arch/);
  assert.match(quality, /hashFiles\('\.nvmrc'\)/);
  assert.match(quality, /hashFiles\('package\.json'\)/);
  assert.match(quality, /hashFiles\('pnpm-lock\.yaml'\)/);
  assert.match(quality, /steps\.turbo-cache\.outcome == 'failure'/);
  assert.match(quality, /rmSync\("\.turbo"/);
  assert.ok(
    quality.indexOf("Reset incomplete turbo restore") <
      quality.indexOf("- name: Lint")
  );
  assert.doesNotMatch(quality, /restore-keys:\s*\|\s*\n\s+turbo-\s*$/m);
});

test("W10: only trusted successful main pushes can write caches", async () => {
  const { source } = await workflowFixture();
  const saveIndexes = [
    ...source.matchAll(/uses: actions\/cache\/save@v6/g)
  ].map((match) => match.index);
  assert.equal(saveIndexes.length, 2);
  for (const index of saveIndexes) {
    const context = source.slice(Math.max(0, index - 500), index);
    for (const guard of [
      "success()",
      "github.event_name == 'push'",
      "github.ref == 'refs/heads/main'",
      "github.repository == 'LonelyFellas/tsz'",
      "outcome == 'success'"
    ]) {
      assert.ok(context.includes(guard), `cache save missing guard: ${guard}`);
    }
  }
  assert.doesNotMatch(source, /uses: actions\/cache@v6/);
});

test("W11: cache outcomes never skip quality or coverage gates", async () => {
  const { jobs } = await workflowFixture();
  const requiredSteps = [
    ["quality", ["Lint", "Typecheck", "Format check", "Build"]],
    ["tooling-tests", ["Check pinned API compatibility"]],
    ["unit-coverage", ["Run test module"]],
    [
      "coverage-merge",
      ["Verify every test file ran exactly once", "Merge coverage report"]
    ]
  ];
  for (const [jobName, stepNames] of requiredSteps) {
    const block = jobs.get(jobName);
    for (const stepName of stepNames) {
      const marker = `- name: ${stepName}`;
      const start = block.indexOf(marker);
      assert.notEqual(start, -1, `${jobName} missing ${stepName}`);
      const end = block.indexOf("\n      - name:", start + marker.length);
      const step = block.slice(start, end === -1 ? block.length : end);
      assert.doesNotMatch(step, /cache-hit/);
      assert.doesNotMatch(step, /continue-on-error/);
    }
  }
});

test("W12: workflow exposes phase, cache and artifact metrics", async () => {
  const { source, jobs } = await workflowFixture();
  const setupAction = await readFile(setupActionUrl, "utf8");
  assert.match(source, /node scripts\/ci-metrics\.mjs run/);
  assert.match(`${source}\n${setupAction}`, /ci-metrics\.mjs"? cache/);
  assert.match(source, /node scripts\/ci-metrics\.mjs artifact/);
  const unitCoverage = jobs.get("unit-coverage");
  assert.ok(
    unitCoverage.indexOf("Measure coverage module artifact") <
      unitCoverage.indexOf("Upload blob and actual-run inventory")
  );
});

test("C01: Turbo hashes build environment without caching tests", async () => {
  const turbo = JSON.parse(await readFile(turboUrl, "utf8"));
  assert.deepEqual(turbo.tasks.build.env, [
    "BACKEND_API_URL",
    "NEXT_PUBLIC_*",
    "VITE_*"
  ]);
  assert.equal(turbo.tasks.test, undefined);
});

test("S01: Phase 0/1 contains no promotion, remote cache or privileged trigger", async () => {
  const { source } = await workflowFixture();
  for (const forbidden of [
    "pull_request_target",
    "workflow_run",
    "TURBO_TOKEN",
    "TURBO_TEAM",
    "run-id:",
    "github-token:"
  ]) {
    assert.ok(
      !source.includes(forbidden),
      `forbidden CI capability: ${forbidden}`
    );
  }
});
