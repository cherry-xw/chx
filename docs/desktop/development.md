# 开发映射、依赖与迁移交接

## 1. 工作区事实与现有入口

仓库按[Monorepo指南](../guides/monorepo.md)以worktree组织前端/backend，根目录`workspace/`被忽略。代码修改必须在对应工作区提交，根目录提交文档不会包含前后端代码。首次实施前重新核对三处git status，不能覆盖已有用户改动。

| 现有入口/符号 | 本期接入点 | 验证影响 |
| --- | --- | --- |
| [router/index.ts](../../workspace/frontend/src/router/index.ts)：createRouterIns；[router/main/index.ts](../../workspace/frontend/src/router/main/index.ts) | desktop域懒路由接入站点框架，配置/工作区共用tabName；挂守卫、标题/进度、离开清理 | 配置保留站点框架，desktopMode只隐藏框架，其他站点路由不被桌面布局包裹 |
| [services-session.ts](../../workspace/frontend/src/router/services-session.ts)：servicesSessionGuard | 仅保护个人服务；desktop是公开路由，身份初始化在桌面store | 登录回跳、桌面无登录直达、网络失败、迟到身份响应 |
| [stores/nav.ts](../../workspace/frontend/src/stores/nav.ts)、[Header.vue](../../workspace/frontend/src/components/layer/Header.vue) | 桌面入口和返回网站；退出先走桌面资源释放 | 页面导航/跨标签退出 |
| [stores/counter.ts](../../workspace/frontend/src/stores/counter.ts)：useModeStore/useUserInfoStore | 主题复用、账号切换、撤销事件 | 不把SSH密码放持久化store |
| [api/index.ts](../../workspace/frontend/src/api/index.ts)：serve/tServe；[token.ts](../../workspace/frontend/src/api/middleware/token.ts)：tokenRefreshMiddleware | 桌面JSON/有界FormData适配、禁止缓存/合并、一次刷新幂等 | 已有Token过期/退出迟到刷新回归 |
| [vite.config.ts](../../workspace/frontend/vite.config.ts)：server.proxy | 桌面前缀先于现有/api代理，显式ws支持 | 当前/api目标为远端站点，不可把开发桌面请求误送生产 |
| [token.js](../../workspace/backend/utils/token.js)：createTokenService | 增加sid签发/轮换/核验 | 网站登录、OIDC、刷新兼容 |
| [users.js](../../workspace/backend/routes/users.js)：createAuthRouter | 退出撤销session，接入内部鉴权路由 | 内部接口不公开反代 |
| [sqlite.js](../../workspace/backend/db/sqlite.js)：initSchema；[authRepo.js](../../workspace/backend/db/authRepo.js) | auth_sessions迁移与会话仓储 | 旧库幂等迁移、旧Token升级 |
| [app.js](../../workspace/backend/app.js)：createApp | 站点侧内部路由注册；桌面使用单独app/server入口 | 导入桌面模块不能隐式启动服务 |
| [scripts/build.js](../../workspace/backend/scripts/build.js)：buildProductionPackageJson/buildProductionLockfile/build | 白名单含desktop、独立启动脚本、helper和配置示例；从根锁导出生产importer | 与manifest一致；不联网解析或隐式部署 |
| [package.json](../../package.json)、[pnpm-workspace.yaml](../../pnpm-workspace.yaml) | frontend/backend及P-15扩展/本地宿主统一命令；setup仅在已有挂载或有效提交分支时接入新项目，不制造空ref | 新依赖归对应包；分支/包接入状态以[项目登记](../guides/monorepo.md#1-仓库结构)为准，源码/命令存在不表示可交付 |

## 2. 已接入代码与验证映射

以下为当前稳定入口，具体实施与验收状态见计划。表中的测试是替身/状态回归；浏览器、真实SSH及系统服务不能由它们替代。

| 位置 | 核心职责/符号 | 测试位置 |
| --- | --- | --- |
| `workspace/frontend/src/pages/desktop/layout.vue`、`connections.vue`、`index.vue`；站点`components/layer/tabLifecycle.ts` | 共享身份/离开守卫与稳定页签KeepAlive缓存、站内连接管理/服务器身份核验、独立桌面内密码登录、异步页签关闭准备与释放、常驻图标与远端桌面文件映射；站内切页不销毁实例 | `workspace/frontend/tests/entrance.test.mjs`、`tests/desktop/connection-panel.test.mjs`（真实memory router及站点框架）、`shell-component.test.mjs`、浏览器操作卡 |
| `src/features/desktop/shell/` | AppRegistry（中文应用名、任务中心与环境诊断拆分）、DesktopIcon（统一SVG）、DesktopTaskbar、DesktopWindowFrame、DesktopOverlayHost（开始菜单、实测夹紧菜单、上传面板宿主、配对输入/回执及关闭弹层逐文档保存/放弃的原身份保护）、contextMenu、desktopPreferences、requestClose、desktopDialogs；共享主题/画布变量由父页`pages/desktop/layout.vue`提供 | `tests/desktop/contracts.test.mjs`、`shell-component.test.mjs`、`overlay-host.test.mjs`、`files-app.test.mjs`及真实浏览器 |
| `src/features/desktop/windows/WindowController.ts` | clampWindowRect、snappedWindowRect；Interact适配在DesktopWindowFrame | `tests/desktop/contracts.test.mjs` |
| [`contextMenu.ts`](../../workspace/frontend/src/features/desktop/shell/contextMenu.ts)、[`DesktopOverlayHost.vue`](../../workspace/frontend/src/features/desktop/shell/DesktopOverlayHost.vue)、[`fileMenu.ts`](../../workspace/frontend/src/features/desktop/apps/fileMenu.ts) | `openDesktopContextMenu` 的 `quickActions` 由共享宿主渲染；`fileOpenWithMenu` 的应用项由文件管理器与终端目录树共享，调用方按对象选择应用并固定原会话。样式见[上下文菜单](DESIGN.md#上下文菜单与快捷键) | `tests/desktop/overlay-host.test.mjs`、`tests/desktop/files-app.test.mjs`、`tests/desktop/terminal-sidebar-component.test.mjs`；V-UI 核对布局和键盘操作 |
| [`TerminalSidebar.vue`](../../workspace/frontend/src/features/desktop/apps/TerminalSidebar.vue)、[`stores/desktop.ts`](../../workspace/frontend/src/stores/desktop.ts) | `directoryContextMenu` 固定菜单目标，窗口内持有文件剪贴板；`writeTerminalFile` 用原连接的请求上下文跟踪 SFTP 写入，不读取或修改文件管理器剪贴板。成功后目录子树由 `FileSession.invalidateSubtree` 作废。 | [V-TERM-GIT](verification.md#v-term-git) |
| `src/features/desktop/apps/` | Terminal（快捷键/右键/按需查找、ownsSession原上下文、迟到PTY原身份清理、延迟粘贴/输出ACK保护）、FilesApp（导航/单选、本地排序/筛选、固定列宽与拖拽、分组单行底栏、投放/创建）、filePresentation（大小/类型/权限）、fileTypes的resolveFileOpen（类型判定及无扩展名有界文本检查）、EditorApp/EditorDocument、纯图片ViewerApp与独立PropertiesApp、Settings、TasksDiagnostics | `tests/desktop/terminal-component.test.mjs`、`files-app.test.mjs`测试真实SFC生命周期及旧身份/连接工具隔离，xterm/远端为显式替身；浏览器交互见人工卡 |
| `src/features/desktop/shell/DesktopWindowFrame.vue`；`src/features/desktop/apps/TerminalApp.vue`、`TerminalSidebar.vue`、`terminalDirectory.ts`；`workspace/backend/desktop/ssh/terminalGit.js` | 窗口菜单通过 `setTerminalSidebarOpen` 开关当前窗口的侧栏；`readDirectory` 发起一次性 PTY 查询，`directoryReply` 校验标记和路径；侧栏复用 SFTP，Git 请求固定原上下文；`createTerminalGit` 按仓库快照计算暂存范围，使用独立 SSH 通道执行固定命令 | [V-TERM-GIT](verification.md#v-term-git)，真实目标与视觉验收独立于本地替身 |
| [`src/features/desktop/apps/fileSession.ts`](../../workspace/frontend/src/features/desktop/apps/fileSession.ts) | FileSession、fileSessionFor/clearFileSessions：完整分页校验、共享目录/快捷内存缓存、并发合并/刷新代号、单对象写入补查；父页layout负责连接就绪预取及身份/连接/卸载清理，FilesApp与桌面映射消费同一缓存；契约见[会话目录缓存](files-tasks.md#会话目录缓存) | `tests/desktop/file-session.test.mjs`、`files-app.test.mjs`；`overlay-host.test.mjs`验证真实父页生命周期接线，远端仍为显式替身 |
| `src/features/desktop/runtime/` | DesktopRuntime、TerminalOutputTracker、事件seq补拉、字节ACK、取消/清理 | `tests/desktop/contracts.test.mjs`、`terminal-component.test.mjs` |
| `src/stores/desktop.ts`、`src/stores/desktopUploads.ts`、`src/api/desktop.ts` | store actions、逐文档关闭/草稿关联与创建守卫；ensureCurrentDesktop/forgetUnavailableDesktop在票据确认实例失效时原身份一次性重建，保留草稿并作废旧context；文件创建/删除/粘贴、任务取消/快照及关闭确认/PTY释放固定原context，剪贴板身份元数据不进入Pinia状态；rememberHostKey策略快照、resetHostTrust、严格页签释放及旧身份关闭通知隔离；useDesktopUploadsStore固定入队目标、显式start、任务seq关联及身份/连接清理；目录统计DTO、getFileShortcuts/createRemoteEntry | `tests/desktop/contracts.test.mjs`的`desktop recovery`、`file mutation`、`task snapshot`、`window close context`、`system task context`及上传/原有状态回归 |
| `src/features/desktop/shell/localProfiles.ts`、`DesktopConnectionPanel.vue`；`src/pages/desktop/connections.vue` | readLocalProfiles/writeLocalProfiles保存原始非秘密输入，LocalDesktopProfile允许未校验端口；loadConnectionProfiles/configurationIdentity按网站ID分区并隔离旧请求，档案API用accountRequest而非桌面身份；save显式destination、名称回退及点击漏填高亮，不初始化SSH，新增默认本地/编辑默认来源/跨位置另存；validateConnectionTarget与ensureConnectionManagerInitialized只在去登录链路使用，DesktopConnectionPanel仅负责页面内密码与清理；安全标题/摘要常显、原生details收纳技术说明 | `tests/desktop/contracts.test.mjs`、`connection-panel.test.mjs`，无桌面/WS/网络仍可本地保存、原始输入回读、网站账号云端认证、迟到回执/身份/刷新失败隔离、漏填可访问错误、另存不覆写、去登录核验及密码页；浏览器人工卡 |
| `workspace/backend/desktop/app.js`、`desktop/bin/www.js` | createDesktopApp/startDesktopServer；导入无监听；环境加载独立 | `workspace/backend/tests/desktop/desktop.test.js`、`deployment.test.js` |
| `desktop/auth/introspectClient.js`、`desktop/db/` | 内部鉴权、desktop SQLite迁移、档案/信任/任务仓储，002策略迁移与只核验不创建信任分支 | `tests/auth.test.js`、`tests/desktop/desktop.test.js`、`profile-trust.test.js` |
| `desktop/auth/publicAccess.js`、`desktop/ssh/targetPolicy.js` | createGuestSessions/requestSource/createPublicTargetPolicy：内存访客、来源限流、全部DNS结果与实际地址边界 | `tests/desktop/public-access.test.js`、`desktop.test.js`及`ws-lifecycle.test.js` |
| `desktop/config.js`、`desktop/ssh/connectionManager.js`、`desktop/ws/wsServer.js` | SSH/PTY/SFTP、指纹/票据、累计ACK及socket身份；原生Ping/Pong、releaseControlResources/attachControl与desktopDetachedTtlMs分别管理通道存活及实例保留，行为见[架构](architecture.md#5-配置与初始限额)和[WS恢复](protocol.md#6-websocket) | `tests/desktop/core-config.test.js`、`desktop.test.js`、`ssh-lifecycle.test.js`、`ws-lifecycle.test.js` |
| `desktop/files/fileService.js`、[`desktop/files/fileLocale.js`](../../workspace/backend/desktop/files/fileLocale.js)、`desktop/tasks/taskRegistry.js` | discoverShortcuts（XDG真实目录、缺失/失败区分）、discoverFileLocale（固定有界只读locale探测及配置数据回退）；enumerateDirectoryBounded（READDIR协议EOF）、listDirectory（完整快照统计）、createEntry（排他创建/规范父目录/读回）、有界文本/流、写锁、提交/取消及清理台账 | `tests/desktop/desktop.test.js`、`file-locale.test.js` |
| `desktop/system/systemBridge.js` | helper启动/分帧、能力、持久网络checkpoint与配对挑战 | `tests/desktop/system-probe.test.js`、`network-recovery.test.js`、`challenge.test.js` |
| `desktop/system/networkInventory.js`、`systemBridge.js`；前端`src/features/desktop/shell/NetworkInfoPanel.vue`、`NetworkFields.vue`、`NetworkInterfaceTags.vue`、`networkPresentation.ts`、`WifiConnectionPanel.vue`、`DesktopSystemControls.vue`及`apps/TasksDiagnosticsApp.vue` | readNetworkInventory/parseNetworkInventory固定SSH采集、分项降级与并发合并；sortedInterfaces/usefulAddresses/currentNetworkLinks统一排序/筛选与核心IP，settingsInterfaceGroups仅供设置常用/虚拟系统分组，networkKeyFields/networkInterfaceTags统一字段摘要及Tag语义；三尺寸信息密度、设置字段前置与单卡原位展开、顶部按需详情、托盘/设置共用受保护Wi-Fi表单；设置/磁贴不轮询，托盘仅打开时30秒补读与显式刷新；Wi-Fi开关单独按事务能力禁用，原因只进诊断；restoreTrayPins一次迁移见desktopPreferences.ts | `tests/desktop/network-inventory.test.js`、`system-probe.test.js`、`network-recovery.test.js`；前端`network-presentation.test.mjs`、`files-app.test.mjs`筛选`network:`及身份用例、`contracts.test.mjs`的tray迁移、`shell-component.test.mjs`、`overlay-host.test.mjs`和类型检查；真实Ubuntu/六主题另行验收 |
| `desktop/helper/desktop_helper.py` | stdio、NM/BlueZ/PipeWire和GLib；metrics真实读取 | `tests/desktop/helper_readonly_test.py`（由`helper-readonly.test.js`调度）、`metrics.test.js` |
| `desktop/deploy/`、`desktop/bin/check-config.js` | 反代、systemd、helper安装、无监听预检；public-egress的buildEgressRules/runNft生成专属UID边界 | `tests/desktop/deployment.test.js`、`public-access.test.js`；授权后实机核对 |
| 根`tools/desktop-notices.cjs`、前端vite及后端build | 收集实际桌面依赖图许可正文并随产物发布 | `tests/desktop/deployment.test.js`和两端构建 |
| `workspace/backend/scripts/export-desktop-core.js` | `exportDesktopCore`白名单导出共享核心、校验相对依赖闭包及生产manifest/lock hash；不包含云启动/部署/用户数据，正式导出拒绝backend及根构建工具dirty | `tests/desktop/core-config.test.js`（配置隔离/静态闭包）；实际导出与双宿主回归仍待LC07 |
| `workspace/local-runtime/src/createLocalRuntime.cjs`、`src/main.cjs` | 本地宿主装配与受信stdio生命周期；核心从显式导出目录加载，不依赖相邻backend | `workspace/local-runtime/tests/`；当前实现状态见P-15，不代表可交付 |
| `workspace/local-runtime/launcher/`、`scripts/build-runtime.cjs`、`scripts/package-win.ps1` | Windows托盘、暂停创建/Job监管、来源校验及离线便携装配；入口与输入见[发布说明](../../workspace/local-runtime/release/README.md) | `tests/packaging.test.cjs`、launcher Go测试源码；Windows实际编译/原生和键盘验收待做 |
| `workspace/frontend/src/desktop-local/`、`src/api/localWeb.ts`、`src/features/desktop/transport/localWeb.ts`；`desktop.html`、`vite.desktop.config.ts`及独立构建脚本 | **旧网页退出交付、源码待撤下**：独立App/首页/账号/session/构建不再开发。共享`features/desktop/entry.ts`、Store/API/Runtime/APP及`stores/theme.ts`不能随之删除；counter兼容导出保持 | 旧`local-web.test.mjs/local-web-ui.test.mjs/local-web-build.test.mjs`只适用旧对象，不是direct证据；移除/主站回归见P-15 V14-32 |
| `workspace/local-runtime/src/webHostPolicy.cjs`、`runtimeHostPolicy.cjs`、`auth/webAccounts.cjs`、`db/webAccounts.cjs`、`http/webRouter.cjs`及`http/staticWeb.cjs` | 旧网页listener/cookie/账号/静态装配待撤下，旧数据不清空；共享真实socket来源分派继续作为映射切口。范围见[架构](architecture.md)，不把旧账号作为新映射密钥运行依赖 | 旧web/static测试结果保留其适用范围；新固定目标/映射身份/生命周期断言见V14，尚未执行 |
| 根`tools/desktop-build-integrity.cjs`、`tools/desktop-production-lock.cjs`；local-runtime `scripts/verify-portable.cjs` | `verifyFileManifest/assertNewOutput/gitSource`封闭清单、路径隔离及来源；生产锁与已安装可达图核对，物化为无链接便携树；完整规则见[P-15构建规格](../plan/system-desktop-terminal/local-connection/04-windows-release.md) | local-runtime `tests/packaging.test.cjs`；扩展`tests/build.test.mjs`、`archive.test.mjs`，不替代Windows实际安装树验证 |
| `workspace/browser-extension/src/` | PagePort、统一HTTP队列/取消排空、租约/续期、WS/ACK、下载摘要及内部设置 | `tests/bridge.test.mjs`、`tests/lifecycle.test.mjs`；不证明Chrome来源/原生POST下载 |
| `src/features/desktop/transport/`、`src/api/localDirect.ts`、`src/api/desktopBridge.ts`、`src/api/desktop.ts` | cloud/local-extension/local-direct/local-web通道分派；`parseLocalDirectAddress/validateDirectPath/localDirectRaw/localDirectHttp`执行严格回环与RFC1918地址及路径白名单、独立无网站中间件请求与原始流下载；`LocalDirectDesktopTransport`管理私有内存token、单飞续期、迟到回执原origin回收、WS派生及`prepareDownload/startDownload`流式保存；`captureDesktopRequestContext`固定原身份/通道、云档案固定网站。local-web待撤下；后端宿主与原生管理见[08](../plan/system-desktop-terminal/local-connection/08-direct-connection.md) | `local-transport.test.mjs`、`contracts.test.mjs`、`connection-panel.test.mjs`覆盖前端direct校验/准入/目标核对/流式保存替身；后端listener及真实浏览器V14待执行 |

`src/`缩写在本表中均指frontend；backend文件按现有CommonJS风格组织，前端TypeScript禁止any。禁止把文件/系统业务逻辑塞入WindowController或Pinia action；界面请求不拼任意shell命令。

## 3. Terminal 参考迁移矩阵

用户指定参考仓库`/home/chery/dev/cheryClaw`。以下来自前期核心源码核对，未在本轮运行其测试；外部路径不是本仓库长期依赖，正式实现不得在运行时import该绝对路径。

| 参考入口/行为 | 本期处理 | 验证 |
| --- | --- | --- |
| `apps/backend/src/service/terminal/manager.ts:createTerminal`，ssh2 shell+PTY | 迁移交互行为；新协议以desktop/connection/terminal为身份 | V-TERM创建、输入、退出 |
| manager输出切块、2MiB拥塞处理 | 保留有界/背压目标，新增应用ACK；字节跨块不破坏UTF-8 | V-TERM慢消费者、多字节 |
| owner按WebSocket绑定，断开dispose | 新增user+sid+desktop+connection绑定，WS断开不恢复旧shell | V-AUTH/V-OWNER |
| 每owner4/global32、30分钟无输入清理 | 上限在架构集中定义；不沿用“无输入就杀长命令” | 长时间无输入但有输出不退出 |
| `terminal/handler.ts`、`message/schemas.ts`要求chatId/local/SSH | 不迁移chatId/workspace/local PTY分支 | 新protocol fixtures无chat依赖 |
| host key首次自动TOFU | 替换为显式确认和变化阻断 | 未确认前无凭据发送 |
| `useWorkbenchTerminal.ts` xterm/FitAddon/ResizeObserver/inputQueue | 迁移行为，分离最小化与销毁，输入队列有界 | 反复最小化/restore不重复PTY |
| composable卸载close、finally清秘密 | 保留清理原则，按统一关闭守卫执行 | 保存失败不能先卸载窗口 |
| `terminal/presets.ts` localStorage及同处加密key | 不复制秘密保存机制；档案服务端只保存非秘密 | 无SSH密码进入localStorage |
| `utils/secretStore.ts` AES-GCM文件，注释为混淆级防护 | 首期不持久保存SSH凭据，不引入凭据池 | 数据库/日志/请求路径扫描 |
| `utils/sshHostStore.ts`读失败返回空信任 | 新信任仓储读失败阻断，不当首次连接 | 损坏数据库不重做隐式TOFU |
| `test/service/terminal/manager.test.ts`测试SSH server | 借鉴隔离测试对象/断言，不假称现有测试覆盖新协议 | owner、指纹、取消/ready竞争 |
| workspace只读浏览/文件读取 | 不是本期上传/编辑实现；按SFTP新写可写语义 | V-FILES/V-EDIT/V-TRANSFER |

参考仓库package标ISC但前期未发现独立LICENSE文件；本期未复制其源码或测试正文。实际发布依赖的许可与通知方式唯一见[技术决定](technology.md#21-实际采用依赖与许可)，不把package一个字段当完整授权证明。

## 4. 开发顺序与并行边界

任务状态/复杂度只在[计划台账](../plan/system-desktop-terminal/README.md)维护。

1. **D00 接入与环境基线：** 固定依赖/许可、确认现有改动、核验关键库API，建立自动测试发现入口，准备目标采证卡。
2. **D01 协议与身份底座：** sid迁移、内部核验、独立desktop app/db、schema和错误/幂等设施；协议fixtures先形成。
3. **D02 桌面与窗口：** 路由、AppRegistry、关闭守卫、窗口几何/焦点、小屏、主题，先接可控测试adapter。
4. **D03 SSH与Terminal：** 指纹/密码分阶段、连接取消、WS票据/背压、xterm与PTY闭环。
5. **D04 文件浏览与查看：** SFTP能力、完整目录会话缓存、元数据、文本编辑、图片查看与独立属性工具。
6. **D05 编辑与传输：** CodeMirror、版本冲突/提交、分块上传、浏览器下载、任务中心及清理。
7. **D06 Ubuntu helper：** 安装manifest、stdio/GLib、只读诊断、能力分层与测试provider。
8. **D07 系统动作：** NM checkpoint、BlueZ Agent、目标用户音量，和任务/挑战协议集成。
9. **D08 发布与运行材料：** build产物、独立启动、反代、配置检查、CLI安装材料；不会自动启动/部署。
10. **D09 综合验证与用户验收：** 需求逐项对照、自动检查、经授权真实设备及wan交互验收、反馈修复后审批。

D02与D06可在D01契约稳定后独立推进，但本轮没有分配子agent。共享`api/desktop.ts`、协议schema、package/lockfile、认证路由和构建脚本由当前执行者串行整合，不能通过各自复制接口避免冲突。

## 5. 测试与发布入口

根`test:frontend`执行原`tests/entrance.test.mjs`及`tests/desktop/*.test.mjs`；backend `test`执行原`tests/auth.test.js`及`tests/desktop/*.test.js`。新增测试放对应发现范围；仍使用根`npm run test:frontend/test:backend`为统一入口。

前置配置/入口增改删与搜索、真实memory router跨页attempt延续、密码唯一输入与清理、内部切页缓存、在途取消/失败阻止跳转及真正离开守卫，见前端`tests/desktop/connection-panel.test.mjs`；工作区内联登录/断线草稿与真实任务栏SFC分组，见`shell-component.test.mjs`。这些是非DOM renderer，不代替浏览器视觉、原生键盘或焦点验收。**【强制防OOM红线】** 非DOM `createRenderer` 测试必须遵守[项目协作规范](../../AGENTS.md#7-项目协作规范)的内存安全红线：节点 `parent` 引用必须设为 `enumerable: false`（或用 `WeakMap`）并在 `remove` 时清空，断言节点存在性必须使用 `Boolean(node)` 等原始值，严禁将节点对象直接传入 `assert` 触发 `node:test` IPC 跨进程无限克隆，且测试脚本必须固定携带 `--max-old-space-size=1024 --test-concurrency=2`。store取消与ready竞争、身份对应保存、测量预留空间见`contracts.test.mjs`；地址/端口保护与UID规则见后端`tests/desktop/public-access.test.js`，离线配置迁移预检见`deployment.test.js`。六主题令牌文字对比度继续由前端`entrance.test.mjs`覆盖。

backend build复制desktop运行目录、环境模板及部署示例，生成生产manifest、根锁导出的pnpm锁和桌面依赖许可通知；发布包具备`start:desktop`。Vite产物保留按需APP/语言包和同名通知。完整操作见[部署指南](deployment.md)。现有deploy会递增版本、rsync及远端重载，不能当无副作用构建验证。

文件界面与上传面板的实际SFC回归在`tests/desktop/files-app.test.mjs`，覆盖预取首屏/七项快捷、迟到home不覆盖导航、共享缓存更新、拖列宽/三态排序不读取、本地分页/筛选/隐藏、刷新失败保列表、类型打开/独立属性/连接隔离及原投放/创建/上传阶段。`file-session.test.mjs`验证完整分页、刷新竞争、并发读写及清理；`contracts.test.mjs`覆盖工具窗口复用和队列/创建关闭守卫。后端`tests/desktop/desktop.test.js`与`file-locale.test.js`覆盖XDG/语言/探测失败、READDIR、统计及创建事务。非DOM节点遵守同一防OOM红线，真实拖拽、选择、六主题与SFTP仍按人工卡验证。

共享菜单回归在`tests/desktop/overlay-host.test.mjs`，挂载实际`layout.vue`与`DesktopOverlayHost.vue`、使用真实`contextMenu`状态：验证兄弟节点共享父域、任务栏边界传播、实测尺寸夹紧、打开期间替换、可见视口/内容变化重定位、方向键/Escape/外点/回焦、模态隔离和开始菜单边界。另检查编译后样式的表面/滚动/单行约束与六主题成对文字色值7:1；尺寸测量仍是替身，不等于真实浏览器视觉或原生焦点验收。

## 6. 开工与交接自查

执行者按需求→模块规格→协议→开发映射→当前任务读取。必须能说明：哪个对象拥有SSH、最小化为何不卸载、文件何时算保存、网络回执丢失如何恢复、退出如何撤销sid、哪些真实环境尚未核实。

实现途中若发现hostVerifier暂停、SFTP原子能力、浏览器下载、NM checkpoint或无头音频条件不成立，停止该受影响链路并登记计划；不改用自动TOFU、删除后写入、Blob大文件、无限sudo或假设备状态来凑通过。
