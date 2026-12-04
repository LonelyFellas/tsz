---
name: test
description: tsz 的 Vitest、契约与真实后端验收约束；用于补测、回归复现、接口核对和测试策略。
---

# tsz 测试与验收

遵循 [AGENTS.md](../../../AGENTS.md)。Superpowers 可用时复用其测试和完成前验证方法，本技能补充项目细节；不可用时也按以下要求完成验证。

- 根据行为、回归价值、权限、失败和并发风险选择最小有效的单元、组件、契约或真实页面验证。业务逻辑及可稳定复现的 Bug 优先测试先行，先证明旧行为失败再验证修复；低风险文案、静态样式或文档可直接检查。不为覆盖率数字或流程堆弱测试。
- 沿用邻近测试的 providers、fixture 与 mock；web Next 路由和 admin React Router 不混用。admin 保留实际需要的 matchMedia/ResizeObserver 垫片，断言可观察业务行为或请求契约，不验证 mock 自洽或私有实现。
- API 变化按 [contract-sync](../contract-sync/SKILL.md)核对选定后端实现、OpenAPI、前端快照及消费者；`PENDING` 仅记录后端确实未提供的端点。只读核对不运行生成器。
- 明确要求联调、真实 API 验收或 mock 不能覆盖风险时，按 [真实后端验收](references/real-backend-acceptance.md)核实版本、代理与数据隔离；涉及临时 OSS 对象按 [清理流程](references/oss-test-resources.md)执行。真实页面使用 Codex 内置浏览器，web 本地验收用 build + next start。
- 迭代跑受影响测试，跨包风险或项目明确要求时补全仓测试；PR/main CI 及 hooks 遵循项目规则，复用有效结果但不能绕过 hooks。只要求测试设计时不擅自实现或修改真实数据。报告实际验证、结果和未验证项。
