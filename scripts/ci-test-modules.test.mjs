import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  ciTestModules,
  buildModuleVitestArgs,
  collectModuleArtifacts,
  validateInventoryFiles,
  validateInventorySet,
  validateModuleManifest,
  vitestProjectNames
} from "./ci-test-modules.mjs";
import CiTestInventoryReporter, {
  createInventoryDocument,
  timingSummary
} from "./ci-test-inventory-reporter.mjs";
import {
  coverageCollectionConfig,
  fullCoverageConfig,
  shardCoverageConfig,
  vitestProjects
} from "../vitest.shared-config.ts";

function cloneModules() {
  return structuredClone(ciTestModules);
}

function inventoryFixture() {
  const files = [
    { projectName: "shared", file: "/repo/packages/shared/src/a.test.ts" },
    { projectName: "ui", file: "/repo/packages/ui/src/a.test.ts" },
    {
      projectName: "api-client",
      file: "/repo/packages/api-client/src/a.test.ts"
    },
    {
      projectName: "voice-editor",
      file: "/repo/packages/voice-editor/src/a.test.ts"
    },
    { projectName: "web", file: "/repo/apps/web/src/a.test.ts" }
  ];
  const byModule = {
    packages: files.slice(0, 4),
    web: files.slice(4)
  };
  const documents = ciTestModules.map((module) => ({
    module: module.name,
    projects: module.projects,
    tests: byModule[module.name].map((entry) => ({
      projectName: entry.projectName,
      filepath: entry.file.slice("/repo/".length)
    }))
  }));
  return { files, documents };
}

test("M01: module manifest covers the Web and shared Vitest projects", () => {
  assert.equal(validateModuleManifest(), ciTestModules);
  assert.deepEqual(vitestProjectNames, [
    "shared",
    "ui",
    "api-client",
    "voice-editor",
    "web"
  ]);
  assert.equal(ciTestModules.length, 2);
});

test("M03: duplicate projects and unknown modules fail closed", () => {
  const duplicateProject = cloneModules();
  duplicateProject
    .find((module) => module.name === "packages")
    .projects.push("web");
  assert.throws(
    () => validateModuleManifest(duplicateProject),
    /web must be covered 1 time\(s\), received 2/
  );

  const unknownModule = cloneModules();
  unknownModule[0].name = "unknown";
  assert.throws(
    () => validateModuleManifest(unknownModule),
    /module manifest must contain exactly/
  );
});

test("M04: artifact and output names are unique and path-safe", () => {
  assert.equal(
    new Set(ciTestModules.map((module) => module.artifact)).size,
    ciTestModules.length
  );
  const modules = cloneModules();
  modules[0].artifact = "../unsafe";
  assert.throws(
    () => validateModuleManifest(modules),
    /artifact name must be a safe lowercase name/
  );
});

test("M05: module arguments retain Web and shared path selection", () => {
  for (const module of ciTestModules) {
    const args = buildModuleVitestArgs(module.name, "artifacts", "/repo");
    assert.ok(args.includes("--reporter=default"));
    assert.deepEqual(
      args.filter((argument) => argument.startsWith("--maxWorkers=")),
      ["--maxWorkers=2"]
    );
  }
  const args = buildModuleVitestArgs("web", "artifacts", "/repo");
  assert.ok(args.includes("--coverage"));
  assert.ok(args.includes("--maxWorkers=2"));
  assert.ok(args.includes("/repo/apps/web"));
  assert.ok(!args.some((argument) => argument.startsWith("--project=")));
  assert.ok(!args.some((arg) => arg.startsWith("--shard=")));
  assert.ok(args.includes("--reporter=blob"));
  assert.ok(
    args.includes("--reporter=./scripts/ci-test-inventory-reporter.mjs")
  );
  assert.ok(
    args.includes(
      "--outputFile.blob=/repo/artifacts/.vitest-reports/web.blob.json"
    )
  );
});

test("PR mode keeps the same tests, workers and reporters without coverage", () => {
  for (const module of ciTestModules) {
    const coverageArgs = buildModuleVitestArgs(
      module.name,
      "artifacts",
      "/repo"
    );
    const testArgs = buildModuleVitestArgs(module.name, "artifacts", "/repo", {
      coverage: false
    });
    assert.deepEqual(
      testArgs,
      coverageArgs.filter((argument) => argument !== "--coverage")
    );
  }
});

test("M06: full and shard configs share collection policy", () => {
  assert.deepEqual(vitestProjects, [
    "packages/shared",
    "packages/ui",
    "packages/api-client",
    "packages/voice-editor",
    "apps/web"
  ]);
  assert.equal(fullCoverageConfig.provider, coverageCollectionConfig.provider);
  assert.deepEqual(
    fullCoverageConfig.include,
    coverageCollectionConfig.include
  );
  assert.deepEqual(
    fullCoverageConfig.exclude,
    coverageCollectionConfig.exclude
  );
  assert.deepEqual(
    shardCoverageConfig.include,
    coverageCollectionConfig.include
  );
  assert.deepEqual(
    shardCoverageConfig.exclude,
    coverageCollectionConfig.exclude
  );
  assert.deepEqual(shardCoverageConfig.reporter, []);
  assert.equal(shardCoverageConfig.thresholds, undefined);
  // 两套配置都不设百分比门槛：覆盖率报告用来找盲区，测试是否够由 review 判断。
  assert.equal(fullCoverageConfig.thresholds, undefined);
  // full 出报告、shard 只收集数据，这个差异仍要守住。
  assert.deepEqual(fullCoverageConfig.reporter, ["text", "html"]);
});

test("M07: reporter inventory comes from actual TestModule values", () => {
  const document = createInventoryDocument(
    [
      {
        project: { name: "web" },
        moduleId: "/repo/apps/web/src/example.test.ts",
        diagnostic: () => ({
          duration: 25,
          collectDuration: 6,
          setupDuration: 3,
          prepareDuration: 2,
          environmentSetupDuration: 4
        }),
        state: () => "passed"
      }
    ],
    "web",
    "/repo"
  );
  assert.deepEqual(document, {
    module: "web",
    projects: ["web"],
    tests: [
      {
        projectName: "web",
        filepath: "apps/web/src/example.test.ts"
      }
    ],
    timings: [
      {
        projectName: "web",
        filepath: "apps/web/src/example.test.ts",
        duration_ms: 40,
        test_duration_ms: 25,
        status: "passed"
      }
    ]
  });
});

test("missing timing diagnostics remain unknown without changing the executed inventory", () => {
  const document = createInventoryDocument(
    [
      {
        project: { name: "web" },
        moduleId: "/repo/apps/web/src/new.test.ts"
      }
    ],
    "web",
    "/repo"
  );
  assert.equal(document.tests.length, 1);
  assert.equal(document.timings[0].duration_ms, null);
  assert.equal(document.timings[0].test_duration_ms, null);
  assert.match(timingSummary(document), /0 files recorded, 1 unknown/);
  const invalid = createInventoryDocument(
    [
      {
        project: { name: "web" },
        moduleId: "/repo/apps/web/src/new.test.ts",
        diagnostic: () => ({ duration: NaN })
      }
    ],
    "web",
    "/repo"
  );
  assert.equal(invalid.timings[0].duration_ms, null);
});

test("Vitest's zero-filled or unfinished diagnostics are unknown while measured failures remain recorded", () => {
  const measured = {
    duration: 25,
    collectDuration: 6,
    setupDuration: 3,
    prepareDuration: 2,
    environmentSetupDuration: 4
  };
  const empty = Object.fromEntries(
    Object.keys(measured).map((key) => [key, 0])
  );
  const create = (status, diagnostic) =>
    createInventoryDocument(
      [
        {
          project: { name: "web" },
          moduleId: "/repo/apps/web/src/example.test.ts",
          diagnostic: () => diagnostic,
          state: () => status
        }
      ],
      "web",
      "/repo"
    );
  for (const [status, diagnostic] of [
    ["queued", empty],
    ["pending", empty],
    ["passed", empty],
    ["pending", measured]
  ]) {
    const document = create(status, diagnostic);
    assert.equal(document.tests.length, 1);
    assert.equal(document.timings[0].status, status);
    assert.equal(document.timings[0].duration_ms, null);
    assert.equal(document.timings[0].test_duration_ms, null);
    assert.match(timingSummary(document), /0 files recorded, 1 unknown/);
  }
  const failed = create("failed", measured);
  assert.equal(failed.timings[0].status, "failed");
  assert.equal(failed.timings[0].duration_ms, 40);
  assert.equal(failed.timings[0].test_duration_ms, 25);
});

test("an unwritable timing summary still preserves the required actual-run inventory", async () => {
  const root = await mkdtemp(join(tmpdir(), "tsz-ci-timing-summary-"));
  const keys = [
    "CI_TEST_MODULE",
    "CI_TEST_INVENTORY_FILE",
    "GITHUB_STEP_SUMMARY"
  ];
  const previous = Object.fromEntries(
    keys.map((key) => [key, process.env[key]])
  );
  try {
    process.env.CI_TEST_MODULE = "web";
    process.env.CI_TEST_INVENTORY_FILE = join(root, "inventory.json");
    process.env.GITHUB_STEP_SUMMARY = root;
    await new CiTestInventoryReporter().onTestRunEnd([
      {
        project: { name: "web" },
        moduleId: join(process.cwd(), "apps/web/src/new.test.ts")
      }
    ]);
    const document = JSON.parse(
      await readFile(process.env.CI_TEST_INVENTORY_FILE, "utf8")
    );
    assert.equal(document.tests.length, 1);
    assert.equal(document.timings[0].duration_ms, null);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await rm(root, { recursive: true, force: true });
  }
});

test("M08: full and module inventories must be an exact tuple partition", () => {
  const { files, documents } = inventoryFixture();
  assert.equal(validateInventorySet(files, documents, "/repo").length, 5);

  const missing = structuredClone(documents);
  missing[0].tests.pop();
  assert.throws(
    () => validateInventorySet(files, missing, "/repo"),
    /inventory mismatch; missing=/
  );

  const duplicate = structuredClone(documents);
  duplicate[0].tests.push(duplicate[0].tests[0]);
  assert.throws(
    () => validateInventorySet(files, duplicate, "/repo"),
    /duplicate inventory tuple/
  );
});

test("M09: inventory and blob files reject missing or extra artifacts", async () => {
  const root = await mkdtemp(join(tmpdir(), "tsz-ci-inventory-"));
  const inventoryDirectory = join(root, "inventories");
  const reportDirectory = join(root, "reports");
  const fullInventoryPath = join(root, "full.json");
  const { files, documents } = inventoryFixture();
  try {
    await mkdir(inventoryDirectory);
    await mkdir(reportDirectory);
    await writeFile(fullInventoryPath, JSON.stringify(files));
    await Promise.all(
      documents.map((document) =>
        writeFile(
          join(inventoryDirectory, `${document.module}.inventory.json`),
          JSON.stringify(document)
        )
      )
    );
    await Promise.all(
      ciTestModules.map((module) =>
        writeFile(join(reportDirectory, module.blobFile), "{}")
      )
    );
    assert.equal(
      (
        await validateInventoryFiles(
          fullInventoryPath,
          inventoryDirectory,
          reportDirectory,
          "/repo"
        )
      ).length,
      5
    );
    await writeFile(join(inventoryDirectory, "unexpected.json"), "{}");
    await assert.rejects(
      validateInventoryFiles(
        fullInventoryPath,
        inventoryDirectory,
        reportDirectory,
        "/repo"
      ),
      /inventory files mismatch/
    );
    await rm(join(inventoryDirectory, "unexpected.json"));
    await rm(join(reportDirectory, "web.blob.json"));
    await assert.rejects(
      validateInventoryFiles(
        fullInventoryPath,
        inventoryDirectory,
        reportDirectory,
        "/repo"
      ),
      /blob files mismatch/
    );
    await writeFile(join(reportDirectory, "web.blob.json"), "{}");
    await writeFile(join(reportDirectory, "unexpected.blob.json"), "{}");
    await assert.rejects(
      validateInventoryFiles(
        fullInventoryPath,
        inventoryDirectory,
        reportDirectory,
        "/repo"
      ),
      /blob files mismatch/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("M10: each module merges its latest attempt artifact and fails closed", async () => {
  const root = await mkdtemp(join(tmpdir(), "tsz-ci-artifacts-"));
  const downloadDirectory = join(root, "downloads");
  const writeArtifact = async (module, attempt) => {
    const artifactDirectory = join(
      downloadDirectory,
      `${module.artifact}-attempt-${attempt}`
    );
    await mkdir(join(artifactDirectory, ".vitest-reports"), {
      recursive: true
    });
    await mkdir(join(artifactDirectory, ".ci-inventories"), {
      recursive: true
    });
    await writeFile(
      join(artifactDirectory, ".vitest-reports", module.blobFile),
      `attempt-${attempt}`
    );
    await writeFile(
      join(artifactDirectory, ".ci-inventories", module.inventoryFile),
      `attempt-${attempt}`
    );
  };
  try {
    await Promise.all(ciTestModules.map((module) => writeArtifact(module, 1)));
    const packages = ciTestModules.find((module) => module.name === "packages");
    // 按数值比较，attempt 10 要胜过 9。
    await writeArtifact(packages, 10);
    await writeArtifact(packages, 9);
    // 旧 attempt 独有的文件不能混进来：只拷最新一份，而不是按顺序全拷一遍。
    await writeFile(
      join(
        downloadDirectory,
        "vitest-blob-packages-attempt-9",
        ".vitest-reports",
        "stale.blob.json"
      ),
      "attempt-9"
    );

    const outputDirectory = join(root, "output");
    await collectModuleArtifacts(downloadDirectory, outputDirectory);
    const readOutput = (...segments) =>
      readFile(join(outputDirectory, ...segments), "utf8");
    assert.equal(
      await readOutput(".vitest-reports", "packages.blob.json"),
      "attempt-10"
    );
    assert.equal(
      await readOutput(".ci-inventories", "packages.inventory.json"),
      "attempt-10"
    );
    await assert.rejects(readOutput(".vitest-reports", "stale.blob.json"), {
      code: "ENOENT"
    });
    // 只重跑失败任务时，没重跑的模块沿用之前 attempt 的产物。
    assert.equal(
      await readOutput(".vitest-reports", "web.blob.json"),
      "attempt-1"
    );

    await mkdir(join(downloadDirectory, "vitest-blob-packages"));
    await assert.rejects(
      collectModuleArtifacts(downloadDirectory, join(root, "unexpected")),
      /unexpected coverage artifact: vitest-blob-packages$/
    );
    await rm(join(downloadDirectory, "vitest-blob-packages"), {
      recursive: true
    });

    await rm(join(downloadDirectory, "vitest-blob-web-attempt-1"), {
      recursive: true
    });
    await assert.rejects(
      collectModuleArtifacts(downloadDirectory, join(root, "missing")),
      /missing coverage artifacts: web$/
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
