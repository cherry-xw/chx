# 项目统一入口

## 通用执行基线

- 操作开始前根据下表读取适用规范，并从项目配置的领域路由读取目标模块文档；不得在任务结束后才补读。已读取且未变化的内容无需重复读取。
- 需求调查、设计、项目需求审核或交接前读取需求设计规范，按场景选择方法、主动查证并提出有依据的建议；实现或恢复任务还须读取项目协作规范。设计过程中持续完善文档，实施前完成终版与交接检查，按项目政策确认实施授权；不把候选方案写成正式规则或已实现事实。
- 修改代码前判断持久文档影响；契约、边界、稳定入口、关键流程、依赖、扩展方式或验证入口变化时，先更新权威说明。纯局部变化无需制造文档改动。
- 每项事实只有一个权威来源，其他文档链接引用。按任务意图定位到实现路径、关键符号和验证入口。
- 文档、引用和当前恢复信息与实际修改同时更新；不同步不得标记完成。临时文件放系统临时目录或明确的任务验证目录，结束时清理本任务拥有的无用文件。
- README 保持简洁，不复制源码、易变文件树或修复流水账。修改文档时同步索引与引用，检查链接、路径、可达性及计划跟踪状态。
- 小型即时任务无需计划；需要拆分、跨会话恢复或持续跟踪时建立计划。恢复时先读计划总入口，再读总任务 README 和当前小任务文档。

| 触发操作 | 操作前读取 |
| --- | --- |
| 需求调查、技术选择、设计、项目需求审核或实施交接 | [需求设计规范](docs/standards/documentation/requirements-design.md)及[项目协作规范](#7-项目协作规范) |
| 编写持久文档或代码变更影响持久事实 | [内容规范](docs/standards/documentation/content.md) |
| 新增、移动、删除或重新分类文档 | [结构规范](docs/standards/documentation/structure.md) |
| 建立、维护或恢复计划 | [计划规范](docs/standards/documentation/plans.md) |
| 项目尚无文档入口，或现有文档无法可靠定位 | [存量项目梳理指南](docs/standards/documentation/existing-project-guide.md) |
| 复制、部署、迁移或升级文档与计划管理方案 | [采用指南](docs/standards/documentation/adoption-guide.md) |

## 项目配置

本区是项目配置的唯一维护位置：通用规则包只定义角色与触发条件，所有项目参数在此填写或由此链接；文档总索引只提供对应导航，不复制本区内容。本区必须包含以下各项，没有对应内容时明确写“无”：

ESP-01S MQTT V1 设备接入、控制、反馈与部署路由：[继电器控制](docs/iot/README.md)。

1. **领域路由**：文档总入口为 [docs/README.md](docs/README.md)；首页、个人服务、MQTT 的布局、响应式、应用页签及首屏依赖加载调整直达 [页面布局](docs/frontend/README.md)；本地密码与 Pocket ID OIDC 登录、SQLite 用户与双 Token 自动刷新直达 [多用户认证](docs/auth/README.md)；SSH 应用桌面、窗口、Terminal、文件传输编辑及 Ubuntu 系统能力直达 [SSH 桌面需求开发规格](docs/desktop/README.md)。SSH桌面UI设计或修改须先读[桌面设计语言](docs/desktop/DESIGN.md)，再按领域入口核对当前设计稿及确认状态；组件应复用其语义与构成规则，不以局部CSS惯例替代设计标准，新增标尺先纳入设计并按项目流程确认。其余业务模块从 [开发与提交规范](#7-项目协作规范) 定位，尚未建立独立领域 README；`docs/superpowers/` 为历史资料，不视为现行领域导航。其他缺失路由按存量项目梳理指南渐进补齐。
2. **源码与测试根**：前端业务代码 `workspace/frontend/src/`（pages、components、composables、stores、api、utils、data、db、router），测试根 `workspace/frontend/tests/`；后端业务代码 `workspace/backend/`（db、routes、utils、middleware），测试根 `workspace/backend/tests/`；生成代码：无。
3. **验证入口**：`npm run test:frontend`（首页、主题及桌面状态/组件回归）、`npm run test:backend`（SQLite、双 Token / OIDC 及桌面服务/helper替身回归）、`npm run type-check:frontend`（vue-tsc）、`npm run build:frontend`（类型检查+生产构建）、`npm run build:backend`（后端发布包构建）、`npm run lint:frontend` / `npm run format:frontend`（ESLint / Prettier）；本机直连新增`npm run test:browser-extension`、`npm run type-check:browser-extension`、`npm run test:local-runtime`、`npm run build:desktop-core`、`npm run build:frontend:desktop`、`npm run build:browser-extension`、`npm run build:local-runtime`及仅Windows的`npm run package:local-runtime:win`（显式准备输入，见local-runtime发布说明）。允许自动化范围：上述命令，仍服从用户本轮验证限制。所有 `node --test` 调用必须保留 `--max-old-space-size=1024 --test-concurrency=2` 内存与并发上限保护，严禁裸跑无内存限制的测试子进程。
4. **人工验收边界与执行人**：页面交互、深浅主题视觉与对比度（7:1）、多标签页与导航体验、二次确认弹窗等由人工验收；执行人：wan（README 维护者）。
5. **审批人与审批开关**：保留计划规范的用户审批关口；计划进入验收与最终删除前由 wan 审批。
6. **计划台账保留政策**：计划完成并验收后从 `docs/plan/` 与计划总入口移除（按计划规范）；运行产物由 `.gitignore` 忽略（如 `dist/`）；任务临时文件放系统临时目录或明确的任务验证目录，结束时清理本任务拥有的文件。
7. <a id="7-项目协作规范"></a>**项目协作规范**：开发规范与 Git 提交规范（读取触发条件：需求设计、实施、任务恢复及开始修改代码前）：
   - 设计确认、实施授权、暂停与恢复按用户明确指示及本区审批设置执行；设计期实验、外部操作、模型切换和独立检查以实际授权为准，采用通用方法不自动增加权限。服务启动遵守第 12 项。
   - 组件必须使用 `<script setup lang="ts">`，Props/Emits 显式定义类型；组件命名 PascalCase；样式使用 `<style scoped>` 或 Tailwind。
   - TypeScript 禁止 `any`；接口用 `interface`/`type` 显式定义；API 响应类型统一在 `src/api/` 下声明。
   - 路由必须有 `name` 属性（NavStore 映射用）；守卫在 `beforeEach`/`afterEach` 处理进度条与标题；页面组件懒加载。
   - API 统一使用 `serve`（不带 token）或 `tServe`（带 token）创建器，响应格式 `{ data, status, msg }`；错误处理除 token 自动刷新外自行处理。
   - 状态管理使用 Pinia Composition API（`useXxxStore` 命名）；禁止直接修改 state，必须通过 actions。
   - **【强制红线】严禁测试内存爆炸与循环引用序列化（防止宿主机 OOM / Swap 锁死与 SSH 失联）**：
     1. 自定义非 DOM 渲染器（如 Vue `createRenderer`）或树结构测试替身中，**严禁构造可枚举的 `parent <-> children` 双向循环引用**（`parent` 必须通过 `Object.defineProperty(node, 'parent', { enumerable: false, ... })` 定义或使用 `WeakMap` 存储，并在 `remove` 时置空）。
     2. **严禁将渲染器节点、Vue 组件实例或含深层闭包的复杂对象直接作为 `assert.equal(node, undefined)` / `assert.ok(node)` 的参数**；必须先转为布尔值或原始属性（如 `assert.equal(Boolean(node), false)`），防止断言失败或跨进程报告时触发 `node:test` IPC 序列化无限展开，瞬间耗尽 12 GiB 物理内存与 16 GiB Swap 导致整机死机。
     3. 编写或单跑任何 Node 测试命令时，**必须携带 `--max-old-space-size=1024`（及多文件 `--test-concurrency=2`）**，且 `registerHooks` 自定义加载器必须保证从仓库根目录与子包目录运行时的模块解析一致。
   - Git 提交规范：`feat` 新功能 / `fix` Bug 修复 / `refactor` 重构 / `style` 样式 / `docs` 文档 / `test` 测试。
8. **文档受管范围**：标准文档根 `docs/`；根入口 `AGENTS.md`；规则包 `docs/standards/documentation/`；工具文档 `docs/standards/documentation/tools/` 与 `tools/plan-viewer/`；归档：暂无；计划目录 `docs/plan/`。
9. **生成文档和外部来源镜像**：无。P-15公开构建配置的唯一源码位置为`config/desktop-local-public.json`（实值尚未提供时文件不存在，扩展构建与本地包extension/combined构建必须明确失败；主站前端构建在文件不存在时注入`null`以保持云端中转部署可用）；校验入口`tools/desktop-local-config.cjs`。扩展manifest/worker内配置、本地包`config.defaults.json`及前端构建常量均由此生成，不维护第二份源码配置，生成产物不作为文档或事实owner。
10. **计划静态检查入口**：`npm run plan:lint`（`node tools/plan-viewer/lint-source.mjs --plan-dir=docs/plan`），查看器 `npm run plan:viewer`（`node tools/plan-viewer/server.mjs --plan-dir=docs/plan`，别名 `npm run plan`）。独立工具维护与验证入口见 [Plan Viewer](tools/plan-viewer/README.md#实现与验证入口)。脚本阻断错误（退出码 1），待核对项由人工核对；页面仅展示同一报告，不代替命令行合入限制。
11. **文档元信息**：无。
12. **服务启动边界**：只有用户明确要求启动服务时才可启动，包括开发服务器、预览服务、后端服务及文档查看器。代码修改、构建、测试或人工验收准备不构成启动授权；不得为截图、验证或方便用户查看而自行开启服务。用户要求关闭后不得自动重启。

业务和工具专有规则放在项目配置或模块文档，不能写入通用规则包。生成文档、外部来源镜像和兼容跳转页必须先在项目配置中声明，再接入自动检查。

如果项目路由尚未建立或已经失效，先按存量项目梳理指南进行一次受控探测并建立最小入口；完成后再按正常路由工作。
