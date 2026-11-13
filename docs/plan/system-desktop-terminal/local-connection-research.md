# 本地连接与浏览器扩展：最低开发成本调研

**文档创建时间：** 2026-11-08T21:19:27+08:00

> 性质：P-15前期调研快照，保留候选比较与原始证据，非现行开工规格。源码与外部资料查阅日期：2026-11-08。用户随后已确认复用后端核心并完成平台/身份/分发选择，当前决定与详细执行入口唯一见[开发计划](local-connection/README.md)。本文下述“待确认/推荐”记录当时调查状态，不得覆盖后续已确认决定；项目登记见[Monorepo 指南](../../guides/monorepo.md)。

## 1. 结论与适用范围

**在保留现有网页、采用浏览器插件和免安装本地程序的条件下，推荐本地运行现有桌面后端核心，插件只做传输适配。** SSH/SFTP、PTY、远端文件事务、任务及 helper 调用仍由 Node 执行；前端继续消费既有业务 API/事件。不要为缩小本地程序职责而把 SSH/SFTP 重新搬到浏览器。

这是基于源码复用面的成本判断，不是实测工期或“已跑通”结论。完整 Windows/浏览器链路尚未验证，身份语义及最低浏览器版本仍需选择。

用户已明确：

- 目标是绕过慢公网中转，访问本机网络可达的 SSH 目标，尽量复用当前前后端。
- 接受免安装本地程序与浏览器插件，期望 Windows 通知区域常驻、后台运行和键鼠退出。
- 插件和本地程序各设独立分支及 `workspace/` 项目；本轮只做前期文档规划，不做开发。

早先“本地仅 TCP 转发”是被重新评估的候选，不作为最终批准边界。推荐方案的本地程序会处理 SSH 明文业务与认证，不是透明 TCP 桥。网站仍提供网页、账号和可选云档案；SSH/终端/文件正文经本机直达目标。

**更少组件的有效备选：** 网页直接访问本地 HTTP/WS 服务，可以省去整个插件及消息复制；若用户不再要求插件、且目标浏览器的本地网络权限与下载路径验证成立，它可能比推荐组合更便宜。不能仅凭 HTTPS 页面就断言此路不通，也不能在未测试时保证跨浏览器可用。

## 2. 调研方法与当前源码基准

主要未知是“哪一层已有可复用实现，以及迁移后哪里失去原来的前提”。采用职责比较与端到端路径核对：连接→身份→HTTP/WS→上传/下载→退出，再用官方能力资料核实扩展与 Windows 的边界。本轮只读源码/资料及编写文档，没有运行原型、启动服务、连接真实 SSH 或安装依赖。

调查对象是**当前含未提交改动的工作区**，而非仅 Git HEAD：

| 工作区 | HEAD | 影响 |
| --- | --- | --- |
| 根 `monorepo` | `6487e8f7c22d6f53822d589189c943aaf694ab16` | 既有文档与计划有未提交变化 |
| `frontend` | `050384990af13237112dac49d64a3760369bb069` | 桌面 API、runtime、store 等大量文件未跟踪 |
| `backend` | `3dcfa7b97dca6519a1130e5ffcd0b57a79009e64` | `desktop/` 与相关测试未跟踪 |

后续发布必须先确定纳入版本控制的源码基准；从上述 HEAD 单独检出不能得到本次调查的全部能力。本轮未替用户提交这些工作。下表行号是调查快照，稳定定位依靠路径和符号。

### 2.1 可复用能力与实际切口

| 当前能力及证据 | 放置建议 | 必要适配与复用限制 |
| --- | --- | --- |
| [`desktop/app.js`](../../../workspace/backend/desktop/app.js) L36–121，`createDesktopApp` 组装连接、文件、任务、系统和 WS；支持 `resolvedConfig/db/directIntrospect` 等注入 | 本地复用组装及核心服务 | 内部直接创建 repository，尚不是独立发布的通用库；来源策略和云配置仍耦合 |
| [`connectionManager.js`](../../../workspace/backend/desktop/ssh/connectionManager.js) `startAttempt` L376–434、`ssh2.Client.connect` L508起 | 本地执行 SSH、主机核验、PTY、资源回收 | 保留连接状态和错误语义；目标策略需使用本机控制端点配置 |
| [`fileService.js`](../../../workspace/backend/desktop/files/fileService.js) `createDownload` L1944起、`streamDownloadContent` L2070起及上传流程 | 本地执行 SFTP、版本冲突、分块与流式传输 | 传输进程换位置，文件事务无需重写；取消、票据和身份仍须贯通 |
| [`systemBridge.js`](../../../workspace/backend/desktop/system/systemBridge.js) L394、L568，`conn.client.exec` | 本地调用远端 Ubuntu helper | helper 运行在 SSH 目标，Windows 无须安装 Ubuntu D-Bus/Python 栈；目标已有依赖仍然需要 |
| [`wsServer.js`](../../../workspace/backend/desktop/ws/wsServer.js) `createDesktopWsServer`、事件序列、身份周期检查、终端 ACK | 本地复用 JSON 业务协议 | 插件转发消息而非实现 SSH；网页消费完成之前不能提前确认终端输出 |
| [`api/desktop.ts`](../../../workspace/frontend/src/api/desktop.ts) L297–390，`desktopRequest`/`accountRequest` | 网页集中增加传输适配 | 云档案请求与运行请求已经可区分；保持响应头、状态、错误类型及取消，不只转发 JSON data |
| [`DesktopRuntime.ts`](../../../workspace/frontend/src/features/desktop/runtime/DesktopRuntime.ts) L187–275、L428–463 | 网页保留事件处理与生命周期 | WS URL 和下载表单硬编码同源；需分别替换连接通道和下载发起器，不能只改 API baseURL |
| [`stores/desktop.ts`](../../../workspace/frontend/src/stores/desktop.ts) `initializeDesktop` L521–562、`loadConnectionProfiles` L572起、`createConnectionAttempt` L796起 | 网页保留流程、档案和关闭守卫 | 当前自动按网站登录选 account/guest；本地运行身份必须单独适配，云 profileId 不能直接交给本地库 |
| [`sqlite.js`](../../../workspace/backend/desktop/db/sqlite.js) L1–8，`createDesktopDatabase`；[`backend/package.json`](../../../workspace/backend/package.json) L5–32 | 本地保留存储实现 | `better-sqlite3` 是原生依赖；锁定 Node22 兼容版本和 Windows/CPU 对应二进制，不能只发一个 JS |
| [`desktop/bin/www.js`](../../../workspace/backend/desktop/bin/www.js) `startDesktopServer`、`app.shutdown()` | 参考生命周期，另设本地启动入口 | 现入口执行云部署校验；不直接给用户运行生产站点配置、PM2 或 Linux systemd 脚本 |

前端桌面组件已通过 API/runtime 访问业务。调查未发现需要重写窗口、Terminal 仿真、编辑器或文件列表的证据；少量界面仍需展示所选传输及不可用原因。完整功能兼容只能通过后续回归与实机验证确认。

## 3. 有效候选与成本比较

比较顺序：保留使用流程与功能→复用代码→新增协议/平台依赖→验证及长期维护。没有可靠工时样本，不给虚构人天或复用百分比。

| 候选 | 复用与新增工作 | 代价、适用条件与结论 |
| --- | --- | --- |
| A. 纯 TCP↔WS 本地桥 + 插件 + 浏览器 SSH/SFTP | 本地桥简单；需浏览器 SSH 实现，重接 PTY、SFTP、helper、主机信任、事务及生命周期 | 总体成本高。现有 `ssh2` 面向 Node，不能靠更换 socket 即视为浏览器可用。仅在硬性要求本地不可理解 SSH 时继续选型 |
| B. 本地复用桌面后端 + 薄插件 + 原网页 | 重用 SSH/SFTP/API/事件与 UI；新增本地身份/配置、插件通道、便携托盘 | **保留插件条件下推荐**。主要成本在边界适配，仍需跨进程取消、背压及浏览器生命周期验证 |
| C. 本地复用桌面后端 + 网页直接 HTTP/WS | 与 B 共用核心，可省插件消息、发布和安装 | 组件最少；需本地网络权限、来源/CORS、混合内容及原生下载实测。浏览器支持范围未定，不把它排除为“不可能”；放宽插件要求时优先比较 |
| D. 全站前后端本地运行、浏览器访问 localhost | 能复用站内相对路径，省跨源中转 | 增加前端发布副本、账号/OIDC/云档案配置与更新；改变当前网站入口。若接受完全本地网页可再评，不是本轮首选 |
| E. 插件 Native Messaging + 本地核心 | Node 仍可复用；传输改为 stdio JSON | Windows 需注册 host 路径/注册表，便携目录搬迁需处理；消息大小限制与二进制编码增加工作，不优于本机 HTTP/WS |

独立云 Relay 或 VPN 若仍让文件正文经过慢服务器，不能解决本次瓶颈。通用 TCP 代理、自动升级器、完整桌面客户端及跨浏览器兼容层均非降低首版接入成本的必要条件。

## 4. 推荐职责与数据流（待确认）

```text
公网网站：现有网页 / 网站登录 / 云端无密码档案
                     │
网页原业务 UI ── transport 适配 ── Chrome 扩展
                                      │ 本机 HTTP + WebSocket
                               本地 Node 桌面核心
                                      │ SSH / SFTP / exec
                                  SSH 目标机器

下载正文：目标 → 本地核心 → 浏览器下载引擎 → 用户文件
          插件只发起下载及关联状态，正文不走网页消息通道
```

| 层 | 建议负责 | 复用边界 |
| --- | --- | --- |
| 网页 | 原界面、配置/密码输入、指纹确认、事件消费、上传队列、关闭/草稿守卫；选择当前 transport | 云端档案仍用网站认证；运行请求走当前选定通道，不全局替换 fetch/WebSocket |
| 插件 | 允许网站的外部 Port、版本协商、请求关联、HTTP/WS 适配、分块二进制、下载发起/状态 | 不做 SSH/SFTP，不实现第二套业务状态机；不接受任意 URL 代理请求 |
| 本地项目 | 配对/本地身份、loopback 配置、复用核心装配、数据路径、进程/托盘及发布包 | 通过核心执行 SSH/SFTP；不另复制维护文件服务和连接状态机 |
| backend 项目 | 继续拥有可复用桌面核心与现有云宿主；按需增加宿主注入点 | 云端行为不因本地模式自动放宽；共享修复在同一源码 owner 完成 |
| Ubuntu 目标 | sshd、现有 helper 与相应系统服务 | 本次不新增设备代理或改变系统操作语义 |

不能承诺“公网服务器无法读取网页中任何秘密”：推荐链路让 SSH 密码、终端与文件正文不经云 API，但网页仍由网站提供，运行中的网页、扩展和本地核心都处于信任边界。云档案中的地址/用户名仍可能上传；应准确说明“数据路径改为本机直连”，而非零知识或对网页供应方端到端保密。

## 5. 必须适配的关键链路

### 5.1 HTTP 与业务响应

在 `api/desktop.ts` 集中选择云端/本地运行 transport；`accountRequest` 仍走现有 `tServe`，其他已有 API 函数保留参数和 DTO。云路径继续采用项目 `serve/tServe` 模式；扩展只是受控传输适配，不把每个 APP 改成直接调用 Chrome API。

插件请求包装应关联 `requestId`、通道版本、当前页面/会话、方法及允许的相对路径；响应携带 HTTP 状态、所需响应头、业务正文或受限二进制。`FormData`、`AbortSignal`、原生 `Response` 不直接当作可序列化消息对象：上传重建表单，取消使用请求关联消息，响应在网页端还原语义。未知路由、非法方法/头、外部重定向及绝对 URL 拒绝，防止适配器变成通用代理。

`previewRemoteBinaryFile`（`api/desktop.ts` L723起）也经过该入口：图片预览可在已有大小上限内传递二进制并还原 Blob，不能只验证 JSON/上传就宣布全部文件功能可用。

### 5.2 本地身份与网站身份

当前 `introspectClient.js` L3–53 已支持 `directIntrospect`；Guest 前缀先进入现有访客分支。缺省云路径 L55–83 依赖 `AUTH_INTERNAL_SECRET` 调内部认证接口。**不能把站点内部共享秘密随本地包发布，也不能把浏览器自报网站 userId 当作可信身份。**

候选与推荐：

| 方式 | 成本与行为 | 判断 |
| --- | --- | --- |
| 本地直接复用 Guest 会话 | 改动少；登录用户也按本地临时访客运行，主机信任不能自然持久化 | 可用于后续最小实验；若正式采用会改变登录用户体验，须确认，不能偷偷降级 |
| 本地配对身份适配，经 `directIntrospect` 返回核心需要的 owner/session/expiry | 新增小型凭证与会话适配，可重用资源归属、HTTP/WS/下载核验 | **推荐产品方向**：本地主体由本地服务签发，配对证明调用权；不复制网站账号系统 |
| 本地继续强依赖网站账号核验 | 若无合适公开核验入口，需要新增站点授权协议，影响离线能力 | 为了最低成本不优先；不能滥用现有仅服务间内部接口 |

推荐的配对凭据由插件持有、网页不获得长期密钥；本地会话按页面连接隔离，稳定主体与短期 sid 分开。配对流程、凭据保存/撤销、续期及信任持久化范围仍需在终版确定。`directIntrospect` 是切口，不是已经实现的本地认证器；其错误映射、返回字段、幂等 HMAC 密钥也要适配，不能让本地运行依赖开发默认 secret。

当前网页网站账号切换有旧资源清理。建议保留这种操作结果：切换时关闭旧页面的本地运行会话，再建立新上下文；网站账号不是本地 owner 的鉴权依据。本地离线时是否仍允许已配对用户继续运行，以及远程网站登出是否应强制撤销本地连接，是待确认的产品语义，不能声称自然继承现有站点 sid 撤销保证。

### 5.3 档案与主机信任

`stores/desktop.ts` 已将档案内容展开为 host/port/username，但目前只剥离 `local_` ID；本地核心收到云 `profileId` 后会在**本地 SQLite**查找（`connectionManager.js` L402–417），必然不等同于云端那条记录。

最低成本做法是：云档案 CRUD 继续留云；连接本地运行时使用已解析的地址、端口、用户名和 `rememberHostKey`，不把云 profileId 交给本地 repository。档案 ID 可在网页保留为展示关联，不承担本地授权。不要为解决这个问题同步整张云端档案表。

主机信任不是普通配置：建议云端和本地分别核验/保存，首次切到本地可能需重新确认指纹；不静默复制云信任。究竟按配对浏览器、本地用户还是网站账号分区，需与 5.2 一并决定。访客仅会话信任及账号持久信任的现行云行为仍由[连接规格](../../desktop/connection-terminal.md)维护。

### 5.4 WS、心跳、背压与多标签页

保留现有 `{v,type,seq,payload,...}` 事件及一次性票据，插件持有真正的 WebSocket，网页持有 Port 包装通道；不尝试跨进程传递原生 WebSocket 对象。

- `DesktopRuntime` 当前每 15 秒发送业务 ping（L234–242）；Chrome116起 WS 收发可延长扩展后台空闲期，但后台页定时器可能节流，不能只靠纸面间隔证明保活可靠。
- 若插件承担传输保活，需要另有页面存活租约；页面/Port 消失时释放其资源。不能把插件保活等同于用户页面仍存在。
- 终端 `terminal.ack` 仍由网页实际消费后产生。插件多了一层缓冲，需有界队列、发送确认/背压及超限处理；仅看 Node 的 `ws.bufferedAmount` 无法反映扩展到网页的积压。
- 页面上下文、desktopId、operationId 与 Port 归属绑定；不让一个标签页取消另一个标签页的请求。网站退出/切换、页面刷新及迟到回执沿用 generation 隔离思路。
- 扩展重启或 WS 断开后先查询桌面/任务状态。核心仍存活时可按既有协议尝试重绑定；本地进程重启、会话已撤销时必须重新建立 SSH，不把新会话伪装成旧会话。终端输入和写文件动作不可盲目重放。

### 5.5 上传：重用分块，不整体缓冲

当前 `uploadSingleChunk`（`api/desktop.ts` L758–776）提交 `offset/sha256/chunk`。保留已有分块大小、校验、offset 回执及 complete 流程：网页读取一块→插件接收二进制→重建 FormData→本地 HTTP→原 SFTP 服务。

Chrome148起可 opt-in `message_serialization: "structured_clone"`；外部网页通道随扩展序列化方式适配，支持二进制复制，**不支持 transferable 零拷贝或 SharedArrayBuffer**。建议首版以此为候选基线，避免维护 Base64 分支；若用户必须支持旧浏览器，再明确编码与内存预算。Edge/其他 Chromium 发行版支持须单独核实，不从 Chrome 版本推定。

页面取消必须关联插件 AbortController，再走现有任务取消语义；请求 abort 不等于远端事务已回滚。回应丢失时查任务/offset，保留幂等键，不能新建同名传输掩盖未知结果。内存按分块和受限在途请求增长，不按整个文件大小增长。

### 5.6 下载：浏览器下载引擎直取本地流

当前链路是 `createDownloadTicket`→`DesktopRuntime.triggerBrowserDownload` 创建同源 POST 表单→`app.js` L912–926 接收 ticket→`streamDownloadContent`。票据一次性消费，且内容请求重新 introspect 原所属会话（`fileService.js` L2070–2116）。

推荐插件使用 `chrome.downloads.download`：

1. 网页经本地 transport 创建下载任务/票据。
2. 插件由受控 operationId 组装固定 loopback 路径，以 POST 表单编码正文传 ticket；需要的内容类型头按 downloads API 允许范围设置。
3. 浏览器下载引擎直接读取本地 HTTP 响应，保留 SFTP→HTTP 背压和文件名响应头；不把文件下载成插件/网页整块 Blob。
4. 插件关联 downloadId 与 operationId，观察 `downloads.onChanged` 的完成/中断；浏览器取消同步查询/取消核心任务。

API资料确认支持 POST、字符串 body、受限 headers 和 saveAs，但 **loopback 下载时的 Origin/Fetch Metadata、内容类型解析、权限、票据消费和错误呈现尚未实测**。获取 downloadId 只证明请求已发起；服务端写完响应也不证明用户磁盘文件最终成功。浏览器可能将 HTTP 错误正文保存为文件，实验须覆盖失效票据/服务端错误，不能只测试成功返回 200。

如果这个路径被目标浏览器策略阻断，应返回下载设计比较受控本地下载页面等备选，不默认新增大文件 Base64 或无上限 Blob 回退。单次票据已消费后不能让下载管理器无限重试同一 ticket；重新发起先核对旧任务并申请新票据。

### 5.7 来源、地址与本地配置

`app.js` L153–167 目前拒绝不在允许集合的 Origin，也无条件拒绝 `sec-fetch-site: cross-site`。`config.js` L387–398 只接受 HTTP(S) 前端 origin；L484–499 校验云内部认证与部署字段。直接加扩展权限或更改端口不足以让现有服务本地可用。

建议由本地宿主提供独立配置/来源策略：绑定 loopback，固定可配置端口、严格 Host/扩展 ID/允许网站及有效凭证，保留资源所有权。扩展 host permission 不能代替本地服务校验；无 Origin 请求不能仅凭“来自本机”就认为已授权。downloads API 的实际请求头决定票据路由的具体例外，例外仅属于本地宿主，不放宽现有云宿主。

目标 SSH 地址按**本机** DNS/路由解析，保留当前解析后/实际端点核验能力；保护本地控制服务及相应受限端点，不能照搬云服务器固定 IP 或 Linux nft 规则。回环、LAN、IPv6、自定义 SSH 端口的具体本地策略在终版确定。不要使用 CORS `*` 或停用全部来源保护来试图降低接入成本。

## 6. Windows 便携包与托盘

### 6.1 首版建议

建议先做“免安装文件夹”，包含：随包 `node.exe`、本地入口/可打包的 JS、所需依赖/原生 SQLite 二进制、小型托盘/隐藏启动组件、图标与许可材料。用户解压后双击入口，不要求本机安装 Node、npm、编译器或全仓源码。

Node 标准库无托盘 API。Windows 提供 `Shell_NotifyIconW`；`node-systray` 证明可用 Node 与 Go 原生辅助进程组合，但本轮未确认该库版本、维护状态、许可证与具体 Windows 支持，不将它锁为最终依赖。可先验证成熟辅助组件；只有退出/隐藏启动不可满足时才评估自建启动器，避免一开始引入另一套 GUI 框架。

`node.exe + 一个 JS` 对纯 TCP 桥足够简单，**对复用当前桌面后端不够**：`better-sqlite3` 是原生 `.node` 模块，`ssh2` 及可选加速依赖也需按实际锁文件处理。按目标 Windows 架构准备匹配运行时的发布包；Linux 的 node_modules 不能原样复制。现有 Node22 基线优先复用，发布前核实支持周期、补丁与依赖兼容，不为 SEA 自动升级整个站点。

SEA 可以作为后续发布优化，但不能消除原生模块、托盘、文件释放和签名处理。首版追求单 EXE 并不会降低全链路开发成本。

### 6.2 建议生命周期及失败结果

| 场景 | 候选行为与需要验证的结果 |
| --- | --- |
| 双击启动 | 核对数据目录、依赖和端口，服务就绪后托盘才显示运行；隐藏控制台需要启动器支持，不能依赖普通 bat 声称无窗口 |
| 重复启动/端口被占 | 识别本产品已有实例并提示；其他程序占用时明确失败，不随机连接错误服务，不静默扫描大量端口 |
| 后台运行 | 无业务窗口也能工作；托盘可用鼠标及键盘打开菜单。图标可能被系统收纳，不能保证强制常显 |
| 托盘退出 | 停止接收请求、关闭本产品 SSH/传输/WS、调用核心 shutdown、关闭 HTTP/SQLite、回收辅助进程；设有界退出期限，不结束无关 node 进程 |
| 崩溃/休眠恢复 | 插件报告不可用，旧 SSH/票据不能假装恢复；持久任务中的未知系统动作按现有机制核对 |
| 数据与升级 | 建议可执行包与用户数据分离，默认用户可写目录；明确主机信任/配对/日志位置。是否支持随包移动数据由用户决定，不自动复制云数据库 |

最低托盘交互可收敛为“状态、打开网站、退出”；菜单不是本轮确认的 UI 设计。后台常驻不等于页面关闭后继续保留任务，页面释放与任务生命周期仍按第5节和后续确认执行。

## 7. 项目与共享代码组织

两个新增项目名称为 `browser-extension`、`local-runtime`，分支同名。实际目录、unborn 状态与手动挂载边界统一见[项目登记](../../guides/monorepo.md#1-仓库结构)，各项目 README 只维护自身边界及入口，本文是本轮跨端调研唯一正文。

建议后续源码归属：

- `backend` 维护桌面核心和云宿主；先利用现有 `createDesktopApp` 注入点，仅抽出阻碍本地宿主的配置/身份/来源切口，不先做大规模框架化重构。
- `local-runtime` 维护本地宿主、托盘、凭据/数据路径和发布装配，**不长期手工复制一套 desktop 核心**。
- 首版可由构建流程从固定 backend 提交/版本带入核心；构建记录核心版本、锁文件和许可。长期需要独立发版时再抽成后端拥有的内部包，不必为此新增第三个项目。
- 开发/构建可以使用相邻 worktree，但用户发布包必须自包含，不能在运行时引用 `../backend/desktop`。
- 前端 `transport` 及 DTO 继续由 frontend 管理；插件只共享必要的桥接契约，不把网页全部依赖装进插件。
- 跨端版本需要握手协商，至少区分桥接协议与核心业务协议；不兼容时明确要求更新，不静默连错云服务。

当前 setup、pnpm workspace 与根命令仍只接入 frontend/backend。以后真正初始化两个工程时，才修改 `scripts/setup.mjs` 的 `SUB_PROJECTS`、`pnpm-workspace.yaml`、包 manifest/锁文件及统一构建验证入口。现在不能运行不存在的插件/本地构建命令，也不把占位 README 当成已初始化功能工程。

## 8. 后续验证与实施依赖（尚未执行）

先完成第9节选择，再申请最小实验。实验对象建议 Windows 实机、选定 Chrome 版本、HTTPS 网站 origin 和授权的可丢弃 SSH 目标；不因本轮文档任务默认拥有运行或设备访问权限。执行者负责搭建经授权的材料和采证，wan 提供环境/目标与人工反馈。

| 次序/验证对象 | 方法与可观察标准 | 失败影响 |
| --- | --- | --- |
| V-L1 本机 HTTP/WS 边界 | 真实扩展外部 Port→固定 loopback HTTP/WS→认证→业务事件；记录 Origin、Host、Fetch Metadata、版本和权限状态；允许入口成功，非允许入口拒绝 | 决定 B 的来源策略是否可行；不能通过全局放开解决 |
| V-L2 下载关键路径 | POST ticket 原生下载，小文件核对内容、大文件核对内存/进度；覆盖失效票据、取消、响应错误、端口不可用及扩展重启后的状态关联 | 决定是否保留 downloads API；失败时返回传输方案 |
| V-L3 上传/预览与背压 | 多块上传核对 offset/hash/最终文件；取消、回执丢失、预览二进制；终端大量输出且页面消费变慢，确认队列有界和 ACK 不抢跑 | 决定消息序列化/最低版本与流控设计，不能用小文本成功代替 |
| V-L4 身份、档案与主机信任 | 网站登录/访客/退出切换、多个页面/浏览器、云 profileId 转换；本地凭据撤销覆盖 HTTP、WS、下载，指纹变化仍阻断 | 决定本地主体与持久信任契约能否保持预期体验 |
| V-L5 生命周期 | 页面冻结/关闭、后台30秒以上空闲、休眠、扩展重载、本地重启；确认状态恢复/失效、资源清理，无输入重复与旧回执污染 | 修正保活与恢复，不承诺透明恢复所有 SSH |
| V-L6 Windows 发布 | 无 Node/npm 的目标 Windows 机器解压双击；中文/空格路径、SQLite 加载、隐藏启动、重复启动、键鼠退出、无遗留子进程 | 决定托盘/启动器与打包方式，不把 Linux 构建当 Windows 验收 |
| V-L7 现有行为回归 | 沿[现有验证入口](../../desktop/verification.md)复用连接/PTY/SFTP/helper/任务测试；以后新增宿主/插件专属验证入口，验证云路径未被本地配置影响 | 核心可复用性须以双方通过为准；helper 实机另需 Ubuntu/硬件权限 |
| V-L8 不走慢公网与实际收益 | 在同一授权目标/文件下比较云通道与本地通道；核对连接端点、网络路径、耗时及资源，不记录密码/正文日志 | 无性能数据前只主张路径绕开云端，不承诺固定吞吐倍数 |

未来实施顺序建议：固定源码基准与接口终版→最小链路实验→backend 宿主切口/本地运行→插件通道→frontend transport→文件与生命周期→Windows 包→集中回归与人工验收。共享 `api/desktop.ts`、runtime、store、backend app/config/auth 的改动应按依赖顺序接入，不在四个项目各维护一个不兼容协议。

现有自动命令见 [AGENTS.md](../../../AGENTS.md)；未来执行任何 Node 测试仍保留项目内存/并发上限。上述 V-L 项全部待执行，本轮文档检查不构成任何一项功能通过。

## 9. 未决问题与开工前检查点

| 决定 | 调研建议 | 影响与下一责任人 |
| --- | --- | --- |
| 是否采用本地 SSH/SFTP 核心而非纯 TCP | 采用 B，复用现有核心 | wan 确认职责；若仍硬性限制 TCP，返回浏览器 SSH 选型，不能沿 B 开发 |
| 插件是否必须、最低浏览器范围 | 保留插件则候选 Chrome148+；若可省插件则先验证 C | wan 决定产品环境；执行者核实具体发行版，不先做全浏览器兼容 |
| 本地身份/信任/离线与网站退出语义 | 配对身份与网站云档案分离，本地信任独立 | wan 确认用户行为，执行者据此补齐配对/会话字段及撤销流程；当前不具备终版身份契约 |
| Windows 平台/架构与分发方式 | 先选一种目标架构做便携文件夹；插件正式分发需固定 ID | wan 确认 Windows/浏览器目标和安装方式，执行者核查原生依赖、托盘许可及签名/发布条件 |
| 源码发布基准与工程接入 | 保留当前工作，另获授权整理提交；共享核心固定版本 | wan 决定提交/初始化时机；仅当前 HEAD 无法复现桌面实现 |
| 最小实验和开发授权 | 先验证 V-L1/V-L2/V-L6 决定性边界，再分阶段实施 | 用户当前只授权规划；需要后续明确实验或实施指示，不沿用历史云端部署授权 |

当前检查点：需求场景与复用证据已查明；方案比较和建议已形成；最终方案/身份细节未确认；Windows及全链路未实测。本文可用于继续决策，**不能作为无须补充即可开工的最终交接规格**。自查方式为当前执行者文档/源码核对，无独立 Agent 评审。

## 10. 外部证据与适用条件

以下资料于 2026-11-08 查阅；官方能力不等于当前项目已经实现。动态文档版本变化后需重核，不将 Chrome 能力推广为所有浏览器保证。

| 资料 | 已核实事实 | 本项目条件/未知 |
| --- | --- | --- |
| [ssh2 维护者说明](https://github.com/mscdex/ssh2#readme) | Node SSH 客户端，支持 shell/SFTP/exec 等 | 当前 Node 服务可重用，不代表浏览器原生兼容 |
| [Chrome 外部网页通信](https://developer.chrome.google.cn/docs/extensions/reference/manifest/externally-connectable?hl=en) | `externally_connectable` 控制可连接网页/扩展 | 需固定扩展 ID、允许网站及 sender 校验；通道不是原生 TCP API |
| [扩展跨源请求](https://developer.chrome.google.cn/docs/extensions/develop/concepts/network-requests?hl=en) | 扩展上下文可按 host permissions 请求；content script 仍受网页同源约束 | 请求应在扩展后台发起；本地权限和服务端来源拒绝仍需验证 |
| [Structured Clone Messaging](https://developer.chrome.google.cn/blog/structured-clone-messaging?hl=en) | Chrome148起 opt-in；外部网页自动适配；非 transferable/SharedArrayBuffer | 旧版缺省 JSON；分块复制成本尚未测量 |
| [扩展 WS 生命周期](https://developer.chrome.google.cn/docs/extensions/how-to/web-platform/websockets?hl=en) | Chrome116起 WS 消息可重置30秒空闲窗口，示例20秒保活 | 当前15秒业务 ping 不证明后台冻结时仍可靠 |
| [Downloads API](https://developer.chrome.google.cn/docs/extensions/reference/api/downloads?hl=en) | 需 downloads 权限；支持 POST、body、headers、saveAs 和状态事件 | 本地票据 POST/权限/错误文件行为待实测；下载 ID 非完成证明 |
| [Local Network Access 指南](https://developer.chrome.google.cn/docs/modern-web-guidance/guides/security/local-network-access?hl=en) | 当前官方指南描述本地/loopback 权限及 HTTP/WS 条件 | 用于保留网页直连候选；不是已验证的最低版本兼容矩阵，不据此给所有浏览器添加同一参数 |
| [Native Messaging](https://developer.chrome.google.cn/docs/extensions/develop/concepts/native-messaging?hl=en) | Windows 注册 host 路径；stdio JSON，host→Chrome单消息1MB、反向64MiB | 与免安装移动目录及流式大文件组合成本较高；Structured Clone不改变该JSON通道 |
| [Node22 SEA](https://nodejs.org/docs/latest-v22.x/api/single-executable-applications.html) | 支持构建单可执行应用；原生模块有专门加载/释放边界 | 不包含托盘能力，不自动解决 SQLite 打包 |
| [Windows Shell_NotifyIconW](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/nf-shellapi-shell_notifyiconw) | 可管理通知区域图标及事件 | 需要原生组件和真实键鼠/退出验证 |
| [node-systray](https://github.com/zaaack/node-systray#readme) | Node 通过 Go 辅助程序提供托盘，有辅助二进制部署要求 | 仅可行性参考，未完成依赖采纳核查 |
