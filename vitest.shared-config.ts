import type { CoverageV8Options } from "vitest";

export const vitestProjects = [
  "packages/shared",
  "packages/ui",
  "packages/api-client",
  "packages/voice-editor",
  "apps/web"
];

export const coverageCollectionConfig = {
  provider: "v8" as const,
  reportsDirectory: "./coverage",
  // 收集 Web 和共用包的运行时覆盖率。
  include: [
    "packages/shared/src/**",
    "packages/frontend-core/src/**",
    "packages/ui/src/**",
    "packages/api-client/src/**",
    "packages/voice-editor/src/**",
    "apps/web/src/features/auth/**",
    "apps/web/src/features/placement/**",
    "apps/web/src/lib/**",
    "apps/web/src/i18n/**",
    "apps/web/src/stores/**"
  ],
  exclude: [
    "**/index.ts",
    "**/*.d.ts",
    "**/*.test.*",
    // 纯静态展示 / 装配代码，无逻辑分支。
    "apps/web/src/features/auth/components/AuthBranding.tsx",
    "apps/web/src/lib/query-client.ts",
    // SEO 常量单一来源，纯文案对象无逻辑分支。
    "apps/web/src/lib/site.ts",
    // 定级测试(placement):流程编排(PlacementFlow)与各屏组件已有 jsdom
    // 集成测试(PlacementFlow.test.tsx,经注入的假 client 驱动全部分支);
    // 仅 SwipeCard 依赖 PointerEvent 手势/pointer capture/WAAPI 动画,
    // jsdom 无法有效驱动(按钮/键盘路径已随流程测试覆盖)；真实滑卡手势需浏览器验收。
    "apps/web/src/features/placement/components/SwipeCard.tsx",
    // mock↔http 装配点,单行无逻辑分支(同 query-client.ts)。
    "apps/web/src/features/placement/lib/client.ts"
  ]
};

export const fullCoverageConfig: CoverageV8Options = {
  ...coverageCollectionConfig,
  reporter: ["text", "html"]
  // 不设百分比门槛：覆盖率报告用来找盲区，不用固定数字替代测试质量审查。
  // 曾对 packages/** 要求 100%，实际促成的是「为凑数补一条弱断言」，
  // 而不是更好的用例设计——报告照出，是否补测由 review 判断。
};

export const shardCoverageConfig: CoverageV8Options = {
  ...coverageCollectionConfig,
  // 覆盖率模式下分片只收集数据，最终 reporter 在 merge 阶段统一执行。
  reporter: []
};
