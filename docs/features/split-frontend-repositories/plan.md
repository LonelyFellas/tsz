# Web 与 Admin 前端拆仓方案

## 仓库边界

保留 `Nyaapet/tsz` 维护 C 端 Web，Admin 迁到用户已创建的 `Nyaapet/tsz-admin`。Rust API 在 `Nyaapet/tsz-rust`，Agent 服务在 `Nyaapet/tsz-agent`。四仓都在 `Nyaapet` 组织内。两端各自安装、测试、合并、发布和回退。真正两端共用的代码留在 `tsz` 维护，通过私有版本包供 Admin 使用。应用继续使用各自的 Next 和 Vite 技术栈。

前端基线为 `origin/main` 的 `8d6affc1d74ad7fc216c59938963e3bb1be14c1e`。2026-11-23 至 2026-12-04 的最近 100 次主线第一父链更新中，有 38 次只改 `apps/admin/`，1 次只改 `apps/web/`。这是目录统计，可直接确认这 39 次无需跑另一端的应用检查。样本 PR #1061 只改了 Admin 的一个测试文件，合并后 Web 测试仍成功执行，两端的发布包均上传。当前 CI 有共享包、Web 和五片 Admin 的覆盖率矩阵，主线构建命令生成两个发布包。 [#1061 的 main CI](https://github.com/Nyaapet/tsz/actions/runs/47243682171)

| 代码或配置                                                                                             | 建议归属                                                                     |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| C 端路由、学习业务、Web UI、专用 API 客户端和文案                                                      | `tsz`                                                                        |
| 后台路由、词库与审核、`@tsz/ui/admin/*`、Admin UI 检查、语音编辑界面、后台 API 客户端与 runtime schema | `tsz-admin`                                                                  |
| 鉴权内核、HTTP 请求内核、两端共同使用的 wire 类型与工具、共用语音 `core` 和 `reader`                   | 在 `tsz` 维护，建议发布为 `@nyaapet/tsz-frontend-core`，通过明确的子路径导出 |
| Node、pnpm、锁文件、hooks、lint、Vitest、打包配置                                                      | 两仓自管，迁移时沿用当前工具版本，各自升级                                   |

迁移按实际消费者确认边界。Web 使用 `@tsz/voice-editor/reader`，语音编辑界面依赖 `@tsz/ui/admin/*`，两者分别落位。通用 UI 只有仍被双方使用且需要保持一致的小部件进入共享包。现有 `@tsz/*` 依赖通过 `workspace:*` 直接读取源码。拆分时要覆盖 Admin Vite 的恢复脚本、TypeScript paths、Tailwind 样式扫描，以及 Web 的字体、Next standalone tracing 和客户端入口。首版在两个干净 checkout 中安装打包结果，检查 JS、类型、CSS/字体和实际运行。React 使用 peer dependency，避免安装第二份 React。

共享包发布独立运行，由可信主线触发。Admin 通过固定版本和自身 lockfile 消费，普通应用提交无需发包，包发布后也无需自动合并或部署任何一端。鉴权和响应解析等真正影响两端的改动，先在两个消费者验证，再各自升级。新仓通过 GitHub Packages 获得只读 Actions 权限，发布 workflow 持有写权限，个人开发凭据留在用户配置。权限能否满足干净 checkout 是首个迁移验证项。 [GitHub Packages npm 仓库](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry) · [包的访问控制](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)

## CI 与 API 契约

- 每仓独立持有 `pnpm-lock.yaml`。PR 的必需状态检查覆盖本仓 lint、类型检查、格式、受影响测试和构建。主线只产出本组件 Linux 发布包。Web 的 Next standalone 启动检查与 Admin 的静态包、`check:admin-ui` 均保留。Admin 的测试分片按独立运行的结果调整。
- `tsz-rust/docs/openapi.json` 继续作为唯一来源。每仓固定用于验证的后端 SHA、消费者接口及其引用的 schema，维护本仓请求与 `snake_case` wire 类型。发布回执记录构建基线 SHA、规范摘要及部署时验证的实际 API SHA。
- Admin 的 AI 账本和费用汇总经 Rust API 读取 Agent。拆仓仍通过 Rust 验证前端契约。涉及 Agent 上游协议或数据迁移的后续改动，再按实际依赖核对 Agent、Rust 与 Admin 的版本组合。 [Rust 前端集成指南](https://github.com/Nyaapet/tsz-rust/blob/main/docs/frontend-integration.md#超管-ai-账本)
- 当前 `deploy/api-contract.mjs` 对两个组件一起校验工作区快照，其中含 `admin-word-v3.runtime-schema.json`。拆分后，按实际消费的 method/path 校验请求、响应和传递引用的 schema，保留所有消费者依赖的约束。Admin 的严格 runtime schema 在 Admin 校验。用测试证明后台专用接口的变化允许 Web 继续发布，Web 真正消费的 API 破坏仍会拦截，鉴权等共享契约变化按实际影响验证两端。
- CI 验收以运行记录为准。Admin-only 和 Web-only 各验证一次，另一端零应用构建、零应用单测、零发布包。共享包变更验证发包和各自独立升级。记录切换前后同类 PR 的 runner 分钟数及从触发到 `verify` 的时间。

## 发布、切换与回退

沿用 `deploy-web.sh`、`deploy-admin.sh` 的组件级发布路径，拆开候选来源和验收状态。每个组件的发布记录分别绑定仓库、SHA、CI run/attempt、产物摘要、构建开关和 API 验证结果。两仓各自的 workflow 只有在本仓精确主线 CI 成功后才可发布自己的包，服务器继续消费已校验的 CI 产物。

`deploy-source.sh` 的候选仓库门禁和 `provenance.mjs` 的来源校验改为按组件读取受控仓库清单。发布组合改为从 Web、Admin、API 各自的已验收记录汇总。迁移期可读取现有组合清单与旧 Admin 回执，旧 Admin 来源只用于已验证版本的回读和回退。候选发布只接受当前获准写入该组件的来源。复用主机的 `/opt/tsz-cross-deploy.lock` 与现有原子切换、失败恢复、保留清理流程。两个仓库的 GitHub Actions 并发组只管理各自的队列，共用 Nginx 和 API 切换仍由主机锁协调。 [GitHub Actions 并发控制](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)

| 阶段                        | 退出条件                                                                                                                                                                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. 准备共享依赖和双来源发布 | 从最新共同基线整理包边界。两个应用均用待发布包在干净环境完成安装、测试和构建。部署演练验证旧记录兼容、错误仓库或 CI attempt 拒绝、过期候选、并发发布以及失败回退。                                                                                                        |
| 2. 新 Admin 仓独立跑 CI     | 过滤导入 Admin 的相关 Git 历史，记录旧基线到新提交的映射。核对默认分支、必需检查、包访问、部署身份和来源门禁。旧仓继续承担 Admin 发布，新仓先出候选包供验收。                                                                                                             |
| 3. 切换 Admin 写入来源      | 短时冻结旧仓 Admin 合并，补齐迁移期间已合入的 Admin 变更，保留上一已验收包及回执。在同一切换窗口停止并排空旧 Admin 发布，启用新来源，发布 `tshb-test`，验证登录、权限、词条保存后重开回读。确认此发布期间 Web 的已验收活动版本保持原值，并在测试环境演练恢复旧 Admin 包。 |
| 4. 收尾与双向验证           | 通过切换验收后，删除 `tsz` 的 Admin 源码、测试矩阵和旧触发入口，更新两端操作文档及后端契约指南链接。验证 Web 单独发布时 Admin 的活动版本保持原值。按环境分别确认部署与回退，生产放量按实际授权执行。                                                                      |

新包发布时验收失败，沿用发布事务的自动回滚。若切换已验收后才发现问题，先暂停新来源写入 Admin，再通过切换前演练过的回退入口恢复保留的 Admin 包，复核活动链接和回执。演练需证明回退入口能消费已验收的旧来源，不依赖当前 main 重新生成旧包。涉及 API 或数据迁移时先核对新旧组合，回退只适用于已验证可继续读取当前数据的版本。

## 实施估计与当前状态

初估 5–8 个工程日，主要工时在共享包实装、按消费者拆 API 门禁，以及双来源切换与回退演练。仓库和包权限、CI 等待及环境发布窗口单独计。第一阶段先用干净安装和双来源发布演练校准估计。

第一阶段已开始。`@nyaapet/tsz-frontend-core@0.1.0` 已提取第一组共用代码（请求超时和静态资源加载恢复），Admin Vite 通过公开包入口加载恢复脚本。手动发包 workflow 已在本地配置，仅允许指定仓库的主线发布私有包。发布回执校验已兼容同一历史仓库迁移前后的前端和后端名称，同时按每条回执中的来源校验 CI 链接。

已在两个互不包含对方应用的临时目录中，用同一份打包后的 tarball 安装并构建。Admin 静态包包含启动恢复脚本与字体，Web standalone 已启动并通过 `/login` HTTP 检查。Web 原锁定的 Next.js 16.4.3 因安全提示中断构建，已将 Next.js 和 ESLint 配套配置更新至 16.4.5。两个验证目录仍使用迁移过渡期的本地共享源码，其余共享代码边界、独立 CI、按消费者划分 API 检查以及组件来源门禁仍待实施。 [Next.js 安全公告](https://github.com/vercel/next.js/security/advisories/GHSA-f3mh-rxg3-f5g2)

`Nyaapet/tsz-admin` 已按用户设置公开。组织迁移前签发的回执需要继续可读。共享源码快照仍供两端过渡，私有包的消费授权未切换。

### 本地源码拆分

- Web 继续在 `codex/split-frontend-repositories`，移出 `apps/admin`、后台控件与语音编辑界面。CI 的应用矩阵只包含 Web，发布 workflow 只下载和验收 Web 包。语音标注算法留在两端共用的 `core`，Web 保留只读渲染及其测试。
- Admin 在独立仓库 `tsz-admin` 的 `codex/admin-repository-split` 分支。过滤导入后台页面、后台控件和语音编辑界面的 1,640 个历史提交。最近相关历史为 `8b214ae6ae43fbcf1544541fb8ba92729ebfc362`，完整旧提交映射保存在本地 `.git/filter-repo/commit-map`。已配置 Admin 专属的 CI、覆盖率矩阵、锁文件和发布包来源。
- 两个本地仓库可以独立安装和构建。过渡期 Admin 携带共享源码快照，包含鉴权、API 客户端、类型、配置和语音只读逻辑。后续改为从 `tsz` 获取固定版本包时，一并验证按消费者拆分的 API 门禁。当前新 Admin workflow 自动生成候选包，环境写入来源仍需通过独立部署和回退演练后切换。
- 本地验证通过两端固定锁文件安装、lint、类型检查和生产构建，两端 `/login` 启动请求均返回 HTTP 200。Web 及共享测试 168 个文件、2,393 项通过。Admin 应用测试 228 个文件、3,207 项通过，语音编辑包补跑 28 个文件、496 项通过。Admin CI 的六个测试任务覆盖 331 个文件，每个文件归属一次，已实跑首个覆盖率分片共 45 个文件、508 项。Admin 发布包打包与回读演练通过，错误 CI attempt 会被拒绝。

### Admin 测试环境切换

- Admin [PR #1](https://github.com/Nyaapet/tsz-admin/pull/1) 已合并。初次 PR CI 的构建版本断言与草稿异步等待已修复。共享包分片的一次超时在同提交重跑通过。独立审查 3 轮，修复 3 项部署问题，当前提交无剩余 P0–P2。
- 2026-12-04 11:17 SGT，`tshb-test` Admin 已验收版本 `1.1.3`，来源 `Nyaapet/tsz-admin@878429c39b412fba30b714a20446b51374304aef`。[主线 CI](https://github.com/Nyaapet/tsz-admin/actions/runs/47257128217) run 47257128217、attempt 1，Linux 产物由 attempt 1 生成，制品 SHA-256 为 `ffa08aef4c85c5e269f934bc3769a7e1a26b01e0af433819ae1d5aa496366ea2`。实际 API `c18f9873e7c5b4229c50ad9b3872e8c7615ae592` 通过候选契约检查。
- HTTPS 冒烟、实际 API 401、制品复算和暂存清理通过。内置浏览器用已有会话重载工作台，账户菜单显示 `1.1.3`，智能词库成功读取分页数据。本轮是发布和只读验收，未写入测试业务数据。
- 发布前后比较 Web 活动链接、回执及共享 Nginx/API 配置，摘要一致。旧 Admin `8d6affc1d74ad7fc216c59938963e3bb1be14c1e` 及回执已保留并复算通过。自动回滚已在隔离环境用冒烟失败验证，测试环境实际保持在新版本。Web 拆仓分支仍在本地，已补齐其后续发布对新 Admin 来源的回执兼容。

### Admin 主线自动发布

- [PR #2](https://github.com/Nyaapet/tsz-admin/pull/2) 接入主线 push CI 成功后的测试环境发布。SSH 凭据限定在 `tshb-test` 环境和 `main` 分支。任一凭据缺失或主机、用户无效都会在连接前失败，本地已逐项演练。独立审查两轮，最终提交无剩余 P0–P2。
- 2026-12-04 11:39 SGT，`tshb-test` 自动验收 Admin `1.1.5`，提交 `cb2e3695f3803fcdd6f71c4b7861d89b915c9696`。[主线 CI](https://github.com/Nyaapet/tsz-admin/actions/runs/47259963466) attempt 1 全绿并自动触发 [部署 run](https://github.com/Nyaapet/tsz-admin/actions/runs/47260768807)。部署使用 CI 包，正式验收的制品 SHA-256 为 `8d5dc9ea0b2ce7aecf1cc7aef4af6c8807fe97996a72411760b0053a3baa9294`。
- 独立复查 HTTPS 版本、登录入口 HTTP 200、匿名 Admin API HTTP 401、新旧包摘要和发布清理。前后对账确认 Web 活动版本、共享路由和线上 API 一致，上一版 Admin `1.1.3` 可查。

### Web 独立发布验收

- [PR #1066](https://github.com/Nyaapet/tsz/pull/1066) 已合并至 `Nyaapet/tsz`。最终提交独立审查一轮，无 P0–P2。PR CI 的 Linux Nginx 发布事务测试通过，主线精确源码复用了同树的 PR 覆盖率结果。
- 2026-12-04 12:28 SGT，`tshb-test` 自动验收 Web `1.0.2741`，提交 `31c052da9dbe3ca86656760548e9be3dc93f8291`。[主线 CI](https://github.com/Nyaapet/tsz/actions/runs/47265992210) attempt 1 只生成 Web 包，并触发 [自动部署](https://github.com/Nyaapet/tsz/actions/runs/47266374333)。验收制品 SHA-256 为 `763cd5eafbbdbbad64412c0aa7db79476b82901fac5d2b2b0e7b7c6b839ac55e`。Web 槽位 3101、HTTPS 首页 200、匿名 API 401、Sharp 缩图和发布暂存清理均通过。上一份 Web 制品回执和摘要复算通过。
- Admin 仍由 `Nyaapet/tsz-admin@cb2e3695` 服务，版本 `1.1.5`。活动链接和回执的发布前后比较一致，Admin 的独立自动部署 workflow 仍启用。实际 Rust API 仍为 `c18f9873`。

### 固定版本共享包

- 共用鉴权、API 客户端、wire 类型、国际化与语音只读源码以 `tsz` 为准。发包工作流将源码编译为 ESM 和声明，并随包提供只读样式、字体及相同版本的 API 契约。Admin 保留负责界面编辑的代码，原有 `@tsz/*` 公共入口转发到发布包。
- 两个仓库均为公开仓库，共享包通过 `tsz` 的 `frontend-core-v<version>` GitHub Release 发行。Admin 的 manifest 和锁文件记录确切 tarball URL 与完整性摘要。该标签与应用发布标签分开，发布包与升级包各自有明确触发入口。
- 交付顺序为 Web 主线验证、发布共享包、Admin 更新锁文件并通过独立 CI、各自测试环境部署。Admin 的候选发布使用从锁定包导入的生成器和契约快照核对线上 API。切换后比较两端制品与部署回执。

### 固定版本验收

- `tsz` [PR #1068](https://github.com/Nyaapet/tsz/pull/1068) 合入 `1ab1eb31`。[发包工作流](https://github.com/Nyaapet/tsz/actions/runs/47269475046) 已发行 [frontend-core 0.2.0](https://github.com/Nyaapet/tsz/releases/tag/frontend-core-v0.2.0)，tarball SHA-256 为 `4dee71ba8b7392357a5122e8c007cb903e66c0a65e0a0fcaacae2c52c9b32ac7`。发布方初审和增量审查均通过。
- Web [主线 CI](https://github.com/Nyaapet/tsz/actions/runs/47269026314) 只生成 Web 制品，[自动部署](https://github.com/Nyaapet/tsz/actions/runs/47269413550) 验收 `1.0.2754`。部署前后 Admin `1.1.5` 的活动链接和回执一致。
- Admin [PR #3](https://github.com/Nyaapet/tsz-admin/pull/3) 合入 `cfa9da6a`。[主线 CI](https://github.com/Nyaapet/tsz-admin/actions/runs/47270915911) 使用正式 tarball 和冻结锁，只生成 Admin 制品。[自动部署](https://github.com/Nyaapet/tsz-admin/actions/runs/47271522073) 验收 `1.1.7`，Web 的活动链接和回执与发布前一致。消费方独立审查两轮，手动发布读取过期安装包的问题已修复。
- 测试机复算两端发布包，上一版 Admin 回执也通过复算。内置浏览器核对 Admin `1.1.7` 的已有会话恢复和智能词库真实数据读取。实际 API 为 `c18f9873`，本轮验收只读。

### 按消费端校验 API 契约

- 从 Web 和 Admin 各自的端点工厂与直连请求维护操作清单。分别记录 114 个 Web 操作及 221 个 Admin 操作，沿响应、请求、参数和鉴权引用收集对应组件。
- Web 校验自身使用的错误信封字段，Admin 校验后台编辑器所用的结构化错误扩展。共享机器码目录按两端实际读取的码分别校验，保留共用鉴权码的校验。两端共用的端点及引用需要通过各自的门禁。
- 生成的快照同时覆盖已存在的运行时解码器。固定 Rust OpenAPI 已引用一个未导出的 `LibrarySpace`，Web 快照明确记录此缺口，其他缺失引用会失败。等后端补齐后同步 Web 快照。
- CI 仍校验固定 Rust SHA。真实发布使用当前在线 API 和原有发布锁。Web 从本仓取快照，Admin 从固定版本共享包取 Admin 快照。

### 发布维护收尾

- Admin `main` 要求经 PR 合并及 GitHub Actions 的 `verify` 检查，禁止强推和删除，管理员同样受保护。
- Web 主线保留共享 Nginx、锁、来源及制品回执验证。退役旧组合状态机和 Web 仓的 Admin 发布入口。将后台构建参数检查及 Admin 发布失败恢复用例放到 Admin CI。
- 在隔离目录演练 Admin 事务已切换后冒烟失败，确认恢复此前的已验收链接、回执和 `previous` 指针，并核对 Web 链接和共享路由。
- 生产公网 Web 页面的 Next 静态文件清单和 Admin 版本号均与 `tsz-prod-a` 的 Docker Compose 前端一致。旧 `/opt/tsz-prod/current` 中的组合制品与公网版本不同。当前 Web 镜像未带源码修订标签，Admin 镜像带修订标签但页面回执为本地构建。
- 正式切换前，为两端分别保存活动镜像摘要和可恢复配置，将待发布镜像绑定到各仓已通过的生产 CI 制品。在生产等价环境验证单组件切换和恢复到原镜像，复核另一端镜像摘要和公网路由，随后再按授权切换生产。

### 生产独立发布

- Web 和 Admin 各有一个手动制品工作流。工作流核对本仓成功的精确主线 CI 后构建生产包，将同一份已验收的包封装为运行时镜像，并保存制品、镜像和来源回执。
- 生产 Compose 分别引用两端本地镜像 ID。首次切换前保存当前容器镜像及路由配置，用候选和回退镜像验证按服务替换。操作和验收见[生产发布与回退](../../../deploy/production-frontend.md)。

### API 契约隔离验收

- 使用当前线上 API `c18f9873` 的 OpenAPI 副本演练：删除后台词库能力端点或后台专用错误码只阻断 Admin，删除 C 端词典详情端点或 C 端专用错误码只阻断 Web，共用 `invalid_token` 缺失会阻断两端。未修改测试机后端。
- Web [PR #1069](https://github.com/Nyaapet/tsz/pull/1069) 合入 `ab2100ff`。[主线 CI](https://github.com/Nyaapet/tsz/actions/runs/47274419861) 只校验 Web 快照并生成 Web 制品。[自动部署](https://github.com/Nyaapet/tsz/actions/runs/47274780499) 验收 Web `1.0.2763`，Admin 的活动链接和回执一致。独立审查两轮，已修复错误码作用域。
- [发包工作流](https://github.com/Nyaapet/tsz/actions/runs/47274817739) 发布 [frontend-core 0.3.0](https://github.com/Nyaapet/tsz/releases/tag/frontend-core-v0.3.0)。Admin [PR #4](https://github.com/Nyaapet/tsz-admin/pull/4) 合入 `726f3963`，[主线 CI](https://github.com/Nyaapet/tsz-admin/actions/runs/47276042677) 只校验 Admin 快照并生成 Admin 制品，[自动部署](https://github.com/Nyaapet/tsz-admin/actions/runs/47276728786) 验收 `1.1.9`。消费方独立审查通过。
- 独立复查两端实际制品摘要和 HTTPS 版本，首页均返回 200。Admin 发布前后 Web 的活动链接、回执与版本一致，Rust API 仍为 `c18f9873`。

### LibrarySpace 定义回补

- Rust 将已有 `LibrarySpace` 注册到 OpenAPI 组件，原生导出的语义差异只有 `owned`、`favorites` 两个既有枚举值的定义。库空间请求的 wire 格式维持原行为。
- Web 使用完整定义，去掉缺失引用的例外。新快照拒绝未定义的类型及枚举变化，Admin 的原有快照对补齐定义仍然兼容。
- 测试服先通过 Rust 主线 CI 和原生控制器发布，再切换 Web 固定预检目标和发布快照。Rust 发布链路识别当前仓库，旧回执继续校验。
