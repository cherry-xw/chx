# W2 本站 Chat 服务与页面集成

**文档创建时间：** 2026-11-27T21:50:34+08:00

本站 Vue、Express 和 cheryNyxus 专用接口已按获准 v1 实现并发布。[本站协议](../../frontend/chat-history.md)维护准入、历史、生成和恢复语义。

| 未决点 | 依据和影响 | 恢复条件 |
| --- | --- | --- |
| 上游对接 | 两端各自的替身验证已通过；cheryNyxus 的 Provider 层通过预选模型低／中档直答、搜索和定向取消。 | 实际隔离 TLS 链路核对专用鉴权、首帧与增量是否及时到达；正式配置只暴露已验证组合。 |
| 生产进程 | 部署目录当前只有一个在线 `chery` fork 实例。 | 发布后复核。若变为多实例，先解决跨进程运行归属再启用本版。 |

## 切换前的 v1 接口与恢复

准入和账号归属以[本站协议](../../frontend/chat-history.md)为准。普通响应沿用 `{data,status,msg}`，机器错误码置于 `data.code`。服务凭据只在 Express 和上游之间使用。

| 方法与路径 | 结果 |
| --- | --- |
| `GET /api/chat/capabilities` | 投影上游公开能力及本站输入上限，区分加载失败与无模型；失效后刷新能力并保留草稿、分支位置。 |
| `POST /api/chat/turns` | `{requestId,conversationId,parentId,text,modelId,thinkingId,search,capabilityVersion}`，首发两个 ID 均为 `null`。202 返回 `{conversationId,turnId,attemptId,state}`。先识别既有请求键再检查当前能力，同键同载荷返回原回执；不同载荷或同会话并发返回 409。 |
| `POST /api/chat/turns/:turnId/retry` | `{requestId,modelId,thinkingId,search,capabilityVersion}`；仅失败、停止或中断的最新尝试可重试，保留原节点与原问题，受理后新建尝试。回执与发送一致；同键不能换操作或节点。 |
| `GET /api/chat/requests/:requestId` | 本人请求的受理回执及当前尝试版本、停止或明确拒绝状态。暂未查到为 404，不能据此判定从未受理；删除后的请求键返回 410。 |
| `POST /api/chat/requests/:requestId/stop` | 幂等记录本人指定请求的停止；先到则建立停止记录并阻止后续同键启动，未受理时无会话记录且保留草稿；已受理则提交停止终态并中断该尝试。已终止时返回已有终态。 |
| `GET /api/chat/attempts/:attemptId/stream` | 带 Authorization 的 fetch SSE；首帧是已保存快照，此后以版本传正文增量和公开步骤更新，最终状态保存后发布并关闭。未授权或非本人不可订阅。 |

- **版本交接**：订阅的首次快照与注册放在同一个进程的同步区间；后续更新先提交 SQLite，再推送。版本有跳跃、订阅掉线或慢客户端断开时重新取快照，不重发生成。停止、生成结束以首次成功提交的终态为准，所有迟到事件丢弃。进程启动把遗留的 `running` 标为 `interrupted` 并保留已保存片段；已在终态的步骤保持状态。上游请求与浏览器订阅使用独立的生命周期。
- **受理与跨标签**：首次写入和请求键在同一事务，停止先到、回执丢失、重复提交都从持久记录对账。未获权的请求不创建生成数据。点开已有会话或重连先恢复活动尝试和流，再开放控件。退出清掉页面、页签缓存和草稿；当前 `sid` 的订阅在退出时关闭，发送前或心跳时复验失效／禁用，不跨账号复用快照。
- **发布验收链路**：两账号隔离、分支上下文、失效能力、步骤与 Markdown 安全、首字前后停止、A 生成时新建 B、退出后继续、断线与重启；验证浏览器复连只读本站快照。隔离环境必须同时切换登录和 Chat 请求目标。确认私网连接与代理不缓冲后，验证候选模型按实际公开的档位生成、搜索开关和单请求取消，再进入人工验收。

实施顺序：认证公共校验 → SQLite 仓储和历史接口 → Express 生成与恢复 → Vue 容器及命名路由 → 联调验收。后端入口为 `workspace/backend/app.js` 的 `createApp`，前端路由入口为 `workspace/frontend/src/router/main/index.ts`；展示工作区复用 `workspace/frontend/src/features/chat/ChatWorkspace.vue`。

## 现有环境联调

Vue `http://localhost:5173` 的 `/api` 代理指向同机 Express `127.0.0.1:4000`。Express 沿用本站本地 SQLite 和认证设置，用受信任的回环 TLS 代理访问现有 cheryNyxus Docker 的 Chat 专用监听。专用端口没有 Docker 宿主端口映射。运行期间保留 `/tmp/opencode/site-chat-live-dev/` 的代理配置与本机证书；关闭联调后清理。公网 Express 的私网 TLS 和反代由正式发布窗口复核。

## 当前验证结果

2026-11-30，两个本站工作区的本地改动：

- 通过：`npm run test:frontend` 471 项、`npm run test:backend` 143 项、前端类型检查、Chat 定向 ESLint 与两端生产构建。回归覆盖账号隔离、版本和请求去重、分片解码、停止 A 不影响 B、退出只停订阅、重连保存结果及启动恢复。另以根仓 `d37a0c5`、前端 `0a69567`、后端 `603fa87` 叠加 Chat 相关改动，在临时目录锁定安装后独立构建通过（Vue Node 24、Express Node 22）；临时产物已清理。本站发布时仍需以生产实际版本核对基线与版本号。
- 通过：Chromium 用生产构建及进程内 Express、生成替身验证个人服务入口、兄弟分支、Markdown 禁止远程图片、刷新恢复及窄屏历史关闭后的焦点返回。该验证一次性执行，无持久产物。
- 通过：cheryNyxus 生成模块直接调用真实 Provider，低／中档均支持直答及搜索，取消 A 的信号到达传输层且 B 完成。高档未验证。本验证绕过私网监听和 Express，不代表三端链路通过。
- 失败：全站前端 ESLint 仍有桌面相关既有错误；Chat 定向 ESLint 通过。
- 通过：2026-11-30 现有 Docker 已更新；通过 Vue dev `/api` → Express → 私网 TLS → cheryNyxus → 真实 MiniMax 低档发送一条合成请求。SSE 首段 4.9 秒、终态 6.7 秒，共 20 个网络分片；原请求对账为 `completed`，未重发。私网缺凭据 401，旧能力版本 409；公开选项只有低／中与联网搜索。合成账号及历史已移除，无持久测试输出。
- 待执行：[公网浏览器验收](verify/manual-final.md)。
- 普通账号准入的独立发布验证见[公网发布记录](#公网发布记录)。

## 公网发布记录

涉及 Chat 的前端候选即使只修改页面内部，也须在实际构建产物上核对三种角色：访客无侧栏入口，普通账号和管理员均有侧栏入口，并按上游能力提供文字及图片发送。源码测试不能代替该检查。

- 2026-12-09 恢复 GPT 模型：cheryNyxus 热应用六个站内 Chat Completions 模型条目，复用原公开 ID，工作台模型保持现有配置。六个 GPT 均通过生产 Express 客户端及私网 TLS 返回正文和完成帧。普通测试账号走公网 API 看见 8 个模型，GPT-6.2 Sol 提交 202、SSE 200，约 3.2 秒收到首段正文，11 个正文增量后正常完成，原请求对账同为 `completed`。匿名仍返回 401；临时本站账号及关联已清理，合成会话按共享历史契约保留在工作台。站内旧绑定备份在 `/home/chery/docker/cherynyxus/releases/site-chat-restore-gpt-20261209/settings.before.json`；如需回退，先恢复原绑定，再通过 cheryNyxus 配置移除本次新增的 `site-chat-gpt-*` 条目。
- 2026-12-07 发布 Vue `1.0.82`：入口改名「聊天」，加载失败在对话区集中提示并提供统一重试。Express 保持 `1.0.22`。隔离生产构建、前端 478 项回归和改动文件 ESLint 通过。候选和公网构建均以 Chromium 替身核对访客、普通账号、管理员准入及文本／图片控件，在 1440px 和 390px 核对错误居中、禁用发送、统一重试及草稿保留。公网首页与 Chat 资源逐字节一致，匿名 Chat 返回 401。回退入口为 `/var/www/.site-chat-recovery-1.0.82/frontend-before/index.html`，旧哈希资源保留。
- 2026-12-01 发布 Vue `1.0.81`、Express `1.0.22` 与 `cherynyxus:site-chat-image-only-20261201`。前端 477 项、候选 73 项、Express 143 项、cheryNyxus 定向 6 项、相关类型及 ESLint 和三端隔离构建通过。普通公网测试账号从侧栏发送单张 PNG，提交正文为空，MiniMax 正常描述图片，刷新后用户消息只有附件且可撤回编辑。定向回归覆盖重试、追问、空消息与多图无文字拒绝。临时本站账号及关联已清理，合成会话在工作台保留。公网回退材料位于 `/var/www/.site-chat-image-only-20261201/`；如需暂停单图发送，优先回退前端入口，保留新上游以继续支持已保存纯图片消息的重试与追问。上游 Compose 备份位于宿主 `/home/chery/docker/cherynyxus/releases/site-chat-image-only-20261201/`。
- 2026-12-01 发布 Express `1.0.21`，Vue 保持 `1.0.80`，图片准入扩展至有效登录账号。后端 143 项、语法检查、隔离构建、前端类型检查和 Chat 定向 ESLint 通过。公网 Chromium 用普通测试账号从侧栏进入，上传合成 PNG，默认模型正确识别六位数字，刷新后从历史打开且原图字节一致；第二个普通测试账号引用他人的草稿图返回 409、读取他人原图返回 404，匿名上传和读取返回 401。本站两测试账号及关联已清理；合成会话按共享历史契约保留在工作台。回退材料在 `/var/www/.site-chat-member-images-1.0.21/backend-before/`；回退会重新限制普通账号使用图片。
- 2026-12-01 发布 Vue `1.0.80`，修复隔离构建沿用旧 `adminOnly` 导航规则导致普通账号侧栏入口消失。候选与公网均通过 Chromium 核对访客无入口、普通测试账号实连接口并从侧栏打开文字输入、管理员替身可见图片入口。发布前普通测试账号通过直达路由发送文字，公网返回 202，上游记录为 `completed`；本站临时账号及关联已清理。前端全量 477 项、候选定向 73 项、类型检查、定向 ESLint 和隔离构建通过，公网入口与 Chat 资源核对一致。回退入口为 `/var/www/.site-chat-ordinary-1.0.80/frontend-before/index.html`，回退会重新隐藏普通账号侧栏入口。
- 2026-12-01 发布 Vue `1.0.79`：历史缩略图和放大图在读取期间显示专用占位及加载指示，直到浏览器显示图片后才撤去。前端 477 项、候选 Chat 10 项、类型检查、Chat 定向 ESLint 及隔离生产构建通过。公网首页和 Chat 资源逐字节一致；公网 Chromium 替身在 1440px／390px 验证旋转／减少动效、放大图居中及失败重试。回退入口为 `/var/www/.site-chat-image-loading-1.0.79/frontend-before/index.html`。
- 2026-12-01 发布 Vue `1.0.78`：图片拖入、缩略图上传圆环和移除按钮、草稿及历史图片放大切换。前端全量 476 项、候选 Chat 定向 9 项、类型检查、改动文件 ESLint 和隔离生产构建通过；全站 ESLint 仍有 8 项既有桌面错误。公网首页与 Chat 资源逐字节核对一致，匿名 Chat 返回 401。公网 Chromium 在 1440px／390px 用替身接口及上传进度事件验证拖拽、上传中禁发、放大切换、关闭恢复焦点和鉴权历史读取。回退入口为 `/var/www/.site-chat-gallery-1.0.78/frontend-before/index.html`。
- 2026-12-01 发布 Vue `1.0.77`，Express 保持 `1.0.20`。点击发送立即显示用户消息，确认后接续流式回复；原发送位置显示方形停止图标。类型检查、改动文件 ESLint、9 项 Chat 回归及隔离生产构建通过。公网入口及 Chat 资源逐字节核对一致；Chromium 在 1440px／390px 使用延迟替身验证了先显示问题、受理替换无重复、流式回复、失败恢复草稿与受理前停止。回退入口为 `/var/www/.site-chat-send-1.0.77/frontend-before/index.html`。
- 2026-12-01 发布 Vue `1.0.76`、Express `1.0.20`、`cherynyxus:site-chat-images-timeout-20261201`。图片限管理员，8 个模型的验证范围见 [W3](image-input.md#验证与发布)。公网入口与 Chat 资源逐字节核对通过；上传路径接受恰好 5 MiB 至鉴权层，超过 1 字节返回 413，匿名图片读取返回 401。调整私网监听与图片专用代理超时后，4,849,713 字节合成 PNG 通过生产私网 TLS 上传和撤销，约 71 秒，未创建测试会话。保留前一版空态。回退材料位于公网 `/var/www/.site-chat-images-1.0.76/`（回退到加长超时前）及 `/var/www/.site-chat-images-1.0.74/`（图片上线前），上游 Compose、配置备份位于 `/home/chery/docker/cherynyxus/releases/site-chat-images-20261201/`。
- 2026-12-01 发布 Vue `1.0.75`：左侧聊天历史（含窄屏抽屉）及中间正文的空态居中，使用图标与简短引导。基于实测公网 Vue `1.0.74` 的构建，仅发布前端；Express 仍为 `1.0.19`。类型检查、改动文件 ESLint、9 项 Chat 回归和生产构建通过，公网首页与 Chat 资源核对一致。Chromium 对公网产物使用替身接口，在 1440px／390px 核对两处居中、图标及输入框可见。回退入口为 `/var/www/.site-chat-empty-1.0.75/frontend-before/index.html`。
- 2026-12-01 发布 Vue `1.0.73`、Express `1.0.18`，开放普通登录账号。前端从与公网旧版首页逐字节一致的基线隔离构建，后端从公网 `1.0.17` 只更新 Chat 路由与版本。候选的类型检查、改动文件 ESLint、3 项前端准入和切换回归、2 项后端 Chat 回归通过；后端覆盖普通账号发送、读取和订阅，以及双向会话与同键请求隔离。公网入口与 Chat 页面资源核对一致，匿名 Chat 返回 401。未发布图片功能。回退文件在 `/var/www/.site-chat-open-1.0.73/{frontend-before,backend-before}`；真实账号浏览器验收见 M11。
- 2026-12-01 发布 Vue `1.0.72`：模型、历史与会话读取显示加载图标。类型检查、Chat 定向 ESLint、9 项定向回归及隔离构建通过；公网入口和 Chat 资源逐字节核对一致。Chromium 在 1440px／390px 用延迟响应验证加载、草稿保留和减少动态效果。入口回退文件为 `/var/www/.site-chat-loading-1.0.72/frontend-before/index.html`。
- 2026-12-01 生产配置热生效，默认 MiniMax 不变，新增 `gpt-6-astra`、`gpt-6-luna`、`gpt-6.1-sol`、`gpt-6.1-terra`、`gpt-6.2-astra`、`gpt-6.2-sol` 和 `glm-5.3-flash`。新增模型及公开思考档均经站内专用生成接口实测；6 个 GPT 各自完成真实联网搜索、读取工具结果并流式完成回答，GLM 低／高档同样通过。生产目录按 `custom` 服务的精确 GPT 模型 ID 和已验证档位开放工具调用；部署机以生产 Express 客户端经私网 TLS 核对到 8 个模型均开放搜索。`/models` 列出但实际请求返回 `model_not_found` 的 `gpt-5.6-sol`、`gpt-6-sol` 未开放；图像模型未纳入文本入口。真实管理员页面切换由 M7 验收。
- 2026-12-01 发布 Vue `1.0.71`、Express `1.0.17`、`cherynyxus:site-chat-shared-20261201`。前端 475 项、Express 143 项、cheryNyxus 定向 13 项和类型检查通过；Chat 定向 ESLint 与前端／上游隔离构建通过。全站前端 ESLint 仍有 8 项既有桌面错误。
- 两个合成管理员经候选 Express、生产私网 TLS 和真实 MiniMax 联调：独立列表与直接 ID 验证、停止 B 不影响 A、A 可由原请求键恢复、解除本站关联后不能用原键登记。工作台时间线仍可查看解除映射的问答；通过工作台归档／删除入口清除合成记录后，候选公网详情显示「历史数据已被清除」且可再移除；离线替身返回 502。原有工作台会话计数为 14，前后不变。
- 旧发送入口暂停，确认活动生成 0；永久清空 2 个旧会话、8 个轮次、8 个尝试及 8 个请求关联，不备份、不迁移。核对原有 1 个账号数据未变、新映射初始为 0。公网首页及 Chat 资源与构建逐字节一致；匿名列表／发送均返回 401，私网历史路径公网返回 404。公网 Chromium 替身核对 1440px／390px 的时间同排和浮层估算。真实管理员与手机仍按验收卡核对。
- 程序回退材料：公网 `/var/www/.site-chat-shared-20261201/{frontend-before,backend-before}`，工作台宿主 `/home/chery/docker/cherynyxus/releases/site-chat-shared-20261201/`（Compose 与私网代理旧配置）。旧哈希资源仍在；回退不恢复旧历史，也不回填工作台新记录至旧表。

- 2026-11-30 发布 Vue `1.0.70`。前端 475 项、类型检查、定向 ESLint 和隔离构建通过；全站 ESLint 仍有 8 项既有桌面错误。公网 Chromium 替身在 1440px 和 390px 验证外层无多余滚动、中栏仍可滚动，桌面树与窄屏抽屉定位保持 16px 顶部留白，消息操作按钮完整可见。回退入口为 `/var/www/.site-chat-scroll-1.0.70/frontend-before/index.html`。

- 2026-11-30 发布 Vue `1.0.69`。前端 475 项、类型检查、Chat 定向 ESLint 和隔离构建通过；全站 ESLint 仍有 8 项既有桌面错误。公网 Chromium 替身验证深浅模式下「过程」展开时的标题强调、内容留白及键盘折叠。回退入口为 `/var/www/.site-chat-process-heading-1.0.69/frontend-before/index.html`。

- 2026-11-30 思考功能发布：Vue `1.0.68`（475 项）、Express `1.0.16`（143 项）、cheryNyxus `site-chat-thinking-20261130`（定向 4 项）。Vue 和 cheryNyxus 类型、定向 ESLint、隔离构建通过；全站前端 ESLint 仍有 8 项既有桌面错误。用户确认启动 worker；补齐候选镜像的 SQLite 原生模块，仅恢复原专用预设和角色，保持其他配置。真实 MiniMax 低档经生产 Express 私网 TLS 客户端返回 157 个思考增量、83 个正文增量并正常完成；未使用生产用户账号。公网首页和 Chat 资源逐字节核对一致，匿名端点 401，SQLite 思考迁移已安装。Express、前端回退材料在 `/var/www/.site-chat-thinking-1.0.68/` 的 `backend-before/` 与 `frontend-before/`；上游 Compose 及恢复专用预设前的配置备份在 `/home/chery/docker/cherynyxus/releases/site-chat-thinking-20261130/`。

- 2026-11-30 发布 Vue `1.0.67`。前端 474 项、类型、Chat 定向 ESLint 和隔离构建通过；全站 ESLint 仍有 8 项既有桌面错误。公网 Chromium 替身验证选中及未选中节点在深浅模式下均用 1px 悬停描边，保留节点填色和消息浮层。公网入口与资源核对一致，匿名 Chat 返回 401。回退入口为 `/var/www/.site-chat-hover-1.0.67/frontend-before/index.html`。

- 2026-11-30 发布 Vue `1.0.66`，Express 仍为 `1.0.15`。前端 474 项、类型、Chat 定向 ESLint 和隔离构建通过；全站 ESLint 仍有 8 项既有桌面错误。公网 Chromium 替身在 1440px 与 390px 均核对正文行高 `1.55`、段落间距 `0.7em`，标题及代码行高保留。公网资源核对一致，匿名 Chat 返回 401。回退入口为 `/var/www/.site-chat-density-1.0.66/frontend-before/index.html`。

- 2026-11-30 发布 Vue `1.0.65`，Express 仍为 `1.0.15`。前端 474 项、类型、Chat 定向 ESLint 和隔离构建通过；全站 ESLint 仍有 8 项既有桌面错误。公网 Chromium 替身 SSE 验证流式 Markdown、标题和正文强调、滚动跟随／保留阅读位置、终态复制、390px 窄屏表格和代码独立滚动。公网资源核对一致，匿名 Chat 返回 401。回退入口为 `/var/www/.site-chat-markdown-1.0.65/frontend-before/index.html`，旧哈希资源保留。

- 2026-11-30 发布 Vue `1.0.64`，Express 仍为 `1.0.15`。前端 473 项、类型、Chat 定向 ESLint 和隔离构建通过；全站 ESLint 仍有 8 项既有桌面错误。公网 Chromium 替身在 1440×900 下测得中栏占 Chat 内容区 70.8%，调宽与悬停浮层可用；六种深浅配色中，节点悬停描边与底色对比度均至少 7:1。回退入口为 `/var/www/.site-chat-compact-1.0.64/frontend-before/index.html`，旧哈希资源保留。

- 2026-11-30 发布 Vue `1.0.63`，Express 仍为 `1.0.15`。前端 473 项、类型、Chat 定向 ESLint 与隔离构建通过；全站 ESLint 仍有 8 项既有桌面错误。公网入口及 Chat 资源核对一致，匿名 Chat 返回 401。公网 Chromium 替身验证整条分支的圆点填色和连线高亮、圆点旁悬停／键盘预览（含窄屏抽屉），以及桌面和 390px 下三个输入选项同排、同字号、同高度。回退入口为 `/var/www/.site-chat-preview-1.0.63/frontend-before/index.html`，旧哈希资源保留。

- 2026-11-30 发布 Vue `1.0.62`，Express 仍为 `1.0.15`。前端 473 项、类型、Chat 定向 ESLint 与隔离构建通过；全站 ESLint 仍有 8 项既有桌面错误。公网入口及 Chat 资源核对一致，匿名 Chat 返回 401。公网 Chromium 替身覆盖 76 节点树横纵滚动、父／叶节点定位、两栏鼠标和键盘调宽、窄屏路径抽屉、组件库下拉、搜索状态刷新恢复及进入和撤回的焦点。回退入口为 `/var/www/.site-chat-tree-1.0.62/frontend-before/index.html`，旧哈希资源保留。

- 2026-11-30 发布 Vue `1.0.61`，Express 仍为 `1.0.15`。前端 473 项、类型、Chat 定向 ESLint 与隔离构建通过；全站 ESLint 仍有 8 项既有桌面错误。公网首页、入口及 Chat 资源核对一致，Chromium 替身验证图标同排、悬停提示标签、正文不触发撤回、键盘触发回填并聚焦。旧入口备份位于 `/var/www/.site-chat-actions-1.0.61/frontend-before/index.html`，旧哈希资源保留。

- 2026-11-30 发布 Express `1.0.14`、Vue `1.0.58`；干净候选通过后端 142 项、前端 470 项。公网首页及 Chat 构建产物逐字节核对通过，`/api/version` 返回 `1.0.14`，匿名 Chat 返回 401，公网专用上游路径返回 404。生产 PM2 为单个 `chery` fork。
- 公网部署机使用正式 Express 的 Chat 客户端和配置经隧道 TLS 请求真实 MiniMax 低档，首段 1.65 秒、完成 4.75 秒、47 个正文帧；未使用生产用户身份。正式浏览器会话的 SSE、取消与恢复仍属人工验收。
- 私网 TLS 代理为 cheryNyxus 宿主的用户服务 `chery-site-chat-proxy.service`，运行文件在 `~/.config/chery-site-chat/`，监听 `10.2.3.6:18445`，接受新机 `10.2.3.14` 与回退期旧机 `10.2.3.7`。新机信任证书与凭据由 `/etc/chery/chat/` 提供，`chery-backend.service` 使用 `/etc/chery/site.env` 中的 `NODE_EXTRA_CA_CERTS`。证书有效至 2027-11-30，轮换需同步两端并重启相应进程。
- 公网回退材料位于部署机 `/var/www/.site-chat-20261130/`。可先原子切回 `frontend-before/index.html`（旧哈希资源仍保留），再停 `chery`、还原该次变动的 Express 代码和配置并重启，保留 SQLite、站点账号与 Chat 历史。
- 2026-11-30 发布 UI 修订 Vue `1.0.59`，Express 仍为 `1.0.14`。正式首页、入口和 Chat 资源逐字节核对通过；公网 Chromium 检查访客限制与替身管理员入口，真实管理员人工验收待记录。修订的前端回退材料位于 `/var/www/.site-chat-layout-1.0.59/frontend-before/`，旧哈希资源保留。
- 2026-11-30 发布 Vue `1.0.60`、Express `1.0.15`。前端 473 项、Node 22 后端 143 项测试通过，前端类型检查及 Chat 定向 ESLint 通过；全站 ESLint 仍有 8 项既有桌面错误。按上次干净基线隔离构建，候选 Chat 定向验证前端 7 项、后端 10 项均通过。公网首页、入口及 Chat 资源与产物逐字节一致；`/api/version` 返回 `1.0.15`，匿名 Chat 返回 401。公网 Chromium 用替身管理员验证复制、撤回后生成兄弟／根分支、分叉父节点不可点击、1440×900 窗口一屏及 390px 窄屏抽屉；真实管理员和软键盘待实机验收。回退备份位于 `/var/www/.site-chat-branch-1.0.60/`：先原子切回 `frontend-before/index.html`，再恢复 `backend-before/` 内的三个文件并重启单个 `chery`，保留 SQLite 与旧哈希资源。
