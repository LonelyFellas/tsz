import {
  cp,
  mkdir,
  writeFile,
  readFile,
  readlink,
  symlink,
  access,
  rm,
  utimes
} from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import {
  acceptManifest,
  createCandidateManifest,
  digestDirectory
} from "../provenance.mjs";
import { archive } from "../releases.mjs";
import { remoteMetrics } from "../deploy-metrics.mjs";
const file = (p) => readFile(p, "utf8");
async function stage(id, withImageRuntime = true) {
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
  await createCandidateManifest({
    component: "web",
    repository: "LonelyFellas/tsz",
    gitSha: "a".repeat(40),
    gitTree: "b".repeat(40),
    ciRunId: 1,
    ciRunUrl: "https://github.com/LonelyFellas/tsz/actions/runs/1",
    artifactRoot: artifact,
    artifactPath: "/opt/tsz-releases/web/current",
    outputPath: `${dir}/candidate.json`
  });
  return dir;
}
function publish(dir, success) {
  const result = spawnSync("bash", [`${dir}/publish-release.sh`, dir, "web"], {
    encoding: "utf8",
    env: {
      ...process.env,
      http_proxy: "http://127.0.0.1:9",
      https_proxy: "http://127.0.0.1:9",
      ALL_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "",
      no_proxy: ""
    }
  });
  assert.equal(result.status === 0, success, result.stdout + result.stderr);
  const metrics = remoteMetrics(result.stderr, "web");
  const total = metrics.find((record) => record.phase === "total");
  assert.equal(total?.status, success ? "success" : "failure", result.stderr);
  const available = metrics.find(
    (record) => record.phase === "verified-available"
  );
  assert.equal(Boolean(available), success, result.stderr);
  if (success) assert.ok(available.duration_ms <= total.duration_ms);
  return result;
}
const adminRoot = "/opt/tsz-releases/admin";
const adminRelease = adminRoot + "/releases/B2";
await mkdir(adminRelease + "/assets", { recursive: true });
const priorAdminRelease = adminRoot + "/releases/A";
await mkdir(priorAdminRelease + "/assets", { recursive: true });
await mkdir("/opt/tsz-deploy-manifests", { recursive: true });
await writeFile(
  adminRelease + "/version.json",
  JSON.stringify({ release_id: "B2" })
);
await writeFile(adminRelease + "/index.html", "B2");
await writeFile(adminRelease + "/assets/B2.js", "B2");
await writeFile(priorAdminRelease + "/assets/A.js", "A");
await archive(adminRoot, priorAdminRelease, "admin", "A");
await archive(adminRoot, adminRelease, "admin", "B2");
await writeFile(adminRoot + "/previous", "A\n");
await symlink(adminRelease, adminRoot + "/current");
const seededAdmin = "/tmp/tsz-fixture-admin-candidate.json";
await createCandidateManifest({
  component: "admin",
  repository: "Nyaapet/tsz-admin",
  gitSha: "c".repeat(40),
  gitTree: "d".repeat(40),
  ciRunId: 2,
  ciRunUrl: "https://github.com/Nyaapet/tsz-admin/actions/runs/2",
  artifactRoot: adminRelease,
  artifactPath: adminRoot + "/current",
  outputPath: seededAdmin
});
await acceptManifest({
  manifestPath: seededAdmin,
  artifactRoot: adminRelease,
  outputPath: "/opt/tsz-deploy-manifests/admin.json"
});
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
  await stage("occupied-api-loopback");
  const blocked = publish("/opt/stage-occupied-api-loopback", false);
  assert.ok(
    remoteMetrics(blocked.stderr, "web").some(
      (record) => record.phase === "smoke" && record.status === "failure"
    )
  );
  assert.match(await readlink("/opt/tsz-releases/web/current"), /\/legacy$/);
  assert.equal(await readlink(adminRoot + "/current"), adminRelease);
  assert.match(
    await file("/var/log/nginx/error.log"),
    /bind\(\) to 127\.0\.0\.1:18382 failed/
  );
  await assert.rejects(access("/opt/tsz-deploy-manifests/web.json"), {
    code: "ENOENT"
  });
} finally {
  const exited = once(occupied, "exit");
  occupied.kill();
  await exited;
}
const adminManifestBeforeWeb = await file(
  "/opt/tsz-deploy-manifests/admin.json"
);
await stage("W1");
publish("/opt/stage-W1", true);
assert.equal(await readlink(adminRoot + "/current"), adminRelease);
assert.equal(
  await file("/opt/tsz-deploy-manifests/admin.json"),
  adminManifestBeforeWeb
);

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
// Preserve shared Nginx protocol, cache and retained Admin asset checks.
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
await stage("missing-images", false);
const missingImages = publish("/opt/stage-missing-images", false);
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
await stage("W2");
await writeFile("/tmp/fail-api", "fail");
publish("/opt/stage-W2", false);
assert.match(await readlink("/opt/tsz-releases/web/current"), /\/W1$/);
assert.match(await file("/etc/nginx/tsz-web-upstream.inc"), /3100/);
assert.equal(await file("/opt/tsz-deploy-manifests/web.json"), webAccepted);
await rm("/tmp/fail-api");
await stage("W3");
publish("/opt/stage-W3", true);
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
await stage("W4");
publish("/opt/stage-W4", true);
assert.equal(
  await (await fetch("http://127.0.0.1:3100/", webProbeOptions)).text(),
  "W4"
);
const currentBeforeBypass = await readlink("/opt/tsz-releases/web/current");
const manifest = await file("/opt/tsz-deploy-manifests/web.json");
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
const id = "web-insecure-ip";
await stage(id);
publish(`/opt/stage-${id}`, false);
assert.equal(
  await readlink("/opt/tsz-releases/web/current"),
  currentBeforeBypass
);
assert.equal(await file("/opt/tsz-deploy-manifests/web.json"), manifest);
await assert.rejects(access("/opt/tsz-frontend-transaction"));
await writeFile("/etc/nginx/conf.d/zentao-ip.conf", ipConfig);
assert.equal(spawnSync("nginx", ["-s", "reload"]).status, 0);
assert.equal(await readlink(adminRoot + "/current"), adminRelease);
assert.equal(
  await file("/opt/tsz-deploy-manifests/admin.json"),
  adminManifestBeforeWeb
);
console.log(
  "PASS: Web switch and rollback, HTTPS-only routes, retained Admin assets and unchanged Admin provenance"
);
