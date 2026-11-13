# 08 公网网页 SSH 接口映射完整方案

**文档创建时间：** 2026-11-13T15:10:40+08:00

> **方向及鉴权已确认，公网网页前端（LD03/LD04）已按最新指示先行完成；本地映射后端与Windows原生管理（LD02/LD05）仍待实施。** 用户已选择“转换为浏览器接口”，强调“核心就是服务于网页上的ssh连接”，选择“映射访问密钥”，并明确要求先完成网站前端实现。已落实的前端页面交互、消费协议与保存流契约唯一维护于[连接与终端](../../../desktop/connection-terminal.md#公网网页本地接口连接)、[协议](../../../desktop/protocol.md#本地映射页面准入)和[文件与任务](../../../desktop/files-tasks.md#公网网页本地接口下载保存流local-direct)；本页保留宿主、监听、本机管理及待确认后端细化。授权、待决定事项和进度只见[计划入口](README.md)。

## 1. 目标、确认边界与成功定义

用户已确认方向：**网页仍由公网网站提供，页面提供“本地连接”勾选与映射的本地服务地址；浏览器直接访问本地HTTP/WebSocket服务，本地程序执行SSH/SFTP等协议并返回现有业务结果。** 插件不是此链路的必要条件，本地程序不提供网页托管。

```text
公网HTTPS网站 ──提供网页/APP代码──> 浏览器
                                  │
                    HTTP API + WS + 上传/下载
                                  │（浏览器网络权限 + CORS + 本地认证）
                                  ▼
                        本地程序的direct端口
                                  │
                     同一backend桌面业务核心
                                  │ SSH / PTY / SFTP / helper
                                  ▼
                       本机或局域网可达的SSH目标
```

- `127.0.0.1`表示浏览器所在设备；输入另一台设备的LAN IP时，SSH由那台运行本地程序的设备发起。它不是SSH目标地址输入框，也不是让公网服务器访问用户的127.0.0.1。
- 一个direct端口同时承载控制API、桌面HTTP、WebSocket和文件流；不是只换WS地址，也不是向网页暴露原始TCP就完成协议适配。
- 本地模式下SSH密码、终端及文件正文不经过云桌面中转；网站静态资源、网站登录及用户主动选择的云档案请求仍可访问网站。公网提供的网页代码仍能接触用户输入/内存数据，**不宣称零知识或对网站供应方端到端保密**。
- 成功是同一入口完成本地服务准入→SSH指纹核验→SSH登录→全部原Desktop能力→释放资源，且上传下载、身份隔离、错误与退出均可用；“探测成功”“HTTP 200”“终端连通”分别不能替代全功能完成。

本地程序的当前交付范围只保留连接接口和必要的本机映射管理：**移除07随包网页、静态托管、独立网页构建/装配依赖及打开本地Desktop等入口**，不是仅在菜单中隐藏网页。网页继续由公网网站提供。既有网站云端能力不在本次删除范围；用户没有要求顺带删除browser-extension源码或清空已有数据，不能扩大删除。原业务保持义务引用[03第5节](03-frontend.md#5-原功能逐项保持与验收追踪)，保留终端、文件和任务，不重做SSH/SFTP/helper核心。

这里的“映射”已经明确为**SSH目标服务→浏览器可用的HTTP/WS协议接口**，不是普通TCP/UDP原样转发，不增加通用代理、任意协议插件或远程桌面产品。示意：本机监听`127.0.0.1:17865`，网页用HTTP/WS调用该入口，由本地程序执行目标`192.168.1.20:22`的SSH/SFTP。地址仅为解释，不是发布配置或真实目标授权。

## 2. 当前事实、证据与技术选择

主要方法：沿“用户操作→HTTP/WS/文件→宿主身份→核心→响应”核对两端，再优先验证会推翻方案的浏览器假设。源码调查已足以形成方案；停止继续扩大调研，剩余真实浏览器能力以LD01核实。

### 2.1 已核实的项目切口

| 当前事实与证据（2026-11-13工作区） | 设计影响 |
| --- | --- |
| `workspace/frontend/src/api/desktopBridge.ts:DesktopTransportKind`仅有cloud/local-extension/local-web；`transport/index.ts:createLocalDesktopTransport`实际创建扩展适配 | 新建独立direct类型/工厂，不把原工厂悄悄替换成HTTP |
| `src/api/desktop.ts:desktopRequest/captureDesktopRequestContext/getDesktopCacheScope`已有分派、冻结上下文和缓存scope；`features/desktop/entry.ts:getAccountDesktopTransport`固定网站云通道 | 复用分派；显式修正`publicRequest`默认走网站的切口，网站云档案仍走原网站认证 |
| `src/stores/desktop.ts:switchConnectionMethod/detectLocalConnection/initializeDesktop`及身份watch有多处仅分支判断local-extension | 逐项审计“本地模式”语义，不能只给union增加一个字符串 |
| `transport/nativeBrowser.ts:openNativeControl/startNativeDownload`使用当前站点host及同源隐藏iframe POST | direct必须从固定服务origin生成WS URL；跨站下载不能照搬旧表单 |
| `runtime/DesktopRuntime.ts:triggerBrowserDownload`先异步取票据；`apps/FilesApp.vue:download`与`apps/ViewerApp.vue:download`是点击调用方 | 若用保存选择器，必须在首次异步网络请求前取得用户授权的目标句柄 |
| `workspace/local-runtime/src/auth/webAccounts.cjs`已有本地账号、父登录/页面会话及Strict cookie | 新映射不依赖这套账号；移除网页装配，但不清空旧账号数据；只复用适用的有界会话/撤销机制 |
| `webHostPolicy.cjs`限制同源且拒绝跨站；`runtimeHostPolicy.cjs`按真实socket选择入口 | 新映射需独立来源策略；网页listener退出，保留的扩展/云入口不全局放宽 |
| `workspace/backend/desktop/app.js:createDesktopApp`在CORS之前执行local hostPolicy，下载票据与WS仍核owner/sid | 必须处理预检顺序及错误响应头，保留业务认证和资源归属，不能只加一个Origin白名单 |
| `createLocalRuntime.cjs`及`config.cjs`目前仅extension/web/combined，启用web必需静态资源；`tools/desktop-local-config.cjs`当前校验强依赖扩展公钥/ID | direct需要API-only能力与按能力校验，不强行借用web或伪造扩展参数 |

表中前端`src/`路径相对`workspace/frontend/`，`transport/runtime/apps`相对其`src/features/desktop/`；仅列文件名的宿主模块位于`workspace/local-runtime/src/`。已有文件/测试不表示新链路已实现或实测。

### 2.2 外部能力证据与适用限制

2026-11-13查阅原文：

| 问题/来源 | 资料结论 | 本项目仍需证实 |
| --- | --- | --- |
| [Chrome Local Network Access指南](https://developer.chrome.google.cn/docs/modern-web-guidance/guides/security/local-network-access?hl=en) | 公网网页须HTTPS；本地/回环请求受LNA权限及标准CORS约束。当前指南介绍`targetAddressSpace`、`local-network`/`loopback-network`，并区分WS的本地字面地址条件；旧PNA响应头不是通用解决办法 | 原计划Chrome148+不能被解释为每个148版本都具备指南全部行为；以实际版本验证HTTP、WS、拒绝/撤销和网站策略，不能拿localhost开发页替代公网HTTPS场景 |
| [Chrome File System Access指南](https://developer.chrome.google.cn/docs/capabilities/web-apis/file-system-access?hl=en) | `showSaveFilePicker`需要安全上下文和用户激活；响应流可以直接写入可写文件流 | 用户点击链、文件句柄取得时机、跨源响应流、保存取消/磁盘错误、文件实际落盘仍须实机验证 |

实现采用有界的浏览器能力适配：权限查询捕获不支持的异常；不把“不支持查询”等同拒绝，也不查询旧的`local-network-access`名称。首次请求由用户点击触发，不在页面加载时扫描端口或弹权限。`fetch`依据校验后的地址空间设置受支持的`targetAddressSpace`；WebSocket构造器不传该选项对象。TypeScript以局部显式类型兼容新增字段，禁止`any`。

浏览器HTTP/WS错误常不暴露准确原因；除确证的权限状态/服务错误码外，反馈为“无法访问，检查程序、地址、浏览器权限及网络”，不把所有TypeError伪报成未启动或CORS。网站CSP的`connect-src`/`upgrade-insecure-requests`、Permissions-Policy、企业策略也须检查；若现行策略拦截，先确认有边界的部署调整，不能建议关闭浏览器安全开关或假设CORS可以覆盖它。

### 2.3 有效候选与推荐

| 选择 | 收益/缺陷 | 推荐及改选条件 |
| --- | --- | --- |
| 每条映射独立访问密钥→页面内存令牌 | 无账号初始化/后台；可单条重置，适合映射管理；同密钥使用者共享准入权限，刷新需重新填写 | **用户已选择**；高熵随机密钥，不使用网站token或SSH密码；详细生命周期见第5节 |
| 临时配对码→页面令牌 | 不分发长期密钥，但每个新页面/刷新都需要本机托盘操作 | 本轮未选，不并行实现第二种准入 |
| 本地账号＋父登录/页面令牌 | 支持账号管理，但增加首管理员初始化、密码恢复和权限维护 | 被本轮密钥选择取代；旧账号源码/数据不等于新映射的运行依赖 |
| 跨站cookie登录 | 可复用表面流程，但现有Strict cookie不可跨站，HTTP也不满足常见SameSite=None; Secure条件 | 不推荐，不全局放宽旧cookie或依赖浏览器例外 |
| fetch响应流→文件保存流 | 有界内存、可观察磁盘写入与取消；依赖桌面浏览器文件保存API及用户激活 | 推荐为首版主路径，须LD01验证；不支持时在创建下载任务前明确阻断，不自动退回大Blob或插件 |
| 原生跨站HTTP表单/下载链接 | 可能触发混合内容下载策略，难传页面认证且难观测落盘 | 不作为direct默认；保留的云/扩展链路仍按各自契约 |
| 旧端口上直接放宽Origin | 表面少端口，但会改变旧通道的安全前提与凭据准入 | 不推荐；新独立listener共享同一核心，开发和回归边界更明确 |

鉴权方向已经选择，其余细化按第11节确认。若真实浏览器不能完成HTTP/WS或流式保存，返回受影响技术选择；TLS或插件只能作为重新讨论的备选，不能静默恢复已要求移除的本地网页或取代直连目标。

## 3. 宿主、监听与地址约定

### 3.1 一个核心，独立direct入口

- 本地程序维护多条映射，每条固定`mappingId＋SSH目标host/port＋本地listenHost/listenPort＋接口协议＋启用意图`。同一映射端口承载`/api/local-direct/v1/*`、`/api/desktop/*`、`/api/desktop/ws`及文件流；根路径404，不挂HTML、APP分包或管理网页。17865只作为首条映射的建议端口，不是所有映射共用或硬编码的端口。
- 每条默认回环监听，可显式选择本机RFC1918接口或全部IPv4接口；扩大到LAN必须说明HTTP明文风险，不能自动改防火墙。端口冲突按真实绑定范围检查，通配监听与同端口指定地址也算冲突。旧网页17864入口退出交付；未被本次要求删除的旧扩展入口不能被无意覆盖。
- 所有映射共享一个`createDesktopApp`、connectionManager、taskRegistry、业务库及进程级限额。宿主从真实socket取得`mappingId/generation/监听origin`，客户端不能用header指定映射、放宽目标或伪装来源。身份、desktop、票据、任务再绑定该映射及代号，不能在另一端口复用。
- 目标host/SSH端口由映射固定。认证后返回规范目标供网页选择/核对，指纹探测和连接均核对同一目标；网页提交不同目标返回`LOCAL_DIRECT_TARGET_MISMATCH`，不忽略冲突后悄悄改连，也不允许换host绕过。SSH用户名/密码仍由网页当前登录提交，密码不进入映射配置。固定host仍须走原DNS/实际socket及控制面保护，所有映射监听入口均受保护，避免映射回自身形成循环；DNS正常变化仍沿原指纹核验，不能取消主机身份检查。
- 启用映射只开放接口，不主动SSH登录。停用/修改一条映射只释放其页面、SSH、PTY和任务，不关闭其他映射。共享核心/库初始化失败影响全部映射；单条端口占用等故障仅标记该条失败，其他映射可继续。不得为隔离一条错误而复制业务核心。
- 默认仅接受真实回环/私网客户端，Host/Origin/转发头及HTTP/WS策略继续逐请求核验。第一版服务侧协议为SSH（含SFTP），浏览器侧为HTTP＋WS；HTTPS/WSS、IPv6、域名发现及自动证书配置未纳入，不能只因控件存在就声称支持。

### 3.2 用户填写的是服务origin

前端和宿主都执行校验，前端只校验输入不能替代宿主防护：

| 输入 | 推荐行为 |
| --- | --- |
| `127.0.0.1:17865`、`localhost:17865`、`http://192.168.1.20:17865/` | 无scheme按http解析，规范为`http://host:port`；允许回环IPv4、localhost、RFC1918 IPv4及显式端口1024–65535，末尾`/`可省略 |
| 用户名/密码、query/hash、非根路径、控制字符、模糊数字IP、任意DNS/公网IP | 拒绝并指向地址字段；不从输入读取token，不允许自定义API前缀或绝对业务URL |
| `0.0.0.0`、`file:`、`javascript:`、`ws:`/`wss:` | 拒绝；监听通配地址不是浏览器访问地址，WS由HTTP origin派生 |
| `https:` | 当前便携宿主只提供HTTP，明确提示尚未配置TLS，不降级或假称已有wss。若要TLS须确认端到端证书/监听方案，而非只改URL |

固定业务路径用经过校验的origin拼接，拒绝`//other-host`、协议切换及路径逃逸；`fetch`使用`mode:'cors'`、`credentials:'omit'`、`redirect:'error'`及取消信号。服务地址保存到网站origin下的非秘密偏好，不接受查询参数、消息或远程API静默覆盖，不自动扫描LAN/多个端口。

## 4. 连接页交互与前端落点

网站前端连接页交互、状态机、地址草稿/生效分离、映射访问密钥与SSH密码分离、LAN明文确认及固定目标核对规则，已迁入[连接与终端规格](../../../desktop/connection-terminal.md#公网网页本地接口连接)作为唯一owner，不在本计划重复维护。实现落点见`workspace/frontend/src/pages/desktop/connections.vue`、`src/stores/desktop.ts`及`tests/desktop/connection-panel.test.mjs`。

## 5. 映射访问密钥与页面凭据生命周期

### 5.1 已选择每条映射独立密钥

用户已选择该鉴权方向，取代本地账号候选。密钥只授予**使用某条映射接口**的权限，不等于SSH登录、不授予本机管理权限；持有同一密钥的人共享映射准入，不承诺本地多用户账号隔离。各页面的desktop/connection/任务仍严格按sid隔离。

| 凭据/身份 | 当前设计 |
| --- | --- |
| 映射访问密钥 | 本机提交新增映射时由CSPRNG产生256位随机值，禁止默认值、人选弱口令或复用SSH密码；仅经本次生成操作的短期stdio回执向受信原生窗口交付/展示，不从普通get查询。配置仅保存版本号和带mappingId域分离的SHA-256摘要，以定长恒定时间比较；高熵密钥不是低熵密码，不依赖账号scrypt |
| 页面token | 密钥只用于`POST /sessions`交换；返回256位随机token，后续`Authorization: LocalDirect <token>`。服务端存摘要，工程初值为10分钟滑动租约、12小时绝对期限；单飞续期不延长绝对期限，无父登录/cookie |
| 绑定 | token绑定真实listener的mappingId/generation/keyVersion、instanceId/bootId、规范服务origin、精确网站Origin和document clientInstanceId。跨端口、停用重启后的代号、旧key版本均拒绝；客户端自报mappingId/owner不能扩权。generation为每boot内宿主递增整数，重开boot不同，不依赖客户端计数 |
| owner/sid | owner=`local-direct:<mappingId>`，sid=`local-direct-session:<随机值>`；映射内主机信任按原目标/SSH用户名规则共享，不继承旧网站、extension或local-web信任。页面之间不能凭共同owner接管别人的desktop/任务 |
| WS/下载ticket | 沿核心短期、单次、owner/sid/desktop/operation绑定，再核映射/代号/key版本与网站Origin；WS首帧及下载POST正文携票据，绝不放URL |

浏览器密钥输入在交换完成、失败或取消后清空；token仅存在当前document的transport私有内存，不进Pinia可序列化状态、localStorage/sessionStorage、URL、日志或广播。刷新/新页面重新填写密钥；服务端遗留页面10分钟内按租约回收，不出现孤立12小时父登录。创建请求单飞，同requestId/同载荷仅允许30秒内重取有界内存回执；载荷冲突409、已结束410。回执为重取保留的原始token必须计入上限，不谎称服务端从不暂存可重放原值。丢失回执不自动重发密钥，用户明确重试才是新意图。

旧Local/LocalWeb/cookie/网站Bearer不能进入映射接口，direct token不能进入旧listener。鉴权失败统一401、限速429；工程初值为每映射4个活动页面/进程合计64个，建页每真实客户端与映射组合30次/分钟、进程合计120次/分钟，满额拒绝而不踢其他页面。全局SSH/PTY/任务/文件上限仍共享，不以每条映射再建一套核心翻倍。不借新token重放SSH密码、终端输入、写请求或系统事务。

网站退出/切账号关闭本页旧direct会话，同账号网站token轮换不打断。主动断开仍走网页草稿/队列/任务守卫；被动停用、修改或密钥重置立即撤销权限并释放该映射资源，不能等待网页代为批准，但保留网页只读草稿。退出一个页面不踢同映射其他页面；映射级动作按第10.6节显示全部受影响资源。

### 5.2 密钥生成、遗失和重置

- 新建默认停用，不自动监听或SSH登录；配置与密钥摘要同一次原子保存，确认保存后才一次展示/允许复制原始密钥。常规列表、设置回读和诊断只返回`keyConfigured/keyVersion`，没有“查看旧密钥”。
- 遗失后在本机对固定mappingId执行“重置访问密钥”，先确认该映射全部页面/连接/任务中断；新摘要持久成功后撤销旧token/ticket/WS/SSH，返回新密钥。其他映射不受影响。复制失败如实提示，可在当前一次展示中重试；关闭后只能再次重置，不能从摘要恢复。
- 修改SSH目标时同时换密钥，防止旧密钥持有人无意取得新目标准入；只改监听地址/端口则保留密钥、撤销运行会话。停用/重新启用和程序重启保留密钥，但不恢复旧页面或SSH；删除移除该映射摘要，ID不复用。
- 保存回执丢失先按revision/keyVersion查询，标明结果未知；不得盲重放重置。原始密钥仅在短期有界IPC回执/当前窗口中存活，结束清除引用；不宣称能擦除系统剪贴板历史或JS/Go所有内存副本。
- 无`/bootstrap`、`/recover`、`/accounts`及网页发码/改密钥接口；不需要网站在线才能管理映射。不删除已有web账号/档案数据库，不把旧信任或凭据自动迁移为映射授权。

本机同一OS用户可控制程序、配置和stdio，本方案不抵御本机恶意程序；HTTP不抵御LAN窃听/篡改。持有密钥仍须再通过目标SSH认证，两个秘密分别处理。

## 6. 来源、CORS与控制面API

### 6.1 来源校验与预检顺序

1. direct允许的**网站**origin来自发布配置的精确列表，非`*`，拒绝null/opaque/任意反射；网页输入的**服务**origin不能被拿来添加网站白名单。先验证Host/真实listener/客户端范围/转发头，再检查Origin是否精确允许。
2. 对合法Origin的OPTIONS，仅校验路径、请求方法和请求头白名单，返回204；不要求token、CSRF或创建会话。预检绝不执行业务。普通请求仍逐次检查来源、身份和owner/sid；Fetch Metadata允许经过验证的direct跨站cors请求，而不放宽旧web的cross-site拒绝。
3. CORS仅在direct响应上设置精确`Access-Control-Allow-Origin`及`Vary: Origin`，预检还区分请求方法/头；无需`Allow-Credentials`。方法白名单为GET/POST/PUT/PATCH/DELETE/OPTIONS，请求头为Authorization、Content-Type、X-Desktop-ID、Idempotency-Key，不接受任意头名回显；core上下文仍按既有请求体/路径传递，不虚构额外认证头。响应暴露Content-Disposition、Content-Length、X-Image-Width、X-Image-Height，保留可安全读取的Content-Type等标准头；后续新增业务头时生产方、消费方与此白名单一起更新。
4. 合法来源的401/403/409/429/503也带正确CORS与`Cache-Control:no-store`，让网页取得错误码；非法Origin不返回许可头。限制JSON大小、请求头、登录并发、上传分块和错误正文，不把文件流整包读入内存。
5. `createDesktopApp`当前在CORS前执行hostPolicy，实施须抽出或注入按listener的CORS策略，避免旧内层CORS二次覆盖direct响应。云及保留的扩展默认保持；移除web装配，不通过全局放宽或伪造Origin/Host/Authorization适配内部核心。
6. WS upgrade单独检查真实direct listener、Host及精确网站Origin；浏览器WS没有fetch CORS预检，但仍受LNA/混合内容和来源策略约束。首帧票据认证前无业务帧，沿原超时/单次票据限制，拒绝跨源重用。

不新增旧PNA头作为“通用兼容补丁”；不使用`no-cors`不透明响应绕开策略。全局helmet/CSP/反代头若涉及网站部署须先核实，不顺手修改生产服务。

### 6.2 direct控制面契约

`/api/local-direct/v1` 页面准入、续租、释放、错误码及请求头/路径白名单已迁入[协议规范](../../../desktop/protocol.md#本地映射页面准入)作为唯一owner。后端实现必须严格兑现该契约，HTTP端不开放映射列表/设置/增删改/密钥重置。

## 7. 前端transport与文件下载落点

- 前端 `src/api/localDirect.ts` 与 `src/features/desktop/transport/localDirect.ts`（`LocalDirectDesktopTransport`）、Store 通道切换/准入/固定目标核对及连接页交互已完成，架构映射见[开发映射](../../../desktop/development.md#2-已接入代码与验证映射)。
- SFTP 浏览、编辑、分块上传与推荐的 `showSaveFilePicker` 流式下载主流程契约唯一维护于[文件与任务规范](../../../desktop/files-tasks.md#公网网页本地接口下载保存流local-direct)；`DesktopRuntime.triggerBrowserDownload` 已在首个网络 `await` 前同步调用 `prepareDownload`，并在任务中心展示核心与本地流式写入双结果摘要。

## 8. 中断、恢复与安全边界

- 探测返回instance/boot/协议/映射代号；停用、目标或监听变更、密钥重置、实例替换均使原租约失效，重新准入建新sid，不接管旧PTY/任务。P-16同sid一次重建语义不得跨映射代号/密钥版本/boot/地址使用。
- 映射正在监听不等于SSH可达，密钥准入成功不等于指纹或SSH认证成功；错误按监听/准入/SSH阶段反馈。无helper只按原能力分项降级，不隐藏网络、蓝牙、音频或任务中心。
- 主动切换有未保存内容时仍支持保存/放弃/取消；每次保存前后重验原context。原地址已不可达时不无限阻塞退出，也不把旧草稿保存到新目标；提供只读保留/复制或显式放弃。
- 网络事务、checkpoint、challenge及确认始终用原sid/目标/操作号；断网后沿现有unknown/回滚核对，不绕过互斥、不重放apply。新登录不能继承旧sid的系统事务权限。
- 密钥/token、SSH密码、文件正文不进遥测/日志/错误URL；必要日志仅有脱敏endpoint、mappingId、协议、阶段和错误码。服务origin偏好可以存储但会暴露内网地址；不持久化浏览器秘密。
- 浏览器权限授予、CORS白名单、Host限制都不等于认证；HTTP回环也不提供程序身份的TLS证明。端口被冒用、网站XSS、恶意扩展、本机恶意程序及LAN中间人风险如实说明，不通过自制前端加密声称解决。

## 10. 配置、构建、托盘与迁移

### 10.1 按能力校验，配置仍只有一个owner

推荐新增API-only映射运行能力；`web/combined`的本地网页交付退出本次产品目标，不能继续把它们作为需要保持的发布模式。旧配置遇到web能力必须给出明确迁移/不支持说明，不静默继续托管。扩展能力未被明确要求删除，如何与映射交付组合只做必要兼容，不作为直连运行依赖。构建、运行、READY和launcher同步按当前能力核验；具体命令仍待实现，不提前使用不存在的参数。

公开发布配置仍唯一维护于根`config/desktop-local-public.json`。推荐升级为`schemaVersion:2`能力分区：共享`websiteUrl/allowedWebOrigins`，可选`extension`块存原bridgeVersion、公钥/ID/端口，可选`direct`块存directProtocolVersion/suggestedPort。建议端口不是已创建映射，不发布真实目标/密钥。兼容读取旧v1形状，不维护两个源文件；校验器/类型声明/前端注入/扩展生成/本地defaults与测试同步。

| 发布能力 | 必需输入 | 不应依赖 |
| --- | --- | --- |
| direct | 实际允许的网站HTTPS origin、direct协议/端口、核心与本地宿主、锁/许可/来源清单 | 扩展公钥/ID、扩展包、Desktop静态资源 |
| 旧web/combined网页能力 | 已退出当前交付；实施须移除静态装配、托管及相关菜单/构建依赖 | 不得因旧独立网页产物/许可缺口阻塞API-only映射 |
| extension或含该能力 | 原真实origin/固定ID/公钥及扩展协议配置 | 不得用direct配置缺字段的情况悄悄降级 |

实际发布origin仍待提供，不能用源码代理URL或示例替代。缺配置时主站构建继续允许注入null、云端照常；手动服务地址不意味着本地包可无网站来源白名单。用户配置承载第10.5节的映射，不允许网页添加网站Origin；数据目录仍沿原启动配置，不纳入映射表单。

### 10.2 装配与用户操作

- `createLocalRuntime/config`移除静态资源加载、web listener和网页cookie/账号路由装配；新映射鉴权不依赖本地账号。同步核心配置/控制面保护以支持多个映射。单实例及数据库锁先建立唯一核心，单条启动失败按第3.1节隔离；统一shutdown和流终结沿10秒边界。
- `build-runtime/assemble-win/package-win`及Go `inspectPackage/runtimeStatus.valid`同步映射能力、管理就绪/核心状态、映射状态快照、源码/协议/配置hash和按能力required文件，不再用唯一directPort证明全部就绪。不丢失封闭清单/生产依赖闭包/原生SQLite校验；API-only包不带`web/`或独立前端产物，也不必带`extension/`。
- 托盘、设置及本机管理行为见下方第10.3–10.7节，围绕映射而不是本地网页/账号后台；移除打开本地Desktop和本地网页地址菜单。必要时仅提供打开固定公网SSH网页的便利入口，这不构成由本地程序托管网页。
- 发布/使用说明以现有[local-runtime发布说明](../../../../workspace/local-runtime/release/README.md)为入口，实施时写入映射步骤：启动→本机新建映射/取得密钥/启用→访问HTTPS网站→填映射入口与密钥/允许网络权限→核对目标→原SSH流程；列逐条启停/修改/删除、密钥遗失重置、手动防火墙、LAN风险、更新/退出及浏览器支持范围。
- 不修改网站deploy、自动版本递增或生产环境；不自动安装证书/防火墙/开机服务，不自行启动程序。正式Windows包依然需干净可追溯源码、目标Node/SQLite和工具链；Linux构建/替身不代表Windows可用。

移除网页能力不等于清空旧账号、档案或信任数据，也不自动迁移其信任到新映射。旧网页配置不能直接变成无目标的有效映射，须明确迁移提示。扩展ID及已退出产物的独立网页许可不作为映射源码或API-only装配的前提；实际进入产物的核心/宿主依赖仍须合法可追溯。

### 10.3 后端先行的交付边界与现有菜单事实

用户要求先实现后端并细化设置/右键，随后明确设置围绕服务映射、移除本地网页、专用于网页SSH。当前按**Windows local-runtime＋本机映射管理/托盘＋backend核心适配**细化，不指网页SettingsApp的远端Ubuntu设置。后端优先与密钥鉴权不再重问；原生窗口及整体行为仍待本次确认。

2026-11-13定向核对源码：

| 已有入口/关键符号 | 当前真实范围与缺口 |
| --- | --- |
| [`launcher/main_windows.go`](../../../../workspace/local-runtime/launcher/main_windows.go)：`runTray` | 已有状态/版本/端口/活动连接摘要、打开SSH网页、配对码/配对撤销、日志和退出；没有“设置”、配置表单或手动重启。不是Windows已验收说明 |
| [`launcher/web_windows.go`](../../../../workspace/local-runtime/launcher/web_windows.go)：`newWebTray/webTray.handle` | web/combined已有打开本地Desktop、LAN地址、初始化/恢复账号菜单；不能当作direct菜单，生成的旧web码不能直接发到公网网页 |
| [`src/config.cjs`](../../../../workspace/local-runtime/src/config.cjs)：`loadLocalConfig` | 用户`config.json`目前只接收原port及适用时的webPort/webBindHost；没有写配置入口、direct字段或保存/生效区分 |
| [`src/lifecycle.cjs`](../../../../workspace/local-runtime/src/lifecycle.cjs)：`attachManagementProtocol`、[`src/createLocalRuntime.cjs`](../../../../workspace/local-runtime/src/createLocalRuntime.cjs)：`status/command` | 已有受信stdio及status/shutdown/配对/网页账号动作；没有settings读写、手动重启、活动页面/PTY/任务汇总。现有计数是desktop/connection，不能当作登录人数 |
| [`src/main.cjs`](../../../../workspace/local-runtime/src/main.cjs)：`main`、[`launcher/process_windows.go`](../../../../workspace/local-runtime/launcher/process_windows.go)：`startChild/stop` | 当前业务启动成功后才装配管理协议；失败后退出/清理。新增可修正设置及重启需调整生命周期，不能只增加菜单文字 |

建议先交付：**映射配置/固定SSH目标约束、逐条监听与启停、密钥/页面令牌、HTTP/WS来源保护、同一SSH/SFTP/任务核心、受信本机管理、托盘/原生映射设置、网页托管及装配依赖移除、API-only构建和必要局部检查**。网站勾选/密钥表单/transport、保存选择器与浏览器联调后做；服务端上传下载不能删除，“后端完成”不等于网站已可用。

上表实现路径均相对`workspace/local-runtime/`。这里的Windows本机托盘不是网页桌面任务栏的设备托盘；本次细化不构成对计划O-08网页托盘范围的决定或修复。

普通的策略、认证、配置和管理生命周期可以在确认本范围后用无监听替身先实施；涉及真实HTTPS→本地HTTP/WS及文件落盘的结论仍待LD01。DC-02的网页下载交互不作为纯后端模块开工的审批前提，后端使用既有流式内容接口，不提前绑定新的浏览器保存行为。

### 10.4 右键菜单与状态信息（推荐）

保留当前托盘库，左/右键均能找到同一菜单；Win+B、菜单键/Enter可进入，Esc收起。API-only映射布局：

```text
状态：监听 2 条 / 停用 1 条 / 失败 0 条 （只读，示意）
管理映射…
新增 SSH 映射…
映射                                 ▸ 每条名称与状态
                                      ▸ 复制接口地址 / 启用或停用
                                      ▸ 编辑… / 重置访问密钥… / 删除…
打开 SSH 网页
────────────────────
打开日志目录
关于…
重试核心启动                          （仅核心失败时）
退出
```

| 项目 | 具体动作与启用规则 |
| --- | --- |
| 状态行与悬浮提示 | 区分管理就绪、核心启动/失败、映射监听/停用/失败；tooltip补版本/活动SSH数及LAN暴露摘要。无映射提示“请新增SSH映射”，不是启动失败；监听不等于SSH已连接，不塞秘密 |
| 管理/新增映射 | 打开同一原生设置窗口，重复打开聚焦；新增直接进入空草稿。不依赖网站在线，不开本地网页，关窗口不停止后台 |
| 单条映射动作 | 固定mappingId和revision，不按列表位置取对象；停用时显示启用，已保存启用但监听失败时显示重试，执行中禁用冲突动作。编辑/删除/重置复用下节及10.6节影响确认；列表有界分页，每页20项 |
| 打开SSH网页 | 只开发布配置已校验的HTTPS入口，不加token、授权码或本地地址query；网站不可达时明确失败，不改开本地托管页 |
| 复制接口地址 | 只针对所选运行中映射：精确绑定回环才列回环，精确LAN绑定只列该接口，通配绑定列实际回环/私网接口；不提供0.0.0.0、无监听接口或推测可达地址。不把URL加上密钥，复制失败明确反馈 |
| 打开日志目录 | 只打开固定用户数据logs目录；不打开网页或HTTP返回的任意路径。日志不存在时说明，不通过打开目录触发业务 |
| 关于… | 原生只读信息框：local-runtime/核心/Node/launcher版本与来源标识、当前启用能力、正式包/验证快照说明及随包许可入口；缺失项明确未知，不从互联网查“最新版本” |
| 重试核心启动 | 仅全局核心失败且旧核心已完整释放时可用；修正配置后用户明确重试，不在运行中提供替代逐条启停的整服务重启。没有可信IPC/进程时明确错误，不后台自动拉起 |
| 退出 | 有活动资源或状态未知先确认；取消完全保留。确认结束所有已启用入口、会话、PTY/传输/系统任务和受监管Node，10秒超时只处理本产品Job；不保证结束远端nohup/tmux |

纯映射包不显示扩展配对；保留的扩展交付按原能力独立管理，不成为映射的前提。**不再出现打开本地Desktop、本地网页地址、本地账号/初始化/恢复或web/combined网页菜单。** 退出影响整个宿主，单条动作只影响该映射；不存在的能力不放灰色假开关。

启动/变更期间只禁用冲突对象/动作，不冻结其他映射；全局核心失败仍能进设置修正、查看诊断并重试。包完整性/来源失败不启动Node，不能以设置绕过验包。IPC失败后旧快照标时间/过期，不继续显示“正在监听”。

### 10.5 设置窗口显示什么、可以修改什么（推荐）

推荐小型**Windows原生设置窗口**，不引入Electron、完整Fyne、WebView或管理网页；原生控件跟随Windows字体、DPI/高对比度，不复制网页六主题到Win32。以映射列表＋选中对象编辑/详情为主，不建设账号后台。具体尺寸是实现细节，不新增网页视觉令牌：

| 分组 | 只读信息 | 本期可执行操作 |
| --- | --- | --- |
| 映射列表 | 名称、`SSH host:port → HTTP＋WS listenHost:listenPort`、启用意图/实际状态、该条活动SSH数及错误摘要 | 新增、编辑、逐条启用/停用/重试、复制接口地址、重置密钥、删除；空列表只展示新增引导 |
| 编辑/详情 | 下表字段；已保存/实际生效值、映射ID/代号、key版本（不含摘要/原值）、页面/desktop/SSH/PTY/在途任务分别计数 | 保存并应用；取消草稿。影响现有资源的保存/停用/删除/重置先确认，普通改名不打断 |
| 全局状态与安全 | 管理/核心阶段、版本/运行时长、所有映射及保留通道资源汇总、允许的网站origin只读、LAN HTTP风险 | 手动刷新、核心失败时重试；来源/能力/数据目录不是映射表单可写项 |
| 诊断与关于 | 最近安全错误码/时间/阶段、固定数据/配置/日志目录、版本/来源/许可及浏览器验证状态 | 固定目录、脱敏摘要；不自动联网、探测SSH或上传日志，不含密钥/终端正文 |

| 映射字段 | 类型、默认及校验 |
| --- | --- |
| `id/name` | id由宿主生成且不变/不复用；name可空，回退目标host:port，最多64字符，不允许控制字符 |
| `target.protocol/host/port` | protocol固定`ssh`，含PTY/SFTP及现有helper；host必填沿核心规范且最多253字符，port整数1–65535默认22。目标不必在新增时在线，保存/启用不做SSH探测，不允许带URL/密码 |
| `listen.host/port` | host默认127.0.0.1，可选当前本机RFC1918地址或显式0.0.0.0；port整数1024–65535，首条建议17865。内部冲突含通配覆盖及保留扩展监听；不静默改端口 |
| `browserProtocol/enabled` | 固定`http-ws`，界面写“HTTP API＋WebSocket（含文件流）”；新建默认停用。启用只绑定接口，不发起SSH；HTTPS/WSS/TCP/UDP不做可选假项 |
| 密钥状态 | 新建生成、只展示一次；既有仅可重置，规则见第5节。无SSH用户名/密码或本地账号字段 |

数量工程初值最多32条映射，列表/IPC分页有界；不是承诺32条同时满载的性能指标。概览不能漏算其他通道，`activeTasks`包含运行、等待确认和结果未定，未知是null而非0。复用现有5秒本机状态快照，详情打开/手动读，不新增后台SSH轮询。

底部“保存并应用/取消”，点X/Esc/关闭有未保存草稿先确认；成功提交后关闭不撤销配置。保存失败保留草稿，状态刷新不覆盖编辑。监听/目标变更可能中断该条资源，须按下节确认，不要求重启整个服务；结果分别显示“已生效”“已保存但监听失败”或“结果未知，正在核对”，不合称成功。没有网站接入时，只能交付管理和接口，不声称用户网页全流程已可用。

密钥仅在生成/重置成功的专用一次展示中可复制，警告系统剪贴板可能同步；不出现在常驻菜单/诊断/URL。原生列表支持键盘选择，动作有可见按钮，不只靠右键；字段有标签/就地错误，失败焦点回字段，模态取消回原对象。异步请求不能阻塞消息泵/监管/退出，旧窗口或映射代号回执丢弃。

不新增开机自启、Windows服务、自动证书/防火墙/更新、远端开关机、数据目录迁移、清库、备份、任意Origin编辑或语义不明的暂停；以明确的映射启停管理接口。

### 10.6 映射保存、生效与资源释放（推荐）

1. Node是唯一配置读写owner。`<dataDir>/config.json`新增带schemaVersion的`mappings[]`，含上表字段及仅宿主可写的keyVersion/keyDigest；同一原子文件避免配置与密钥摘要跨库半提交。公开defaults只给建议端口/能力/来源，不含映射/真实目标/秘密；UI安全快照隐藏摘要。旧网页配置明确报告已不支持，不启动web或自动造目标，不清空旧数据库。
2. 每次变更携`expectedRevision`，映射动作再携固定ID/generation；写入队列串行，提交点重验revision/对象和影响。外部编辑先核对文件摘要，不静默覆盖。合法外部修改只更新saved快照/待应用提示，不热切换活动目标；用户显式应用仍走相同影响确认。坏JSON/不可读不猜默认覆写，原运行映射不因读错自动改连，阻断变更并给修复指引。
3. 停用/删除、目标/监听修改、密钥重置先取本条影响快照；有页面/desktop/SSH/PTY/任务或状态未知时确认中断，明确本机程序不能代存网页草稿。确认绑定mappingId/revision/generation/影响版本；执行前短暂封闭本条新增准入并复核，新增资源则解除闸门后重新确认。取消不写文件/不关闭旧资源；既有心跳/续租/释放、取消和安全事务回执不被确认闸门拦截。其他映射不冻结。
4. 先完整写同目录临时文件/同步/原子替换并回读，才报告已保存；替换前失败保留原配置和运行资源/草稿、解除本次闸门。替换后回读或回执丢失为结果未知，先查询revision/操作回执，不能盲重试/回滚。保存只证明意图持久，不证明端口可绑定。
5. 持久成功后按本条代号封闭旧准入，撤销本条token/ticket，终结其HTTP文件流/WS、关闭PTY/SSH、取消或终结任务并保留unknown/远端回滚语义。先排空旧代号，再按新配置绑定/开放新代号；不恢复旧SSH，不重放输入或写动作。改名不变代号不打断；目标修改同时更换密钥。删除后保留临时清理状态到资源确实释放，不能从UI消失掩盖残留。
6. 默认保存停用条目不绑定；启用保存后实际绑定才显示“正在监听”。端口占用/接口消失仅令该条saved.enabled=true/effective=error，拒绝准入、不静默换端口/目标/回滚；其他映射继续。用户可修正或显式重试，启动时逐条尝试一次，不后台循环重试。停用必须保存enabled=false，重开程序仍停用；无映射是正常管理态。
7. 单条清理沿10秒边界，超时保持失败/封闭、禁止新代号并存，允许重试清理；不得为救一条自动杀共享Node或关闭其他映射。全局退出才沿原统一shutdown/受监管Job边界；全局核心失败先完整释放旧核心/数据库才允许明确重试，不能双核心/双锁。
8. 受监管管理协议在业务初始化前就绪；核心失败保留无业务监听的管理态，配置/诊断可读修正，不把管理握手当全部映射READY。包校验失败仍不启动Node。子进程死亡显示失败/只读缓存，用户明确重试才重建；原生消息循环不阻塞IPC/退出，回执核窗口和运行/映射代号。

映射状态：`disabled → starting → listening`；停用/修改/删除先`stopping`，释放后转`disabled/starting/已删除`；启动或清理失败为`error`且带阶段。`saved.enabled`是持久意图，不从SSH是否连通反推，列表同时展示意图与实际结果。

### 10.7 本机管理接口、实现顺序与选择依据（推荐）

继续以**父进程私有stdio**管理，不新增HTTP管理端口、网页设置/启停/重置/关机路由。拟扩展现有有界协议：

| 动作（拟新增或扩展） | 输入/结果与失败含义 |
| --- | --- |
| `status/settings.get` | 管理/核心状态、boot、revision/配置错误、能力/来源、映射数量和全局计数；无可信数据为null，配置快照不返回摘要/秘密 |
| `mappings.list/get` | 有界分页及固定ID详情，返回安全saved/effective/generation/地址/错误/计数，不返回其他映射密钥或任意路径内容 |
| `mappings.prepare` | `{mappingId?,expectedRevision,intent,patch?}`；intent为create、update、enable、disable、retry、delete、rotate-key或apply-saved，分别对应本页操作。校验白名单/内部端口冲突，返回规范草稿、影响快照/短期changeId。无副作用/监听/SSH；新增保留ID，目标变更标明换密钥 |
| `mappings.commit` | `{changeId,expectedRevision,impactVersion}`；仅受信stdio，宿主重验/闸门/持久/应用，返回`operationId,revision,saved,effective,applyState`；有界回执/查询区分已保存和生效。密钥仅新增/目标变更/重置成功的本次回执返回一次展示值 |
| `mappings.operation.get` | 原operationId/运行代号，核对保存/应用/清理状态；回执过期时依据安全快照核对，不能因为IPC超时就重放重置 |
| `mappings.addresses` | 固定mappingId，仅实际监听返回该条真实地址；地址和密钥不拼进同一个URL |
| 核心重试/全局shutdown | 复用唯一资源释放链与Job监管；不接受任意command、路径或HTTP客户端自报已确认，不以单条失败触发全局重启 |

准备新增示意：`{"id":"map_1","action":"mappings.prepare","payload":{"expectedRevision":"<revision>","intent":"create","patch":{"name":"测试目标","target":{"protocol":"ssh","host":"192.168.1.20","port":22},"listen":{"host":"127.0.0.1","port":17865},"browserProtocol":"http-ws","enabled":false}}}`。返回`{changeId,mappingId,normalized,impactVersion,impact,expiresAt}`；提交成功管理帧`ok:true`只证明命令处理，须读`applyState`区分applied/failed/pending，不将监听失败说成成功。非法字段/冲突为`LOCAL_MAPPING_INVALID/LOCAL_SETTINGS_CONFLICT`，替换前失败为`LOCAL_SETTINGS_WRITE_FAILED`，影响变化为`LOCAL_MAPPING_IMPACT_CHANGED`；不带原始文件内容。64KiB帧/16待处理请求上限保持；工程初值为changeId有效120秒/最多32项，终态操作回执10分钟/最多128项，密钥原值最多30秒后从回执移除，在途操作不得因回执淘汰重复执行。commit重复只查询原操作；changeId消费后不可再次执行副作用。

实施先后：①映射配置/密钥/会话及backend来源/CORS/固定目标约束；②共享核心上的逐条listener/资源撤销、配置持久/管理失败态与有界stdio；③Go映射列表/编辑/状态/托盘；④移除本地网页托管及独立网页构建/装配入口，补API-only打包/迁移说明；此后才网站transport/密钥表单/下载。拟新增映射管理模块在`workspace/local-runtime/src/`，原生窗口在`launcher/`；不要为清理旧入口回滚共享主题或其他用户成果。

选择比较：仅托盘无法清楚编辑多条目标/监听及失败草稿；本地管理网页违背用户移除网页托管的要求；原生窗口可离线管理且复用Go启动器，代价是Win32控件/消息泵与Windows专项验证。因此推荐原生窗口，不能未经确认改成完整GUI框架或恢复本地网页。

2026-11-13核对Microsoft原文：[通知区域](https://learn.microsoft.com/en-us/windows/win32/shell/notification-area)说明右键菜单、键盘/通知及用户控制图标的边界；[DialogBoxIndirectParamW](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-dialogboxindirectparamw)提供系统User32原生对话框能力。资料只证明原生方式存在，不证明当前systray与Go线程/无障碍/高DPI整合已经成功；UI线程阻塞或工具链不成立时停止对应实现，不改用未经批准的新框架。

## 11. 待整体确认的关键取舍

已回答的方向、鉴权与后端优先不重问。下表保留原ID供追踪；只需整体确认本次后端依赖的DC-03/DC-05细化，网页下载DC-02不挡无关后端，浏览器可行性仍待LD01：

| 编号 | 推荐取舍 | 用户可观察的影响 |
| --- | --- | --- |
| DC-01（已选方向） | 每条映射独立随机访问密钥，不建设本地账号后台 | 同密钥共享映射准入，网页交换内存页面token、刷新重新填写；本机可重置，SSH密码单独输入。第5节期限/回执等为工程细化 |
| DC-02 | 桌面Chrome为首版验证范围，fetch流式文件保存 | 首次下载弹保存选择器；浏览器不支持时明确不可用，不改走大Blob/插件。精确支持版本由LD01实测，不承诺所有148+及手机浏览器 |
| DC-03（待整体确认） | 每条SSH映射默认回环HTTP＋WS；显式LAN监听须接受明文风险 | 目标固定、无SSH密码落盘；跨设备手动配置监听/防火墙，不自动开放LAN，不把旧07风险接受套过来 |
| DC-04（最新要求已明确） | 移除本地网页托管、独立网页构建/装配及相关菜单，不删除无关网站云能力/扩展源码/旧数据 | 07退出交付而非“并存”；API-only包不因退出产物的许可或扩展ID缺口被机械阻塞，真实入包依赖仍须合法 |
| DC-05（待整体确认） | 第10.3–10.7节原生映射列表/编辑、逐条启停/删除、密钥管理及资源生命周期 | 新建默认停用；保存并应用仅中断受影响映射、先确认，失败可重试不回退；不要求每次重启整个服务，不提供本地管理网页或账号后台 |

实际网站origin、浏览器/Windows验证环境及SSH目标权限是执行输入，不要求用户决定普通变量/函数命名。CSP/Permissions-Policy如发现需要改变现行部署保护，单独提供影响和确认，不预先授权放宽。

## 12. 实施顺序与停止条件

状态与复杂度只在[计划台账](README.md#4-实施台账与依赖)维护；以下为拟定执行路径，不构成当前实施或启动授权。

| 阶段 | 文件/关键符号及具体动作 | 阶段完成条件/最小校验 |
| --- | --- | --- |
| LD00 | 按最新方向/密钥决定及第11节整理终版；已明确的移除边界先同步领域文档，实施前再将整体确认的映射/协议细化迁至`docs/desktop/{architecture,protocol,connection-terminal,files-tasks,development}.md`及根AGENTS配置/验证边界；本计划改引用owner | 确认/授权可定位，无旧网页/账号/整服务重启执行指令；当前仍为设计稿，不以单项鉴权选择冒充整体实施确认 |
| LD01 | 下述真实浏览器关键实验；核网站安全上下文、部署头、允许origin和实际浏览器版本 | HTTP+预检、WS首帧认证、用户权限正常/拒绝、流式落盘均有对应证据；未授权不执行 |
| LD02 | backend `desktop/app.js`及SSH attempt/连接入口注入可信映射上下文/固定目标约束；local-runtime `src/{config,createLocalRuntime,runtimeHostPolicy}.cjs`，拟增映射registry/密钥摘要/页面session、`directHostPolicy.cjs`与`http/directRoutes.cjs` | API-only无静态/扩展输入；同核心多listener，预检无副作用，固定目标在探测及实际连接/异步完成前均重验，跨映射token/ticket拒绝，单条失败不拖垮其他映射 |
| LD02/LD05后端先行切片 | 整体确认后实现第10.6–10.7节映射CAS/影响确认/逐条启停/失败管理态及有界stdio；改`launcher/{main_windows,process_windows,web_windows}.go`、`protocol.go`及拟增原生窗口 | saved/effective及未知可解释，取消不变、只清本条资源、无双代号/双核心；无监听检查与Windows实测分别记录，不提供网页账号或整服务重启替代映射管理 |
| LD03 | `workspace/frontend/src/`下的`api/{desktopBridge,desktop}.ts`、`features/desktop/transport/{types,index,nativeBrowser}.ts`、`features/desktop/entry.ts`、`stores/desktop.ts`及`pages/desktop/connections.vue`；拟新增direct API类型/session协调器/`features/desktop/transport/localDirect.ts` | 勾选/草稿/密钥准入/固定目标核对、完整HTTP/WS路由与迟到回执、网站档案分离有证据；类型检查通过 |
| LD04 | `workspace/frontend/src/features/desktop/runtime/DesktopRuntime.ts:triggerBrowserDownload`、同features/desktop下的FilesApp/ViewerApp点击调用方、任务展示/取消及上传；逐行核对03功能保持表，复用其他APP | 用户激活在首个await前取得，响应/磁盘双结果、流式背压、取消/磁盘失败及原context隔离；不删原功能换“能连终端” |
| LD05 | 根公开配置工具/声明/注入、local-runtime构建/装配/launcher/发布README，frontend旧`desktop-local/`、独立HTML/Vite/构建脚本及根命令/AGENTS引用逐项审计后移除网页专属部分；保留共享主题/APP和用户数据 | 静态托管及web/combined装配不再交付，旧配置明确拒绝/提示迁移；API-only无扩展/静态硬依赖；READY/验包/来源许可及说明一致，不因移除独立网页误删主站或扩展 |
| LC07/LC08 | 按[05 V14](05-verification.md#v14-公网网页直接访问本地服务)及受影响旧用例集中验证、实机和用户验收 | 先逐项完成需求再集中测试；原“不做最终综合测试”限制被明确变更前不执行，wan最终审批，不能以文档/局部通过代替 |

共享文件严格顺序：先映射契约、backend来源/固定目标与本地宿主，先做获整体确认的配置/密钥/逐条资源/托盘；同时撤下冲突网页交付入口，网站type/API/transport、Store/UI及下载后做。一个执行者整合共享文件/锁；没有子Agent、模型切换、安装、提交/部署或服务启动授权。

**LD01最小实验卡（尚未执行）：**

- 假设：目标HTTPS网站能在受支持Chrome中经权限及CORS访问真实loopback/LAN HTTP、建立对应WS，并将响应流直接写文件。失败将影响本方案HTTP和下载主路径，而非靠补UI解决。
- 前提/授权：wan明确允许临时本地测试listener与图形浏览器操作，提供实际HTTPS origin或经授权的等效公网HTTPS测试入口；明确LAN测试是否允许另一设备访问。无需SSH账号或生产部署；不启动常驻开发/后端服务，不更改浏览器安全flags/企业策略。
- 最小对象：受控API/OPTIONS/首帧认证WS及固定字节流；短时测试token，不使用真实SSH密码/业务文件。分别测试127.0.0.1和实际RFC1918 IP、允许/拒绝/撤销权限、Origin不允许、流取消与磁盘写失败。
- 证据/收尾：记网站头、精确OS/浏览器、响应头/错误、真实保存文件大小/hash、内存曲线与取消行为；原始脱敏输出放明确验证目录或`/tmp/opencode/p15-direct/`，执行者停止本任务listener并清理自己的临时文件。临时目录不能成为恢复方案/脚本的唯一位置。

**返回条件：** 需要任意Origin/Host、关闭浏览器安全、无认证LAN、复制核心/APP、放开固定目标/跨映射凭据、为单条错误自动杀共享核心、秘密经云中转、静默云回退/删除无关能力/清库、无限内存下载、跨sid接管事务，或关键浏览器能力不成立时停止受影响阶段并登记O事项。按用户要求移除本地网页不是“禁止删旧能力”的反例；无实际origin/Windows工具只阻塞对应发布/实机，不伪造通过或阻塞无关模块。

## 13. 验证与交接检查

直连新增验收矩阵唯一维护于[05 V14](05-verification.md#v14-公网网页直接访问本地服务)，覆盖本页操作到结果；原业务保持表和既有协议用例继续引用，不复制维护。拟新增正式测试位于前端`tests/desktop/`、local-runtime `tests/`和backend `tests/desktop/`，具体测试文件/脚本实施时登记模块导航；按真实模块调用/fixture验证，不只搜索字符串。

实施获准后最小校验复用根`test:frontend/test:backend/test:local-runtime/type-check:frontend`的必要定向子集；配置/装配再用`build:desktop-core/build:frontend/build:local-runtime`的适用模式。没有准备真实输入的build应明确失败而非跳过检查；Windows装配只在获准平台执行。所有Node测试固定`--max-old-space-size=1024 --test-concurrency=2`，自定义Vue渲染器不可枚举parent或用WeakMap，断言只传原始值/布尔值。测试/构建不构成服务启动授权。

本方案编写阶段仅做文档自查、`npm run plan:lint`、受影响链接/锚点/路径与空白检查；没有产品测试/构建、独立评审、浏览器实验或真实SSH证据。下一位执行者应只凭本页与入口能够说明四项：用户确认了什么、direct令牌/数据去哪里、全文件链路如何保持、哪些条件必须停止并返回；缺口补回原章节，不让实现者猜业务决定。
