import {
  cp,
  mkdir,
  writeFile,
  readFile,
  readlink,
  access,
  rm,
  utimes
} from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createCandidateManifest, digestDirectory } from "../provenance.mjs";
import { remoteMetrics } from "../deploy-metrics.mjs";
const file = (p) => readFile(p, "utf8");
async function stage(component, id, withImageRuntime = true) {
  const dir = `/opt/stage-${id}`;
  const artifact = `${dir}/artifact`;
  await mkdir(artifact, { recursive: true });
  for (const name of [
    "publish-release.sh",
    "releases.mjs",
    "provenance.mjs",
    "install-nginx-local.sh",
    "deploy-metrics.sh",
    "deploy-metrics.mjs",
    "nginx",
    "systemd"
  ])
    await cp(`/repo/deploy/${name}`, `${dir}/${name}`, { recursive: true });
  // 测试证书不需要 DH 配置，线上配置的其他指令保持原样。
  const config = `${dir}/nginx/tshb-test-domains.conf`;
  await writeFile(
    config,
    (await file(config)).replace(/^.*ssl_dhparam.*\n/gm, "")
  );
  await writeFile(`${dir}/release-id`, id);
  await writeFile(
    `${artifact}/version.json`,
    JSON.stringify({ release_id: id })
  );
  if (component === "admin") {
    await mkdir(`${artifact}/assets`);
    await writeFile(`${artifact}/index.html`, id);
    await writeFile(`${artifact}/assets/${id}.js`, id);
  } else {
    await mkdir(`${artifact}/apps/web/.next/static`, { recursive: true });
    await writeFile(`${artifact}/apps/web/.next/static/${id}.js`, id);
    await writeFile(
      `${artifact}/apps/web/server.js`,
      `require('http').createServer((req,res)=>res.end('${id}')).listen(Number(process.env.PORT),'127.0.0.1')`
    );
    if (withImageRuntime) {
      // HTTP fixture 复用挂载仓库中的真实 Next/Sharp，不复制整份依赖。
      const runtime = `${artifact}/apps/web/node_modules/next/dist/server/image-optimizer`;
      await mkdir(runtime, { recursive: true });
      await writeFile(
        `${runtime}/transform.js`,
        `module.exports = require('/repo/apps/web/node_modules/next/dist/server/image-optimizer/transform.js');`
      );
    }
  }
  await createCandidateManifest({
    component,
    repository: "LonelyFellas/tsz",
    gitSha: "a".repeat(40),
    gitTree: "b".repeat(40),
    ciRunId: 1,
    ciRunUrl: "https://github.com/LonelyFellas/tsz/actions/runs/1",
    artifactRoot: artifact,
    artifactPath: `/opt/tsz-releases/${component}/current`,
    outputPath: `${dir}/candidate.json`
  });
  return dir;
}
function publish(dir, component, success) {
  const result = spawnSync(
    "bash",
    [`${dir}/publish-release.sh`, dir, component],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        http_proxy: "http://127.0.0.1:9",
        https_proxy: "http://127.0.0.1:9",
        ALL_PROXY: "http://127.0.0.1:9",
        NO_PROXY: "",
        no_proxy: ""
      }
    }
  );
  assert.equal(result.status === 0, success, result.stdout + result.stderr);
  const metrics = remoteMetrics(result.stderr, component);
  const total = metrics.find((record) => record.phase === "total");
  assert.equal(total?.status, success ? "success" : "failure", result.stderr);
  const available = metrics.find(
    (record) => record.phase === "verified-available"
  );
  assert.equal(Boolean(available), success, result.stderr);
  if (success) assert.ok(available.duration_ms <= total.duration_ms);
  return result;
}
const ipConfig = await file("/etc/nginx/conf.d/zentao-ip.conf");
// nginx -t and the reload command can succeed even though the master cannot
// bind a newly introduced listener. The old worker still serves the legacy
// HTTPS routes, including version.json from the newly pointed symlink.
const occupied = spawn(process.execPath, [
  "-e",
  "require('http').createServer((req,res)=>res.writeHead(401).end()).listen(18382,'127.0.0.1',()=>console.log('ready'))"
]);
try {
  await once(occupied.stdout, "data");
  await stage("admin", "occupied-api-loopback");
  const blocked = publish("/opt/stage-occupied-api-loopback", "admin", false);
  assert.ok(
    remoteMetrics(blocked.stderr, "admin").some(
      (record) => record.phase === "smoke" && record.status === "failure"
    )
  );
  assert.equal(
    await readlink("/opt/tsz-releases/admin/current"),
    "/opt/tsz-releases/admin/releases/legacy"
  );
  assert.equal(
    await file("/opt/tsz-releases/admin/current/index.html"),
    "legacy"
  );
  assert.match(
    await file("/var/log/nginx/error.log"),
    /bind\(\) to 127\.0\.0\.1:18382 failed/
  );
  await assert.rejects(access("/opt/tsz-deploy-manifests/admin.json"), {
    code: "ENOENT"
  });
} finally {
  const exited = once(occupied, "exit");
  occupied.kill();
  await exited;
}
await stage("admin", "A");
publish("/opt/stage-A", "admin", true);
assert.match(await readlink("/opt/tsz-releases/admin/current"), /\/A$/);
for (const port of [80, 8081]) {
  for (const host of ["unknown.invalid", "47.121.142.19"]) {
    for (const path of [
      "/",
      "/login",
      "/api/v1/auth/me",
      "/api/v1/admin/profile"
    ]) {
      const response = spawnSync(
        "curl",
        [
          "--noproxy",
          "*",
          "-sS",
          "-m",
          "3",
          "-o",
          "/dev/null",
          "-w",
          "%{http_code}",
          "-H",
          `Host: ${host}`,
          `http://127.0.0.1:${port}${path}`
        ],
        { encoding: "utf8" }
      );
      assert.equal(response.status, 0, response.stderr);
      assert.equal(
        response.stdout,
        "404",
        `${host}:${port}${path} must reject HTTP`
      );
    }
  }
}
assert.equal(
  await file("/opt/tsz-releases/admin/assets/legacy.css"),
  "old-css"
);
await stage("admin", "tampered");
await writeFile("/opt/stage-tampered/artifact/index.html", "wrong");
publish("/opt/stage-tampered", "admin", false);
assert.match(await readlink("/opt/tsz-releases/admin/current"), /\/A$/);
const accepted = await file("/opt/tsz-deploy-manifests/admin.json");
await stage("admin", "bad-config");
await writeFile(
  "/opt/stage-bad-config/nginx/tshb-test.conf",
  "not_a_directive;\n"
);
publish("/opt/stage-bad-config", "admin", false);
assert.match(await readlink("/opt/tsz-releases/admin/current"), /\/A$/);
assert.equal(await file("/opt/tsz-deploy-manifests/admin.json"), accepted);
await writeFile("/opt/tsz-frontend-transaction", "interrupted transaction");
publish("/opt/stage-tampered", "admin", false);
assert.match(await readlink("/opt/tsz-releases/admin/current"), /\/A$/);
await rm("/opt/tsz-frontend-transaction");

await stage("admin", "B");
await writeFile("/tmp/fail-api", "fail");
const failedSmoke = publish("/opt/stage-B", "admin", false);
assert.ok(
  remoteMetrics(failedSmoke.stderr, "admin").some(
    (record) => record.phase === "smoke" && record.status === "failure"
  )
);
assert.ok(
  remoteMetrics(failedSmoke.stderr, "admin").some(
    (record) => record.phase === "rollback" && record.status === "success"
  )
);
assert.match(await readlink("/opt/tsz-releases/admin/current"), /\/A$/);
assert.equal(await file("/opt/tsz-deploy-manifests/admin.json"), accepted);
await assert.rejects(access("/opt/tsz-frontend-transaction"));
await rm("/tmp/fail-api");

// Verify the deployed Nginx protocol and retained assets without a browser.
await stage("admin", "B2");
publish("/opt/stage-B2", "admin", true);
function adminHttps(path, protocol = "--http2") {
  const response = spawnSync(
    "curl",
    [
      "--noproxy",
      "*",
      "-sS",
      "-m",
      "5",
      protocol,
      "--resolve",
      "admin-test.tianshengzhi.com:443:127.0.0.1",
      "-D",
      "-",
      "-w",
      "\nSTATUS=%{http_code} VERSION=%{http_version}\n",
      `https://admin-test.tianshengzhi.com${path}`
    ],
    { encoding: "utf8" }
  );
  assert.equal(response.status, 0, response.stderr);
  return response.stdout;
}
for (const [protocol, version] of [
  ["--http2", "2"],
  ["--http1.1", "1.1"]
]) {
  const response = adminHttps("/version.json", protocol);
  assert.match(
    response,
    new RegExp(`STATUS=200 VERSION=${version.replace(".", "\\.")}\\s*$`)
  );
  assert.match(response, /cache-control:\s*no-store/i);
  assert.match(response, /"release_id"\s*:\s*"B2"/);
}
for (const name of ["A.js", "B2.js"]) {
  const response = adminHttps(`/assets/${name}`);
  assert.match(response, /STATUS=200 VERSION=2\s*$/);
  assert.match(response, /cache-control:[^\r\n]*immutable/i);
}
const missingAsset = adminHttps("/assets/missing.js");
assert.match(missingAsset, /STATUS=404 VERSION=2\s*$/);
assert.doesNotMatch(missingAsset, /cache-control:[^\r\n]*immutable/i);

const adminBeforeWeb = await readlink("/opt/tsz-releases/admin/current");
const adminManifestBeforeWeb = await file(
  "/opt/tsz-deploy-manifests/admin.json"
);
await stage("web", "W1");
publish("/opt/stage-W1", "web", true);
assert.equal(await readlink("/opt/tsz-releases/admin/current"), adminBeforeWeb);
assert.equal(
  await file("/opt/tsz-deploy-manifests/admin.json"),
  adminManifestBeforeWeb
);
assert.match(adminHttps("/version.json"), /"release_id"\s*:\s*"B2"/);
assert.equal((await file("/opt/tsz-releases/web/port")).trim(), "3100");
assert.equal(await file("/opt/tsz-releases/web/assets/legacy.js"), "old-js");
assert.equal(await file("/etc/nginx/conf.d/zentao-ip.conf"), ipConfig);
const zentao = spawnSync(
  "curl",
  [
    "--noproxy",
    "*",
    "-fsS",
    "-m",
    "3",
    "-H",
    "Host: 47.121.142.19",
    "http://127.0.0.1/zentao/"
  ],
  { encoding: "utf8" }
);
assert.equal(zentao.status, 0, zentao.stderr);
assert.equal(zentao.stdout, "zentao");
// 旧 manifest 包含构建种子；正常请求新增路由缓存后，下一次发布仍能验证原摘要。
const acceptedWeb = JSON.parse(
  await file("/opt/tsz-deploy-manifests/web.json")
);
const webRoot = await readlink("/opt/tsz-releases/web/current");
const oldDigest = await digestDirectory(webRoot, {
  excludedPaths: ["apps/web/.next/cache"]
});
acceptedWeb.artifact.excluded_paths = ["apps/web/.next/cache"];
acceptedWeb.artifact.sha256 = oldDigest.sha256;
acceptedWeb.artifact.file_count = oldDigest.fileCount;
await writeFile(
  "/opt/tsz-deploy-manifests/web.json",
  JSON.stringify(acceptedWeb)
);
const runtimeCache = `${webRoot}/apps/web/.next/server/route-cache/APP_PAGE/request`;
await mkdir(runtimeCache, { recursive: true });
await writeFile(`${runtimeCache}/login.html`, "runtime page");
await utimes(
  `${runtimeCache}/login.html`,
  new Date(),
  new Date(Date.parse(acceptedWeb.accepted_at) + 1000)
);
const webAccepted = await file("/opt/tsz-deploy-manifests/web.json");
const systemCallsBeforeImages = await file("/tmp/systemctl-calls");
const upstreamBeforeImages = await file("/etc/nginx/tsz-web-upstream.inc");
await stage("web", "missing-images", false);
const missingImages = publish("/opt/stage-missing-images", "web", false);
assert.match(
  missingImages.stderr,
  /Cannot find module 'next\/dist\/server\/image-optimizer\/transform'/
);
assert.match(await readlink("/opt/tsz-releases/web/current"), /\/W1$/);
assert.equal(await file("/opt/tsz-deploy-manifests/web.json"), webAccepted);
assert.equal(
  await file("/etc/nginx/tsz-web-upstream.inc"),
  upstreamBeforeImages
);
assert.equal(await file("/tmp/systemctl-calls"), systemCallsBeforeImages);
await assert.rejects(access("/opt/tsz-frontend-transaction"));
await assert.rejects(access("/opt/tsz-releases/web/releases/missing-images"));
await stage("web", "W2");
await writeFile("/tmp/fail-api", "fail");
publish("/opt/stage-W2", "web", false);
assert.match(await readlink("/opt/tsz-releases/web/current"), /\/W1$/);
assert.match(await file("/etc/nginx/tsz-web-upstream.inc"), /3100/);
assert.equal(await file("/opt/tsz-deploy-manifests/web.json"), webAccepted);
await rm("/tmp/fail-api");
await stage("web", "W3");
publish("/opt/stage-W3", "web", true);
assert.equal((await file("/opt/tsz-releases/web/port")).trim(), "3101");
assert.match(await file("/tmp/systemctl-calls"), /disable --now tsz-web@3100/);
// 模拟上一次发布切流后未完成排空：备用端口仍运行旧 release。
assert.equal(
  spawnSync("systemctl", ["enable", "--now", "tsz-web@3100.service"]).status,
  0
);
// 此端口会在 W4 发布时重启，探针不保留跨进程复用的连接。
const webProbeOptions = { headers: { Connection: "close" } };
for (let attempt = 0; attempt < 30; attempt++) {
  try {
    if ((await fetch("http://127.0.0.1:3100/", webProbeOptions)).ok) break;
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 100));
}
assert.equal(
  await (await fetch("http://127.0.0.1:3100/", webProbeOptions)).text(),
  "W1"
);
await stage("web", "W4");
publish("/opt/stage-W4", "web", true);
assert.equal(
  await (await fetch("http://127.0.0.1:3100/", webProbeOptions)).text(),
  "W4"
);
for (const component of ["admin", "web"]) {
  const current = await readlink(`/opt/tsz-releases/${component}/current`);
  const manifest = await file(`/opt/tsz-deploy-manifests/${component}.json`);
  await writeFile(
    "/etc/nginx/conf.d/zentao-ip.conf",
    ipConfig.replace(
      "location / { return 404; }",
      "location / { proxy_pass http://127.0.0.1:8383; }"
    )
  );
  assert.equal(spawnSync("nginx", ["-s", "reload"]).status, 0);
  let insecureStatus;
  for (let attempt = 0; attempt < 30; attempt++) {
    insecureStatus = spawnSync(
      "curl",
      [
        "--noproxy",
        "*",
        "-sS",
        "-m",
        "3",
        "-o",
        "/dev/null",
        "-w",
        "%{http_code}",
        "-H",
        "Host: 47.121.142.19",
        "http://127.0.0.1/api/v1/auth/me"
      ],
      { encoding: "utf8" }
    );
    if (insecureStatus.stdout === "401") break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(insecureStatus.status, 0, insecureStatus.stderr);
  assert.equal(
    insecureStatus.stdout,
    "401",
    "HTTP bypass must be live before deployment"
  );
  const id = `${component}-insecure-ip`;
  await stage(component, id);
  publish(`/opt/stage-${id}`, component, false);
  assert.equal(
    await readlink(`/opt/tsz-releases/${component}/current`),
    current
  );
  assert.equal(
    await file(`/opt/tsz-deploy-manifests/${component}.json`),
    manifest
  );
  await assert.rejects(access("/opt/tsz-frontend-transaction"));
  await writeFile("/etc/nginx/conf.d/zentao-ip.conf", ipConfig);
  assert.equal(spawnSync("nginx", ["-s", "reload"]).status, 0);
}
// Identical immutable package bytes can be retried in distinct transaction directories.
const repeat = await stage("admin", "repeat-package");
const retry = "/opt/stage-repeat-package-retry";
await cp(repeat, retry, { recursive: true });
await writeFile(`${repeat}/release-id`, "repeat-transaction-1");
publish(repeat, "admin", true);
await writeFile(`${retry}/release-id`, "repeat-transaction-2");
publish(retry, "admin", true);
assert.match(
  await readlink("/opt/tsz-releases/admin/current"),
  /\/repeat-transaction-2$/
);
assert.equal(
  JSON.parse(await file("/opt/tsz-releases/admin/current/version.json"))
    .release_id,
  "repeat-package"
);
console.log(
  "PASS: first migration, accepted manifest, tamper rejection, admin/web HTTP failure rollback, web slot switch, HTTPS-only rejection, independent IP bypass blocks publication, preserved Zentao"
);
