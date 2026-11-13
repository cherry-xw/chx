# 02 扩展与本地桥接协议

> P-15开发中的桥接契约。范围、实现及验证状态见[入口](README.md)。核心业务字段仍由[桌面协议](../../../desktop/protocol.md)维护；本文定义包装、路由准入及本地控制接口，不另造SSH/SFTP业务协议。所有实例ID、时间和示例值仅演示，不是可发布配置或秘密。

本文只约束保留的原网站↔扩展↔回环通道；新网页SSH接口映射采用[08](08-direct-connection.md)的密钥/页面凭据，不依赖插件。07随包网页已退出，不能把旧网页token或新映射token送入扩展协议，也不能向LAN网页开放扩展配对接口。

## 1. 三条链路和版本

1. HTTPS网页→扩展：`chrome.runtime.connect(extensionId,{name:'chery.desktop.v1'})`，`externally_connectable`允许精确网站；只处理顶层网页，不注入内容脚本，不改写全局fetch/WebSocket。
2. 扩展→本地：固定loopback HTTP与业务WS。HTTP基址从扩展设置的port计算，网页不能传完整URL/端口。
3. 扩展→浏览器下载引擎：`chrome.downloads`直接向本地固定内容URL POST；正文不回到网页Port。

三方版本分开：`bridgeVersion:1`（本协议）、`desktopProtocolVersion:1`（已有业务）、`coreRevision`（backend源码）、`runtimeVersion/extensionVersion`（发布包）、`instanceId/bootId`（运行实例）。本地info及扩展hello回执都提供版本；major不兼容拒绝连接并提示更新，不能试探旧格式或自动改走云。optional新字段只能在协商能力后使用，校验器应明确哪些envelope字段可选。

### 1.1 文件与唯一schema

- browser-extension `src/protocol.ts`：网页↔扩展envelope与验证器；`src/routes.ts`：允许的方法/路径/体类型矩阵；`src/background.ts`注册监听；`src/ports.ts`页面隔离；`src/localClient.ts`本地HTTP；`src/sockets.ts`WS；`src/downloads.ts`原生下载；`src/options.ts`配置/配对。
- frontend `src/features/desktop/transport/`实现适配；必要的桥接声明放`src/api/desktopBridge.ts`，不把Chrome内部对象暴露给APP。
- 本地控制API由local-runtime拥有；跨项目fixture由根`tests/desktop-bridge/fixtures/`手工维护协议样例，四项目测试从根/子目录均能确定定位。它们是验证输入，不是另一个业务实现或动态生成源码。
- 先写一次正常/失败fixture并由双方消费；若以后生成类型，先按项目规则声明生成归属，不手工维护两份可独立演进的schema。

## 2. 扩展manifest与调用者核验

首版MV3，`minimum_chrome_version:"148"`，`message_serialization:"structured_clone"`，后台service worker以module形式构建；只打包本地脚本，无远程代码/eval。`key`使用固定公开SPKI确保解压目录变化不改变ID。

权限：`storage`、`downloads`，`host_permissions:["http://127.0.0.1/*"]`。不申请`<all_urls>`、webRequest、debugger、nativeMessaging、tabs或剪贴板读取。host match不能精确限制端口，所以localClient必须再次只接受已配置port。WS权限/CSP按LC01验证，不能假定HTTP权限自动豁免所有浏览器限制；如声明connect-src，应只开放固定loopback连接。

`externally_connectable.matches`由构建允许origin展开为具体pattern，不配置其他扩展`ids:["*"]`。在`onConnectExternal`仍检查：

- sender存在tab.id、documentId、frameId===0，sender.url可解析为允许HTTPS origin；opaque/null origin拒绝。
- 外部port name精确匹配；同一document最多一个活跃业务Port；新Port替换前清理旧上下文而非共享session。
- sender origin来源于Chrome，网页hello中的声明仅用于一致性检查，不提供授权。
- 设置页→后台使用单独`onMessage`内部动作，核对sender.id===runtime.id以及预期扩展页面路径，外部消息不能调用pair/revoke设置动作。
- 浏览器隐身模式首版不支持：manifest声明`incognito:"not_allowed"`，不共享隐身与普通凭据。

## 3. 网页↔插件envelope

### 3.1 公共字段

| 字段 | 类型/生成方 | 规则 |
| --- | --- | --- |
| `bridgeVersion` | 整数，固定1 | 缺失或其他值拒绝 |
| `type` | 下表枚举 | 未知类型返回BRIDGE_PROTOCOL_ERROR；不执行未知操作 |
| `requestId` | 网页随机UUID或不透明1–128字符ID | 请求/回应必需；同Port未完成ID唯一；事件无业务请求可不带 |
| `pageContextId` | 扩展hello成功后签发 | 后续每条消息必需且与Port绑定，不能跨标签复用 |
| `generation` | 非负安全整数，网页运行上下文代号 | hello后固定；切账号/transport重建Port与代号；迟到回应丢弃并清理资源 |
| `payload` | 对应type结构 | 对象而非任意JS实例；未知字段拒绝；字符串按文本处理 |

所有公开错误`{code,message,retryable,details?}`。传输错误不要伪造成核心HTTP401以触发网站刷新；保留真实HTTP状态。错误details只带脱敏版本、限额或对象ID，不带密码/票据/headers原文。

### 3.2 消息目录

| 方向/type | payload | 含义及成功条件 |
| --- | --- | --- |
| W→E `hello` | `{clientInstanceId,origin,desktopProtocolVersion:1}` | 尚无contextId；generation必需；仅探测/协商，不创建SSH |
| E→W `hello.result` | `{pageContextId,extensionVersion,runtime:{state,version,instanceId,bootId,coreRevision},capabilities,limits}` | `state=ready/not-running/not-paired/incompatible`；未配对也可返回安装提示状态，无秘密 |
| W→E `session.open` | `{}` | 已ready/配对才创建本地session；插件内部保存token，不返回token |
| E→W `session.open.result` | `{expiresAt,ownerScope}` | session可用，不等于desktop/SSH已存在 |
| W→E `http.request` | 见3.3 | 只允许业务矩阵；需session；禁止profiles/guest/local控制API |
| E→W `http.response` | `{status,headers,bodyKind,body}` | 每请求恰好一次终态；bodyKind=json/binary/empty |
| W→E `http.response.ack` | `{targetRequestId}` | 网页验证并交付响应后归还HTTP队列/字节额度；与WS事件ACK、terminal.ack分别计数 |
| W→E `request.cancel` | `{targetRequestId}` | 仅abort对应fetch/待排队项；不能等同核心operation取消 |
| E→W `request.cancel.result` | `{accepted:boolean}` | 接受取消不证明副作用未发生；原请求仍需终态错误/响应收敛 |
| W→E `ws.open` | `{desktopId,ticket}` | 只连接配置的固定wsPath；不接用户URL |
| E→W `ws.opened` | `{socketId}` | 物理WS打开；业务ready另由ws.event提供 |
| W→E `ws.send` | `{socketId,frame}` | 允许原协议ping/terminal.input/resize/ack；认证首帧由ws.open中的ticket发送 |
| E→W `ws.event` | `{socketId,bridgeSeq,frame}` | frame保持核心seq/字节内容；不得丢弃或改写业务事件 |
| W→E `event.ack` | `{socketId,throughBridgeSeq}` | 连续消费包装事件的传输ACK，不能替代terminal.ack |
| W→E `ws.close` | `{socketId}` | 仅当前Port持有socket，正常关闭 |
| E→W `ws.closed` | `{socketId,code,reason}` | 接入runtime的transport.closed，提示旧SSH已结束 |
| E→W `page.challenge` | `{nonce}` | 30秒一次页面租约询问；不包含秘密 |
| W→E `page.alive` | `{nonce}` | 对当前挑战回应；网页不创建额外保活计时器 |
| W→E `download.start` | `{operationId,ticket,expiresAt}` | 见第7节，一次性；插件内部核当前desktop上下文 |
| E→W `download.started` | `{operationId,downloadId}` | 浏览器已受理，不是下载成功 |
| E→W `download.changed` | `{operationId,downloadId,state,error?,bytesReceived?,totalBytes?}` | 浏览器观测状态，与核心operation并列 |
| W→E `download.cancel` | `{operationId}` | 取消本Port关联下载；不是任意downloadId操作 |
| W→E `session.close` | `{}` | 撤销当前sid/desktop，取消所属在途请求/WS/下载；回应后关闭Port |
| E→W `bridge.error` | `{requestId?,code,message,retryable,details?}` | 传输层故障；无requestId为上下文故障 |

每条带requestId的命令都须有对应终态：表中未另列result的`ws.send/event.ack/page.alive/http.response.ack/ws.close`是无需回应的通知，不带requestId；`session.close`回复`session.close.result:{closed:true}`，`download.cancel`回复`download.cancel.result:{accepted:boolean}`，其accepted不表示核心任务已取消。`ws.open`失败返回bridge.error并清半开socket；之后的故障由ws.closed通知。

重复请求规则：同Port活动requestId不得再次执行；只发一次原终态，重复发送方应等待原请求。副作用HTTP的跨请求重试必须带原Idempotency-Key；沿核心409 IDEMPOTENCY_PENDING查询/读回，不自动生成新键重做。`session.open`并发合并到一个promise，已打开时返回当前非秘密信息。`download.start`另外按pageContextId+operationId保存启动中/已受理/结果未知状态及ticket摘要，同一操作至多调用一次downloads.download；不同票据摘要冲突拒绝。响应丢失或浏览器是否受理不明时查映射/浏览器记录，不再次消费ticket。该映射随会话清理，终态摘要沿01上限清理；已清理operation的再次start拒绝，重新下载必须新建operation。

### 3.3 HTTP包装

`http.request.payload={method,path,query?,headers?,bodyKind,body?,responseKind}`。

- method限定GET/POST/PUT/DELETE；当前业务不需要PATCH，未来新增先扩契约。
- path必须是矩阵中的`/api/desktop/...`相对路径；拒绝协议、`//`、反斜杠、路径穿越、双重编码路径分隔符、fragment及内嵌query；query单独键值构造，拒绝重复和未知键。
- 允许请求headers仅`X-Desktop-ID`、`Idempotency-Key`及明确需转发的业务头；Authorization、Cookie、Origin、Host、X-Forwarded-*由插件禁止，不能接受网页覆盖。
- 插件注入`Authorization: Local <sessionToken>`和`X-Chery-Local-Client:<extensionId>`；本地gate核token/session，额外核此client标识但不把它当秘密。
- `bodyKind=none/json/upload-chunk`。GET无body；JSON保持字段类型；upload body为`{offset:string,sha256:string,bytes:ArrayBuffer}`，插件重建FormData，不自行写multipart boundary。
- `responseKind=json/binary`。普通响应只按实际Content-Type/状态解析；二进制预览失败的JSON需还原DesktopClientError，不能当图片。
- 响应头只返回业务需要的`content-type/content-disposition/content-length/retry-after/x-request-id`及当前消费者实际使用的头；统一小写。不要返回Set-Cookie/凭据。
- `fetch`设置`cache:'no-store'`、`credentials:'omit'`、`redirect:'error'`及timeout/AbortSignal；所有状态包括4xx/5xx都传真实status与可解析body。未知内容类型、正文超限或协议不符返回INVALID_LOCAL_RESPONSE。

正常例：

```json
{"bridgeVersion":1,"type":"http.request","requestId":"r-list","pageContextId":"pc-1","generation":2,"payload":{"method":"GET","path":"/api/desktop/host-trust","headers":{},"bodyKind":"none","responseKind":"json"}}
```

```json
{"bridgeVersion":1,"type":"http.response","requestId":"r-list","pageContextId":"pc-1","generation":2,"payload":{"status":200,"headers":{"content-type":"application/json"},"bodyKind":"json","body":{"status":true,"msg":"ok","data":{"items":[]}}}}
```

错误例：

```json
{"bridgeVersion":1,"type":"bridge.error","requestId":"r-save","pageContextId":"pc-1","generation":2,"payload":{"code":"LOCAL_UNAVAILABLE","message":"本地程序未运行或连接已中断","retryable":true}}
```

写入超时必须标记结果未知、保留operation/幂等键供查询，不能因为error.retryable=true就自动重放保存/密码。

## 4. 业务HTTP允许矩阵

请求/DTO字段精确定义仍引用[业务协议第3–5节](../../../desktop/protocol.md)。下面逐类列出本地必须支持的路由，不能只实现Terminal接口；id均按现有opaqueId校验，不是自由路径。

| 方法 | 相对`/api/desktop`路径 | 体/响应 | 约束 |
| --- | --- | --- | --- |
| POST | `/desktops` | JSON/JSON | 当前sid最多1个；创建幂等，自动记录desktop归Port |
| DELETE | `/desktops/:id` | 无/JSON | 路径id须当前desktop；完成后清映射 |
| POST | `/desktops/:id/reauthorize` | JSON/JSON | 仅插件内部续期client方法使用，网页http.request拒绝此项；不得替换token/sid |
| POST | `/desktops/:id/ws-tickets` | JSON/JSON | 当前desktop；票据不持久化 |
| GET | `/host-trust` | 无/JSON | query仅host/port；owner由本地身份确定 |
| DELETE | `/host-trust/:id` | JSON/JSON | expectedFingerprint，保持共享影响确认 |
| POST/GET/DELETE | `/connection-attempts`（仅POST）、`/connection-attempts/:id`（GET/DELETE） | JSON或无/JSON | 本地POST不允许profileId，前端须先展开参数 |
| POST | `/connection-attempts/:id/confirm-host`、`/authenticate` | JSON/JSON | 指纹与密码阶段不合并，不重放密码 |
| GET/DELETE | `/connections/:id` | 无/JSON | 连接归属/状态交核心再核 |
| GET/POST | `/connections/:id/capabilities`（GET）、`/probe`（POST） | 无或JSON/JSON | 只读能力检测不自动安装helper |
| GET/POST/DELETE | `/connections/:id/terminals`（GET/POST）、`/terminals/:terminalId`（DELETE） | 无或JSON/JSON | PTY输出仍走WS |
| GET | `/connections/:id/files/shortcuts`、`/files` | 无/JSON | files query按业务协议，不拼本机Windows路径 |
| POST | `/connections/:id/files/entries`、`/stat`、`/text`、`/delete`、`/transfer` | JSON/JSON | 均为files下完整路径；保持新建/读回、删除及复制/移动原任务与版本语义 |
| PUT | `/connections/:id/files/text` | JSON/JSON | 编辑16MiB JSON包络上限，实际文本沿核心2MiB |
| POST | `/connections/:id/files/preview` | JSON/binary或JSON错误 | 预览上限沿核心；不可用作整文件下载 |
| POST | `/connections/:id/uploads`、`/connections/:id/downloads` | JSON/JSON | 创建任务，后者返回一次性ticket |
| PUT | `/uploads/:operationId/chunks` | upload-chunk/JSON | 顺序块、hash/offset，单文件part |
| POST | `/uploads/:operationId/complete` | JSON/JSON | complete前全文件增量hash，100%不等于提交 |
| GET | `/operations`、`/operations/:id` | 无/JSON | query仅connectionId/cursor/limit，归当前desktop |
| POST | `/operations/:id/cancel` | JSON/JSON | committing拒绝取消；下载另联动浏览器 |
| GET/POST | `/connections/:id/system/state`（GET）、`/system/actions`（POST） | 无或JSON/JSON | section/action严格原枚举；不可传自由命令 |
| POST | `/operations/:id/challenges/:challengeId/respond` | JSON/JSON | 单次、期限、原owner/sid |
| POST | `/operations/:id/reconcile`、`/confirm`、`/rollback`、`/resolve-network` | JSON/JSON | 原sid+同目标恢复，不把pairingId当任意跨sid授权 |

**明确排除：** `/profiles`及其子路由继续由网页网站`tServe`直达云；`/guest-session`本地禁用；`/downloads/:id/content`只能通过download.start内部发起，禁止通用http.request将正文带回Port；`/api/local/v1/*`不开放网页通用代理。未知新增路由默认拒绝，增功能时同步矩阵、validator、fixture及双方测试。

## 5. 插件↔本地控制API

统一前缀`/api/local/v1`，响应沿`{status,msg,data}`；Content-Type application/json、no-store。除info外拒绝未知字段；信息端点仅返回公开版本/状态，不含路径、账号、paired数量或秘密。配对字段生命周期见[01第4节](01-core-host.md#4-身份配对与持久化)。

| 方法/路径 | 认证与body | 成功data | 关键错误 |
| --- | --- | --- | --- |
| GET `/info` | 无凭据，但Host/client/source限制 | `{product:'chery-local-runtime',bridgeVersion:1,desktopProtocolVersion:1,runtimeVersion,coreRevision,instanceId,bootId,state,limits}` | 503 LOCAL_STARTING/STOPPING；版本不兼容由插件拒绝 |
| POST `/pairings` | 有效一次性code；`{code,clientNonce,label}` | 201 `{pairingId,pairToken,instanceId}` | 401 PAIR_CODE_INVALID、429 PAIR_RATE_LIMITED、503 STORAGE_UNAVAILABLE |
| DELETE `/pairings/current` | `Authorization: Pair <pairToken>`，无body | `{revoked:true}` | 401 LOCAL_PAIRING_REVOKED；重复撤销可在原已撤销摘要匹配时返回true，不重新激活 |
| POST `/sessions` | Pair；`{requestId,instanceId,webOrigin,clientInstanceId}` | 201 `{sessionId,token,expiresAt,ownerScope}` | 403 WEB_ORIGIN_NOT_ALLOWED、409 INSTANCE_CHANGED、429 LOCAL_SESSION_LIMIT |
| GET `/sessions/:id` | Pair且同pair | `{sessionId,expiresAt,state}` | 404或410 SESSION_GONE，不返回token |
| POST `/sessions/:id/renew` | Pair且同pair；空JSON | `{sessionId,expiresAt}` | 到期410、撤销401；保持sid/token |
| DELETE `/sessions/:id` | Pair且同pair | `{closed:true}` | 已不存在幂等true；不允许通过任意id关闭其他pair |

业务路径使用`Authorization: Local <token>`，Pair token不得访问；Local token不得pair/create session。HTTP源码仍可使用原introspect返回数据结构，但新增错误不得进入网站刷新中间件。

### 5.1 来源门禁精确例外

- 扩展HTTP必须有`X-Chery-Local-Client:<固定extensionId>`；若Origin存在须精确为该扩展，若浏览器未发Origin，仍依client标识＋对应code/Pair/Local凭据校验。client字符串可伪造，不单独构成授权；本机恶意进程不在此措施可隔离的边界内。
- 网页origin通过扩展sender验证后由session API核allowlist。允许网页不能直接用CORS绕过扩展，因为它无本地长期/短期凭据；自报extension client不授予身份。
- WS升级要求准确Host、loopback连接及精确扩展Origin；浏览器WebSocket不能自定义Authorization头，所以首次票据认证仍必要。URL不接token/query认证。
- downloads POST由扩展内部加固定client头；允许Origin为扩展或浏览器确实省略的情形，必须有效一次性票据且匹配原operation/session。其他Origin即使ticket看似合法也拒绝。LC01若浏览器不能设置该头或请求行为不同，返回本节修订，不能直接删检查或允许任意Origin。
- OPTIONS只响应允许扩展origin与允许header/method；无凭据预检不创建资源，不修改secret。云宿主无上述本地例外。

## 6. 队列、背压、超时与MV3

### 6.1 工程资源上限

这些是新增桥接工程初值，不是吞吐实测；业务大小上限仍读取核心limits。字节统计按UTF-8 JSON大小与二进制byteLength，而非JS字符个数。

| 项目 | 初值 | 超限行为 |
| --- | --- | --- |
| 同Port HTTP活动请求 | 8（其中保留2个供取消/续期/关闭） | 普通请求排队至最多16项；再多BRIDGE_BUSY，不丢弃旧请求 |
| 大响应请求 | 同Port最多1个，预留32MiB预算 | 图片预览/文本大响应串行；其他Port总预留64MiB满时拒绝或等待，不能无限开读 |
| 普通JSON响应 | 单响应4MiB；文本读取响应16MiB | 普通请求预留4MiB；文本/预览按大响应预留；边读超限abort，不能无限response.json |
| HTTP发送/响应总载荷额度 | 每Port32MiB、插件全部Port合计64MiB；包括待发请求正文、活动响应预留及已post但未ACK响应 | 先取得字节额度再启动读取/发送，大响应32MiB预留已计入此额度，不另外重复加；排队最多16项仍受字节限制 |
| 上传二进制 | 单块按核心chunkBytes且不超1MiB，单operation仅1块在途 | 不将多块聚成整文件；额外副本及时释放 |
| JSON请求正文 | 普通64KiB，编辑路由16MiB，仍由核心实际文本大小再次校验 | 发送前拒绝413/本地限额；不可UTF-16截断后发送 |
| 预览响应 | 核心maxImageBytes，当前20MiB；元数据包络≤64KiB | 边读累计，Content-Length不可信；超限abort，不继续buffer |
| WS帧 | 核心maxWsMessageBytes，当前256KiB | 超限关闭4008，不能分割业务帧后假称原协议 |
| 扩展→网页WS事件credit | 最大32帧且总未确认1MiB | 达限停止postMessage排放，后续入有界队列 |
| 每Port待转发WS队列 | 4MiB硬上限，拥塞超过30秒 | 报BRIDGE_BACKPRESSURE并关闭该WS/清理，不静默丢终端字节 |
| 插件→本地WS发送积压 | bufferedAmount加本地待发≤1MiB | 输入拒绝并说明未发送；resize可保留最新值，ACK/关闭优先，不重放输入 |
| 普通HTTP总超时 | 90秒（沿现有入口），排队最长10秒 | 释放队列/abort；副作用仍须查operation，禁止默认失败未执行 |
| hello / WS连接准备 | 5秒 / 10秒；核心认证仍5秒 | 失败清理半开Port/socket，不无休止尝试 |

预算是逻辑载荷上限，Chrome structured clone和底层缓冲仍有额外副本；必须实测内存，不能声称进程RSS等于上表。共享最多4个页面session（01定义）限制总量。大预览可以完整有界Blob，1GiB下载绝不能走该通道。

网页transport在postMessage之前实施相同的并发/正文预算，未获额度的上传保留File/offset描述而非提前切出多个ArrayBuffer；编辑正文同Port仅一份在途，重复点击合并或拒绝，不预先序列化16份大正文。插件独立复核长度和预算，不能信网页自报长度；超过上限立即拒绝且不入队。成功postMessage不算网页已消费：插件在http.response.ack前继续占用请求槽及响应预算；网页将响应交给原调用方后发送ACK，取消后迟到响应也只释放旧上下文额度。重复旧ACK忽略，未发送ID的ACK协议错误；30秒未确认则中止该Port并清理。为避免同Port大编辑请求占满导致响应预留死锁，请求正文已交付fetch后释放其逻辑载荷额度，再预留响应预算；页面相应待发额度在收到请求终态前不追加第二个大请求。原始副本由实现及时清引用，实际RSS用V04采证。

### 6.2 两种ACK不能混用

`bridgeSeq`从每socket的1开始，仅本地事件包装递增。网页验证顺序并交给runtime后回复连续`event.ack`；扩展根据自己保存的帧大小回收credit，不能信网页自报字节。重复旧ACK忽略，超出已发送ACK协议错误；缺号停止该通道并提示，不伪造缺帧。

`terminal.ack`是原业务累计processedBytes，只能在xterm.write回调后产生。扩展只能原样转发，不能因Port postMessage成功就给Node发terminal.ack。原后端未ACK输出上限仍能暂停PTY；额外credit控制浏览器扩展消息队列。非terminal状态事件也经过有界桥接，不能创建无限promise队列。

### 6.3 保活与页面租约

- 扩展持有WS后每15秒发送原协议ping，保证活跃应用消息；网页local transport不再另设重复业务ping，cloud transport仍用原实现。
- 每30秒扩展发page.challenge；网页收到消息立即回page.alive，nonce只允许当前未过期挑战；最后有效回应180秒内视为页面存活。此期限处理冻结/休眠，不是无输入杀会话。
- 页面Port断开立即清理；Port看似存在但页面180秒未回应，关闭该sid/WS/HTTP，用户恢复后重新SSH登录。Chrome后台策略可能导致冻结，因此文案不能承诺永久后台会话。
- 本地核心WS心跳仍15/45秒检查，身份10分钟到期独立；插件不应在页面租约失效时继续续期。进程重启bootId变化全部旧连接作废。
- service worker重启后不在storage恢复WS/token/Port：旧Port收到断开，页面保留草稿并重新建立本地上下文。只允许恢复非秘密downloadId状态索引；不把存储中的desktopId当授权。

## 7. 上传、预览与下载完整顺序

### 7.1 上传

页面显式开始→创建原upload任务→按返回chunkBytes切File→增量整体hash、当前块hash→http.request upload-chunk→插件new FormData(offset/sha256/Blob)→本地原busboy/SFTP→ACK→下一块→complete→等待operation事件/查询。零字节文件也必须create+complete，不能在客户端假成功。取消同时abort当前桥接请求、调用核心cancel并清File引用；commit期间拒绝取消要查询最终状态。

同块重试必须相同offset/hash/Idempotency-Key，不增加offset直到确认；完整文件hash不能通过`file.arrayBuffer()`对整文件计算。当前Runtime每次API自动生成幂等键的切口需显式支持同用户意图重用；这不是重写上传器，只补接入所需参数。

### 7.2 预览

使用原POST preview和Content-Type；插件只在状态成功且类型合法时有界读取ArrayBuffer，网页还原Blob/ObjectURL，窗口销毁释放。服务器JSON错误、空损坏图片、字节或像素超限均沿原APP错误状态，不新增“失败则整文件下载”自动回退。

### 7.3 下载与完成判定

1. 页面原createDownloadTicket通过本地transport获得operation/ticket/expiry；同页面记录本次用户意图。
2. `download.start`在票据有效期内送扩展；扩展校验operation属于本Port已创建的下载响应，绝不接受任意operationId或URL；ticket仅短时内存。
3. 调用downloads.download，固定URL `/api/desktop/downloads/<encodeURIComponent(id)>/content`，`method:'POST'`、`body:URLSearchParams({ticket}).toString()`，允许headers为form内容类型与X-Chery-Local-Client；`saveAs:false`尊重浏览器默认下载设置，不传远端完整路径作本地filename。
4. 保存downloadId映射后清ticket引用，发送started。`onChanged`可能早于promise结果：先注册全局监听并用受限暂存/一次search补状态，不能因事件竞争漏掉立即失败。
5. 下载流由现有核心执行。Chrome完成状态仅表示浏览器报告完成；页面显示“浏览器报告已完成”，不写“哈希已校验”。核心仍可报告sourceChanged/失败，所以最终展示必须综合两侧状态。
6. 核心`sent-to-browser`且Chromecomplete，且无sourceChanged/核心错误才展示正常完成摘要；任一失败优先展示失败/需核对。Chromecomplete但核心410/401或票据拒绝时可能是错误正文文件，不能标成功。提示用户核对/删除错误文件，程序不自动删除用户下载文件。
7. 无Chrome终态（扩展重启、map丢失）显示“结果待在浏览器下载中核对”，不猜成功。不能把service worker未收到事件当文件没保存。
8. 网页取消：通过映射调用downloads.cancel并请求核心operation cancel；核心已终态返回409时保留真实阶段，只显示浏览器取消结果。浏览器原生取消：onChanged interrupted通知页面并尽力核心cancel/查询，避免两边循环发送取消。
9. 页面/会话关闭按现有桌面资源释放，停止其正在进行的下载；已完成文件保留。`saveAs`用户取消、磁盘满、浏览器拦截、源文件变化都要独立错误反馈。
10. 不提供Range/断点续传/自动resume。重新下载是新的明确用户意图，先核旧任务再申请新票据。不可对一次性ticket无限重试或把ticket放URL方便浏览器重试。

## 8. 桥接错误目录与调用方动作

| code | UI动作 | 自动重试边界 |
| --- | --- | --- |
| EXTENSION_MISSING / EXTENSION_UNSUPPORTED | 安装/升级扩展说明，保留配置 | 用户点击重新检测 |
| LOCAL_UNAVAILABLE / LOCAL_STARTING | 提示启动/等待本地程序，展示当前端口 | 只探测info，不自动发SSH |
| LOCAL_NOT_PAIRED / LOCAL_PAIRING_REVOKED | 打开扩展设置/重新配对 | 不降级guest/云 |
| INSTANCE_CHANGED / BRIDGE_VERSION_MISMATCH | 明确实例/版本不一致，需要重新配对或更新 | 不跨实例复用信任/token |
| LOCAL_SESSION_EXPIRED | 清运行上下文、草稿保留，允许重新连接 | 不重放密码或旧写操作 |
| BRIDGE_BUSY / BRIDGE_BACKPRESSURE | 队列满/消费停滞说明，停止本次输入或断通道 | 写动作由用户核对；不静默丢数据 |
| REQUEST_ABORTED / REQUEST_TIMEOUT | 展示取消/超时与可能的结果未知 | 只读可重新点击；写入查原operation |
| ORIGIN_NOT_ALLOWED / ROUTE_NOT_ALLOWED / BRIDGE_PROTOCOL_ERROR | 展示接入配置错误、停止该通道 | 不改权限通配以自动恢复 |
| INVALID_LOCAL_RESPONSE / DOWNLOAD_FAILED | 保留原错误及requestId，提示核对版本/浏览器下载 | 禁止把错误body当成功资源 |

核心HTTP业务code原样保留，不重新映射HOST_KEY_CHANGED为网络失败，不将SSH_AUTH_FAILED的422改成网站401。日志只记code/requestId/阶段，敏感payload永不输出。
