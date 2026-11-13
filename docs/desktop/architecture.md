# 架构、资源所有权与数据

> 本文维护架构契约；实现与真实验收状态见[实施计划](../plan/system-desktop-terminal/README.md)。选型依据见[技术决定](technology.md)，代码与验证入口见[开发映射](development.md)。

## 1. 部署与模块边界

采用“复用前端 + 独立桌面后端进程 + SSH 目标”的结构。独立进程位于现有 backend 工作区的 `desktop/`，不因进程独立就新增仓库或分支。

```text
浏览器 Vue 桌面
  ├─ /api/现有认证接口 → 站点认证进程 / auth SQLite
  └─ /api/desktop/*、/api/desktop/ws → 桌面进程 / desktop SQLite
        ├─ 内部认证 introspection → 站点认证进程
        └─ SSH client → Ubuntu 目标 sshd
             ├─ PTY shell × N → Terminal
             ├─ SFTP subsystem → 文件/传输
             └─ 固定 exec、非 PTY → Python helper stdio
                    ├─ NetworkManager / BlueZ system D-Bus
                    └─ 当前 SSH 用户的 PipeWire / WirePlumber
```

- 浏览器统一同源访问；反代先匹配 `/api/desktop/` 再匹配现有 `/api/`，WS 路径单独允许 upgrade。
- 桌面进程使用现有 Node/Express CommonJS 模式，依赖 `ssh2`、`ws`，复用 SQLite 技术；运行基线为 Node 22 LTS，允许范围由后端`package.json`的`engines.node`维护，仓库`.nvmrc`选择本轮验证版本。原生 SQLite binding 与部署架构须在获授权的实际安装中验证，发布包构建不等于绑定已通过。
- 桌面进程以普通 OS 用户运行；不读取网站用户数据库文件，不持有 JWT 签名密钥；调用认证进程内部接口核验身份，见[认证契约](../auth/desktop-sessions.md)。
- 桌面进程与 SSH 目标可同机，也可不同机。系统状态必须来自目标；禁止在 Web 进程运行 `wpctl` 等命令后冒充远端结果。
- SSH/SFTP 基础功能不依赖 helper。helper 缺失只使系统设置降级；Ubuntu 无图形界面不要求安装 X11、Wayland 或桌面环境。

P-15 本地宿主计划复用同一桌面核心，不复制 SSH/SFTP 业务实现；本地模式尚未交付，其设计和验证状态见[本地连接计划](../plan/system-desktop-terminal/local-connection/README.md)。核心可提供显式会话桌面数量上限：未配置时维持现有云端每用户限制；配置后同时按认证的用户和会话限制活动桌面数，创建检查与登记必须同步完成。公共目标策略可显式注入，默认仍使用云端控制面保护；注入策略必须提供`resolve`和`assertAllowed`，不得跳过DNS结果和实际socket的目标校验。幂等HMAC可显式注入秘密，本地宿主必须提供至少32字节的专用秘密，不借用开发默认值。本地`hostPolicy`须完整提供HTTP/WS来源和路由同步断言、目标策略以及每会话上限，且提供独立身份解析器；HTTP来源断言在CORS预检之前执行，WS断言在升级之前执行，业务认证与对象归属校验仍不可跳过。断言失败应抛错，不能使用异步断言。

配置由`desktop/config.js`统一组装默认限额：`loadDesktopConfig`保留云环境加载行为，`createLocalDesktopConfig`显式接参数、不读环境变量/云认证URL。当前源码仍支持extension/web配置，旧双入口合并控制端点保护；**web不再是交付目标，待移除装配**，不能当作新的映射模式。`localControlPlaneProtection`及来源切口需按整体确认后的多映射契约扩展，云策略仍保护认证端点；实现入口见[local-runtime](../../workspace/local-runtime/README.md)，存在不等于实机通过。

双入口宿主的路由策略接收原始request（`assertRouteEnabled(method,path,req)`）；可选`assertResourceSource(req,identity)`在核心HTTP认证、WS首帧票据认证及下载票据身份核验后执行，绑定实际listener、身份域与网页origin，不改写请求头或在宿主复制票据业务。未注入该策略的云宿主行为不变。

P-15最新已确认目标为**只服务公网网页SSH的本地连接接口，以映射管理组织，不提供本地网页**；每条映射采用独立访问密钥，不建设本地账号后台，SSH认证仍单独进行。这取代旧独立Vue网页交付：静态托管、独立网页构建/装配及本地Desktop菜单须移除；不自动删除旧账号/档案/信任或扩展源码，也不改变网站云能力。

当前仍只有旧extension/web/combined源码，没有映射/direct实现。多映射固定目标、HTTP/WS来源/令牌、逐条生命周期和原生管理的完整细化见[08设计](../plan/system-desktop-terminal/local-connection/08-direct-connection.md)，待整体确认后迁入正式契约再实施；旧网页源码及移除时保护共享主题/APP的入口见[开发映射](development.md)。不把目标边界写成静态入口已经删除或网页直连已经可用。

## 2. 对象与唯一所有者

| 对象 | 身份与所有者 | 生命周期与职责 |
| --- | --- | --- |
| 站点登录会话 | `siteSessionId`，认证服务 | 跨 Access Token 刷新稳定；退出/禁用可撤销 |
| 桌面实例 | `desktopId`，桌面服务，绑定 userId/siteSessionId | 页面一次挂载创建一个；刷新创建新实例，不从 localStorage 恢复资源所有权 |
| 连接档案 | `profileId`，站点 userId 私有 | 保存非秘密连接参数；修改不改变已经建立的 SSH 连接 |
| 连接尝试 | `attemptId`，desktopId | 预认证/指纹/密码认证/取消；成功恰好发布一个 connectionId |
| 活跃 SSH | `connectionId`，desktopId | 一个桌面最多一个活跃连接；多个 Terminal/SFTP/helper 共享 SSH 身份但独立 channel |
| 窗口 | 前端 `windowId`，desktopId | 只负责视图与交互；关闭由应用守卫批准，最小化不释放业务资源 |
| Terminal | `terminalId`，connectionId | 独立 PTY channel；UI 与服务端分别有实例，终端关闭不关闭其他终端 |
| 文件快照 | `snapshotId/version`，connectionId | 目录快照/文本版本；不能拿 A 连接的 ID 在 B 连接用 |
| 任务 | `operationId`，userId/siteSessionId/desktopId/connectionId | 服务端是阶段和结果 owner；进度条不是提交结果 |
| 蓝牙挑战 | `challengeId`，operationId | 绑定本次配对、设备及到期时间；仅可消费一次 |

资源查询必须逐层验证 owner 和状态。前端提交的 userId、文件权限标志、capability 不能替代服务端判断。另一标签页即使同一用户也不能复用未声明属于自己的 desktopId/channel。

## 3. 前端与服务端分层

- `useDesktopStore`：可序列化目标摘要、窗口元数据、活动窗口、只读任务摘要；通过 actions 修改。
- `DesktopRuntime`：持有 WS、上传AbortController、订阅和输入序号；APP组件分别拥有xterm/CodeMirror及ResizeObserver，卸载时清理；不做业务持久化，不把逐字符终端输出塞入 Pinia。
- `WindowController`：纯几何计算；store actions编排创建/激活/布局/关闭，DesktopWindowFrame薄适配Interact.js，仅在标题栏及resize handles工作，销毁时`unset()`。
- `ConnectionManager`：建立/取消/关闭 SSH，分配 channel，维护连接代号与清理；不处理具体 Wi-Fi 业务。
- `FileService`：SFTP元数据、读写与传输、并发互斥、阶段与临时文件记录，未另建同职责TransferService。
- `SystemBridge`：helper 握手、消息关联、超时、事件与错误映射；不接受浏览器自由命令。
- `TaskRegistry`：保存和发布任务状态；命令重复执行由幂等键控制；并发冲突以目标资源锁拒绝或明确排队。

## 4. 持久化与恢复

桌面进程独立 SQLite，字段 snake_case；对外 camelCase。时间为 UTC Unix 毫秒，文件大小为十进制字符串，避免超出 JS 安全整数。所有 schema 变更事务迁移并记录版本。

| 表 | 关键字段/约束 | 保留与清理 |
| --- | --- | --- |
| `connection_profiles` | id、user_id、label、host、port、username、remember_host_key、created_at、updated_at；port 1–65535；remember_host_key为0/1，缺省1；无 password/private_key | 用户主动增改删；删除档案/关闭记住不删共享信任、不关闭已连接实例 |
| `host_trust` | user_id、canonical_host、port、key_algorithm、fingerprint、trusted_at；用户+host+port+算法唯一 | 仅经确认写入；变化阻断；主动遗忘后重新确认；数据库读取失败不能当成空信任 |
| `operations` | id、owner_user_id、site_session_id、desktop_id、connection_id、target_identity、kind、state、seq、progress_json、error_code、created_at、updated_at | 不保存上传正文/密码；完成元数据默认24小时清理；重启时非终态转 unknown/interrupted，不自动重跑 |
| `temporary_files` | operation_id、target_identity、remote_temp_path、expected_owner、created_at、cleanup_state | 只跟踪本应用创建的临时文件；重连同一身份后核对清理，不遍历删除同名前缀用户文件 |

连接、WS ticket、未提交 SSH 密码仅内存保存。SSH 密码认证完成/失败/取消立即释放引用；Node/JS 字符串不可承诺物理擦除。系统密码只转入对应 helper 动作，日志不含载荷。

`002_profile_remember_host_key`在001之后事务添加`remember_host_key INTEGER NOT NULL DEFAULT 1 CHECK(remember_host_key IN (0,1))`并登记迁移版本，新/旧库及重复初始化一致；不重写001或删除旧档案/信任。rememberHostKey与目标在异步等待前捕获到attempt，修改档案不追改在途策略；ready的信任事务有“只比较、不创建”的分支，false仍检查已有/并发冲突，账号和访客一致。精确行为由[连接规格](connection-terminal.md#2-指纹与连接状态机)维护。

本地偏好只保存窗口几何模板、字号、隐藏项/排序等；沿用站点主题 owner。键采用版本及用户作用域，旧/损坏值回退默认。首期不保存终端输出、编辑草稿或 connectionId 到本地持久存储。目录/快捷信息仅当前会话共享内存缓存，生命周期与完整性见[文件规格](files-tasks.md#会话目录缓存)，不扩展浏览器持久保存范围。刷新重建桌面，旧连接由 WS 断开/心跳超时清理。

“写入成功”指远端文件提交、关闭并完成约定回读；没有 fsync 扩展时不承诺断电持久性。SFTP 不提供与任意 shell 写入者协作的原子 CAS，详见[文件语义](files-tasks.md)。

## 5. 配置与初始限额

下表为开发和测试初值，来源为资源边界设计；不是对目标硬件实测的承诺。配置由服务端校验并通过 capabilities 的 `limits` 返回前端；同一限制不能在前后端各写一份。

| 配置/范围 | 初值 | 行为 |
| --- | --- | --- |
| `DESKTOP_BIND_HOST/PORT` | host 默认 `127.0.0.1`，port 部署必填 | 与认证进程不同监听；反代可达不等于外网直接开放 |
| `AUTH_INTERNAL_BASE_URL` / `AUTH_INTERNAL_SECRET` | 必填，无默认秘密 | 内部目标固定、禁止从用户输入覆盖；跨机用 TLS/受保护网络 |
| `DESKTOP_SQLITE_PATH` | 部署配置绝对路径 | 独立状态目录；预检拒绝相对路径，不与认证库共用 |
| `SSH_ALLOWED_TARGETS` | 部署必填，无隐式全网允许 | 仅`allowlist`模式的host/IP/CIDR/port准入；公开模式使用下方端点保护，不用此清单限制LAN/本机 |
| `SSH_CONNECT_TIMEOUT_MS` | 20000 | 不含用户指纹/密码输入等待；TCP/SSH建连与认证阶段独立计时 |
| `SSH_CONFIRM_TTL_MS` | 120000 | 预认证等待超时销毁尝试，不自动信任 |
| `SSH_KEEPALIVE_INTERVAL_MS/MAX` | 10000 / 3 | 探测断链；无按键输入不等于死连接，不用“30分钟无输入”杀长命令 |
| `MAX_DESKTOPS_PER_USER/MAX_TERMINALS_PER_CONNECTION` | 4 / 4 | 超限返回资源错误；单活跃限制由 desktopId 保证 |
| `MAX_CONNECTIONS_GLOBAL` | 32 | 达到上限拒绝新连接，不挤掉已有用户 |
| `WS_TICKET_TTL_MS/WS_AUTH_TIMEOUT_MS` | 30000 / 5000 | 一次性票据，首帧认证期限；精确协议见接口文档 |
| `WS_HEARTBEAT_MS/WS_DEAD_MS` | 15000 / 45000 | 服务端原生Ping/Pong检测控制通道；超时释放SSH资源并进入桌面脱离保留期，不假恢复旧shell；从未绑定控制通道的新桌面仍按WS_DEAD_MS回收 |
| `DESKTOP_DETACHED_TTL_MS` | 1800000 | 控制通道断开后的桌面实例最多保留30分钟，重新绑定取消回收；不保留PTY/SFTP/helper，不延长身份有效期或跨进程恢复 |
| `MAX_WS_MESSAGE_BYTES` | 262144 | 包括 JSON/base64 开销；超限拒绝 |
| `MAX_CONTROL_JSON_BYTES/MAX_EDITOR_JSON_BYTES` | 65536 / 16777216 | 普通控制64KiB；编辑端点单独16MiB以容纳JSON转义，解析后仍限制实际UTF-8正文2MiB；不复用Express默认100KiB造成合法保存失败 |
| `TERMINAL_OUTPUT_HIGH/LOW/HARD_BYTES` | 1048576 / 262144 / 2097152 | ACK/传输缓冲达到高水位暂停 channel 读；低水位恢复；硬上限或持续拥塞明确关闭，不静默丢字节 |
| `TERMINAL_INPUT_QUEUE_BYTES/SCROLLBACK_LINES` | 65536 / 5000 | 输入超限停止接收并提示；可视滚动缓冲不无限增长 |
| `MAX_TRANSFER_BYTES/ACTIVE_TRANSFERS` | 1073741824 / 每连接2个 | 单文件1 GiB，流式传输；更大文件可继续用用户 shell 工具，不以 Blob 全量缓存 |
| `TRANSFER_CHUNK_BYTES/IDLE_MS` | 1048576 / 60000 | 上传顺序分块；无有效字节进展时取消接收并记录清理 |
| `MAX_TEXT_BYTES/MAX_IMAGE_BYTES/MAX_IMAGE_PIXELS` | 2097152 / 20971520 / 40000000 | 文本2 MiB、图片20 MiB/4000万像素；超限说明原因，属性/下载须显式操作，不自动转属性或截断后允许保存 |
| `MAX_DIRECTORY_ENTRIES/PAGE_SIZE` | 10000 / 200 | 有界 SFTP handle 枚举；超限明确拒绝完整排序/过滤，不伪称仅200项远端分页 |
| `READ_TIMEOUT_MS/PAIR_TIMEOUT_MS` | 15000 / 120000 | 常规读超时可手动重试；配对超时取消挑战 |
| `NETWORK_ROLLBACK_SECONDS` | 120 | checkpoint自动回滚窗口；剩余时间由服务端返回 |
| `TASK_RETENTION_MS` | 86400000 | 完成任务元数据24小时；当前清理未完成记录继续保留 |

启动时拒绝负数、未知类型、队列低水位高于高水位等无效配置。阈值调整同步测试和运行配置，不改变业务含义。

桌面启动入口仅加载工作目录的 `.env.desktop`（可由 `DESKTOP_ENV_FILE` 指定），不加载包含站点 JWT 密钥的 `.env`。部署必须显式设置 `DESKTOP_PORT`、`FRONTEND_ORIGIN`、`AUTH_INTERNAL_BASE_URL`、`SSH_ALLOWED_TARGETS` 及至少32字节的非占位内部秘密；库函数的本地默认值仅供测试，不能通过启动检查。Origin 必须为单一 HTTP(S) origin，认证地址不得包含凭据、查询或 fragment；CORS/WS 仅允许配置的前端 origin。运行与预检入口见[部署指南](deployment.md)。

HTTP限额按端点注册：上传multipart不经过全量JSON parser，单块字节之外仅允许16KiB元数据/封装预算；错误路径同样消费或终止请求并释放句柄。JSON载荷大小与实际文件大小分别检查，不能由JSON转义开销推断远端文件字节。

### 公网运行边界

用户确认的修正契约：`SSH_TARGET_MODE=public`表示公开访客准入，不再表示“只准公网地址”。允许服务端已有路由可达的LAN、CGNAT、ULA、隧道、链路本地及本机SSH，不整段或整主机封禁；不建立新隧道或通用TCP代理。管理员`allowlist`模式仍兼容旧配置。实际进展见实施计划。

公开模式仅拒绝云元数据精确地址，以及内部认证/桌面控制面的IP+TCP端口。`SSH_PROTECTED_ENDPOINTS`显式配置额外控制面端点（`IPv4:port`或`[IPv6]:port`，不接受整IP、CIDR或通配）；自动保护固定认证端点和桌面监听端点，本机控制面覆盖本机网卡、loopback别名及通配监听。其他端口（包括同机22）不受该保护限制。旧`SSH_DENIED_TARGETS`非空时预检失败，必须迁移为端点，不默默沿用整IP封禁。云元数据精确列表和地址规范化由`desktop/ssh/targetPolicy.js`维护；IPv4映射及NAT64 well-known `64:ff9b::/96`别名不能绕过保护（不承诺识别管理员自定义的任意转发/转换）。域名所有解析结果须通过端口级保护，固定一个地址连接；实际socket地址与端口在指纹/认证前复核，DNS失败与网络不可达分别报告。

独立UID出站规则使用同一保护定义，只拒绝元数据和受保护端点，允许其他TCP及固定DNS、认证链路和已有连接回包，不再拒绝整个内网/本机。规则只作用桌面身份，不修改全站入站策略。固定认证通信是网络层必要例外，因此该端点的用户SSH输入由应用拒绝，不能声称网络层也完全不可达。例外不可由用户目标输入获得；DNS的53端口例外不扩展为整IP拒绝。公开模式生产预检要求固定IP认证地址、显式非空端点清单及已迁移配置。

访客凭证及主体契约见[认证扩展](../auth/desktop-sessions.md#公网访客身份)。工程初值：访客8小时、全局512访客、每来源最多8个未过期访客；创建6次/分钟/来源、全局60次/分钟；控制请求300次/分钟/来源和1000次/分钟/全局；建连每分钟主体5、来源10、目标5、全局60；密码提交每分钟主体5、来源10、目标5、全局60；WS每来源最多12条、全局128条。计数按固定窗口，到期清理，超限429/RATE_LIMITED及可重试时间，来源/全局限制不因换访客重置。32个全局连接额度同时包含DNS中的预留及预认证尝试，失败/取消释放；不是实测容量承诺。

本地档案以版本与访客/账号作用域存储。前置配置页新增默认本地，账号可显式选云端，访客不能云端保存；本地账号分区仍为account:userId，访客为guest，不互认领或自动上传。原位编辑沿原目的地更新，跨目的地另存、不删原记录，完整交互见[连接规格](connection-terminal.md#1-档案及连接表单m-02--r-conn)。访客档案不写桌面库；旧云端档案、指纹和任务表不删除、不改归属。访客信任在内存，账号信任独立于入口本地/云端选择；任务恢复元数据继续按上表保留。密码、正文、终端输出和编辑草稿均不扩大持久化范围。

## 6. 故障与清理原则

1. 任何异步结果携带所属 connectionId/operationId；前端更换 generation 后拒收旧结果，服务端仍完成自己的资源清理。
2. WS断开或身份过期：停止新动作，关闭PTY/SFTP/helper，保留可解释任务状态；远端已经提交的写入不能伪装回滚。
3. SSH断开：当前编辑草稿仅内存可读可复制，保存禁用；重连新connectionId，同一目标也须重新读取版本。
4. 正常切换：冻结新动作 → 汇总草稿/任务 → 用户处理 → 后端关闭旧连接 → 建新连接；取消任一步保留当前上下文。
5. 后端退出：停止接新连接、标记进行中任务、释放资源；不向所有 shell 发送任意 kill 命令，关闭PTY不等于杀掉远端所有子进程。
6. 临时文件清理失败独立记录，不覆盖原始业务错误；无凭据时不偷偷重连清理，等待用户对同一目标重新连接。
