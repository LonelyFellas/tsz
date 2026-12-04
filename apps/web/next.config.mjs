import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// next dev 时 NODE_ENV=development；next build 时 =production。
const isBuild = process.env.NODE_ENV === "production";

/** @type {import('next').NextConfig} */
const nextConfig = {
  deploymentId: process.env.TSZ_RELEASE_ID,
  // Next otherwise uses a constant build ID when deploymentId is set; static
  // manifests from distinct releases must not collide in the retention store.
  generateBuildId: async () => process.env.TSZ_RELEASE_ID ?? null,
  env: { TSZ_RELEASE_ID: process.env.TSZ_RELEASE_ID ?? "local" },
  images: {
    minimumCacheTTL: 300,
    // 旧头像会被撤销；禁用磁盘缓存，避免源站 404 后 Next 继续续存旧图。
    maximumDiskCacheSize: 0,
    remotePatterns: [
      "test.tianshengzhi.com",
      "www.tianshengzhi.com",
      "tianshengzhi.com"
    ].map((hostname) => ({
      protocol: "https",
      hostname,
      pathname: "/api/v1/avatars/*",
      search: ""
    }))
  },
  // ⚠️ output:standalone + outputFileTracingRoot 仅「生产构建」需要
  // （standalone 要把 monorepo 的 workspace 依赖纳入自包含产物）。
  // 开发下若设 outputFileTracingRoot 指向 monorepo 根，会把 Turbopack 的
  // 工作区根推断成「巨树根」，令首次编译的 PostCSS 转换子进程在错误根里解析
  // 插件失败、Turbopack 无上限重生子进程 → 秒级上千 → 吃光内存冻机
  // （Turbopack bug，见 vercel/next.js#94432 / #92978，16.2.10 仍未修）。
  // 故 dev 不设这两项——Turbopack 根推断正确、单个 PostCSS worker、稳定。
  ...(isBuild
    ? {
        output: "standalone",
        outputFileTracingRoot: path.join(__dirname, "../../"),
        // @swc/helpers 的 exports 带 module-sync 条件时指向 esm/，Node 的 require()
        // 会优先命中该条件；而 Next 的 file tracing 只按 require 语义追到 cjs/，
        // esm/ 整个目录不会进 standalone → next/dist/server/require-hook.js 启动即
        // MODULE_NOT_FOUND，服务根本起不来。这条只在 standalone 产物上复现：
        // next dev / next start 走的是完整 workspace node_modules，无法验证裁剪后的产物。
        // 故显式把 esm/ 纳入产物。
        outputFileTracingIncludes: {
          "/**": [
            "../../node_modules/.pnpm/@swc+helpers@*/node_modules/@swc/helpers/esm/**"
          ]
        }
      }
    : {}),
  transpilePackages: [
    "@nyaapet/tsz-frontend-core",
    "@tsz/ui",
    "@tsz/shared",
    "@tsz/types",
    "@tsz/api-client",
    "@tsz/voice-editor"
  ],
  async redirects() {
    return [
      {
        source: "/student/coins",
        destination: "/account/coins",
        permanent: true
      }
    ];
  },
  async rewrites() {
    // 默认指向本地 tsz-rust(cargo run,端口 8383);生产部署用 BACKEND_API_URL 覆盖。
    const backendBase =
      process.env.BACKEND_API_URL ?? "http://localhost:8383/api/v1";
    return [
      {
        source: "/api/v1/:path*",
        destination: `${backendBase}/:path*`
      }
    ];
  }
};

export default nextConfig;
