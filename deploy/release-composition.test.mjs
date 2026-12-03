import assert from "node:assert/strict";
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
import test from "node:test";
import {
  buildReleaseComposition,
  recoveryPlan,
  validateReleaseComposition
} from "./release-composition.mjs";
import {
  createReleaseState,
  transitionReleaseState
} from "./release-state.mjs";

const SHA = "a".repeat(40);
const API_SHA = "b".repeat(40);

test("Admin and the composition record use the API verified after Web upload", async () => {
  const root = await mkdtemp(join(tmpdir(), "tsz-composition-api-"));
  const deploy = join(root, "deploy");
  const stateFile = join(root, "state.json");
  const updatedApi = "c".repeat(40);
  try {
    await mkdir(deploy);
    for (const file of [
      "deploy-composition.sh",
      "deploy-metrics.mjs",
      "release-composition.mjs",
      "release-state.mjs"
    ]) {
      await copyFile(new URL(file, import.meta.url), join(deploy, file));
    }
    await writeFile(
      join(deploy, "deploy-source.sh"),
      "deploy_candidate_checkpoint() { :; }\n"
    );
    await writeFile(
      join(deploy, "deploy-transport.sh"),
      `deploy_transport_init() { :; }
      deploy_transport_cleanup() { :; }
      deploy_ssh() { printf '%s\\n' "$2" >> "$DEPLOY_COMPOSITION_STATE.ssh"; cat >/dev/null; }`
    );
    await writeFile(
      join(deploy, "wait-api-contract.mjs"),
      `import { existsSync } from "node:fs";
      console.log(existsSync(process.env.DEPLOY_COMPOSITION_STATE + ".web-result")
        ? "${updatedApi}" : "${API_SHA}");`
    );
    await writeFile(
      join(deploy, "deploy-web.sh"),
      `#!/bin/bash
      set -e
      [[ "$DEPLOY_EXPECTED_API_SHA" = "${API_SHA}" ]]
      printf '%s\\t%s\\n' "${SHA}" "${updatedApi}" > "$DEPLOY_COMPONENT_RESULT_MARKER"`,
      { mode: 0o755 }
    );
    await writeFile(
      join(deploy, "deploy-admin.sh"),
      `#!/bin/bash
      set -e
      [[ "$DEPLOY_EXPECTED_API_SHA" = "${updatedApi}" ]]
      printf '%s\\n' "${SHA}" > "$DEPLOY_COMPONENT_RESULT_MARKER"`,
      { mode: 0o755 }
    );
    const result = spawnSync("bash", [join(deploy, "deploy-composition.sh")], {
      env: {
        ...process.env,
        GITHUB_STEP_SUMMARY: "",
        DEPLOY_COMPOSITION_STATE: stateFile,
        DEPLOY_EXPECTED_SHA: SHA,
        DEPLOY_EXPECTED_CI_RUN_ID: "10",
        DEPLOY_EXPECTED_CI_RUN_ATTEMPT: "1"
      },
      encoding: "utf8"
    });
    assert.equal(result.status, 0, result.stderr);
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    assert.equal(state.state, "accepted");
    assert.equal(state.api.git_sha, updatedApi);
    assert.match(
      await readFile(stateFile + ".ssh", "utf8"),
      new RegExp(`'web-accepted'.*'${updatedApi}'`)
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function manifest(component) {
  return {
    component,
    source: { repository: "LonelyFellas/tsz", git_sha: SHA },
    ci: { run_id: 10 },
    artifact: { sha256: "c".repeat(64) },
    accepted_at: "2026-11-20T00:00:00.000Z"
  };
}

test("builds a partial composition while Web is accepted", () => {
  const result = buildReleaseComposition({
    state: "web-accepted",
    candidateSha: SHA,
    runId: 10,
    attempt: 1,
    apiSha: API_SHA,
    web: manifest("web"),
    admin: null
  });
  assert.equal(result.state, "web-accepted");
  assert.equal(result.components.web.git_sha, SHA);
  assert.equal(result.components.admin, null);
});

test("requires both components for an accepted composition", () => {
  assert.throws(() =>
    buildReleaseComposition({
      state: "accepted",
      candidateSha: SHA,
      runId: 10,
      attempt: 1,
      apiSha: API_SHA,
      web: manifest("web"),
      admin: null
    })
  );
});

test("recovery drill resumes after Web accepted and Admin failure", () => {
  const partial = buildReleaseComposition({
    state: "web-accepted",
    candidateSha: SHA,
    runId: 10,
    attempt: 1,
    apiSha: API_SHA,
    web: manifest("web"),
    admin: null
  });
  validateReleaseComposition(partial);
  assert.deepEqual(recoveryPlan(partial), {
    action: "resume",
    resume_from: "web-accepted",
    skip_components: ["web"],
    publish_components: ["admin"],
    api_sha: API_SHA
  });

  let resumed = createReleaseState({
    release_id: "recovery-1",
    candidate_sha: SHA,
    ci_run_id: 10,
    ci_run_attempt: 1
  });
  resumed = transitionReleaseState(resumed, "dependencies-ready");
  resumed = transitionReleaseState(resumed, "contract-compatible", {
    api_sha: API_SHA
  });
  resumed = transitionReleaseState(resumed, "web-deploying", {
    component: "web"
  });
  resumed = transitionReleaseState(resumed, "web-accepted", {
    component: "web",
    component_sha: SHA
  });
  resumed = transitionReleaseState(resumed, "admin-deploying", {
    component: "admin"
  });
  resumed = transitionReleaseState(resumed, "accepted", {
    component: "admin",
    component_sha: SHA
  });
  assert.equal(resumed.state, "accepted");
});
