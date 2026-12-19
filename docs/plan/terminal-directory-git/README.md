# 终端目录与 Git 侧栏

**文档创建时间：** 2026-11-19T17:42:49+08:00

**状态：** 执行中

**计划形式：** 单页

当前授权：用户要求实施终端侧栏并保留现有接口，要求在终端目录树补齐新建文件夹、复制／粘贴／剪切／删除／重命名，交互与文件管理器相互独立；本轮要求提交历史支持逐条点击展开、收起并显示涉及的文件。可本地修改和定向校验；线上授权仅限路由、进程和发布文件的只读核对，部署、启动／重启和真实目标写入须另行批准。

## 目标与范围

一次交付终端左侧「目录 / Git」：按需取路径、浏览和管理文件、暂存／取消暂存、提交历史。交互以[终端侧栏规格](../../desktop/connection-terminal.md#6-终端目录与-git-侧栏)为准；消息、仓库归属、快照和写入边界由[Git API](../../desktop/protocol.md#终端-git-api)维护。不安装 Shell 集成，不提供提交、推送或丢弃改动。

## 当前恢复检查点

- 2026-11-20，前端本地提交按依赖拆为共用文件菜单 `1d048c3`、终端目录浏览与文件操作 `12c2fe4`、终端 Git 页 `0a69567`。Node 22.23.2 以 `node --max-old-space-size=1024 --test-concurrency=2 --test` 定向复验 `tests/desktop` 的 `terminal-component`、`terminal-sidebar-component`、`file-session`、`contracts`、`files-app`、`overlay-host`、`shell-component`，最终提交 305 项通过，`npm run type-check` 通过（均退出 0）；侧栏样式编译此前通过，无部署产物。浏览器视觉与真实 SSH 待按 [V-TERM-GIT](../../desktop/verification.md#v-term-git) 验收。
- 2026-11-20，后端 `603fa87` 已本地提交：保留三个 POST 接口，前端切回 Git 刷新状态而不多加载一页历史。Node 22.23.2 以相同内存与并发参数在 `tests/desktop/{desktop,terminal-git}.test.js` 按 `--test-name-pattern='terminal Git'` 复验，内存 HTTP 与临时 Git 仓库共 3 项通过（退出 0，无产物）。扩展路由此前通过 14 项扩展测试，仍在尚无首次提交的 `browser-extension` 工作区，未纳入本次提交。
- 2026-11-20 已获准线上 SSH 只读核查：`127.0.0.1:4010` 和线上 HTTPS 对同一 Git 请求均返回桌面路由兜底 404。`chery-desktop.service` 从 `/var/www/chery-backend/desktop/bin/www.js` 运行，启动于 2026-11-12 17:20 UTC；该目录的 `desktop/app.js` 和 `terminalGit.js` 于 2026-11-20 03:12 UTC 更新且包含 Git 路由和服务代码。确认新版文件已到位、独立进程未重新加载；未修改线上配置或重启。
- 2026-12-14，提交行就地展开与文件列表已本地提交：前端 `9ccca54`、后端 `097c067`，本次未发布。Node 22.23.2 下 `npm run test:frontend` 和 `npm run test:backend` 均通过，覆盖提交展开、重试、分页及单次提交文件查询；前端类型检查和本次改动文件 ESLint 通过。范围和用例见 [V-TERM-GIT](../../desktop/verification.md#v-term-git)，浏览器与真实 SSH 待验收。
- **收尾：** 后端迁移演练中新机 Git 路由缺少 `X-Desktop-ID` 时按预期返回 400。旧机 404 不能判定新机需要重启。执行者获准后按[分机部署与恢复](../../guides/monorepo.md#分机部署与恢复)核对当前前后端版本、回环及公网路由，确需发布或重启 `chery-desktop.service` 时另请 wan 批准（重启会断开桌面 SSH 会话）。
- **人工验收：待执行。** wan 按 [V-TERM-GIT](../../desktop/verification.md#v-term-git) 在真实 SSH 上使用有普通文件变更、空提交及逾 20 条历史的获准仓库，核对提交展开、收起、文件路径与状态、暂存及目录操作。
