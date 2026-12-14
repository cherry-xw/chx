# 桌面 HTTP、WebSocket 与 helper 契约

> 协议版本1。本文件唯一维护接口字段与消息顺序，业务完成含义由各模块规格定义；实现、发布和真实验收结果见[实施计划](../plan/system-desktop-terminal/README.md)。

## 1. 公共约定

网络未知任务的人工收口入口：`POST /operations/:id/resolve-network`，body `{connectionId, acknowledgeUnknown:true}`。按原 siteSessionId 和目标身份鉴权，helper 必须证明原 checkpoint 身份已不存在；记录 `result.manuallyResolved:true` 并解除该任务互斥，但 state 保留 unknown。该入口不是网络写入、回滚或保留确认。

- 浏览器控制API前缀`/api/desktop`，账号模式通过`tServe`、访客模式通过`serve`加显式Guest认证头调用；关闭`useLocalCache`和`useMergeIdenticalRequest`。身份契约唯一见[公网访客身份](../auth/desktop-sessions.md#公网访客身份)，不接受前端声明的userId作为owner；所有响应no-store。
- 有桌面上下文的HTTP携带`X-Desktop-ID`，服务端校验其userId/siteSessionId；创建desktop、档案CRUD不要求已有desktopId。
- 非GET副作用请求带`Idempotency-Key`，客户端为一次用户意图产生UUID，刷新Token后的同次重试保持该键。唯一域为owner sid+desktop（如有）+method+route+key；同键不同规范载荷409。幂等记录有效期至少覆盖任务保留期，不保存秘密原文。
- ID为服务端生成的不透明字符串，输入长度1–128；不得仅靠不可猜性免鉴权。未知或非owner资源统一404；已拥有但状态不允许409。
- 时间为UTC Unix毫秒；字节数/offset为非负十进制字符串；分页数量、端口、百分比等有界整数仍用number；不存在值用null，不用0冒充未知。
- 枚举未知值拒绝；请求拒绝未知字段。所有名称按文本渲染。服务端限制JSON/帧/块大小并在读取超限时停止，不只信Content-Length。
- `status`为boolean，不能替代HTTP状态码。错误`data={code,requestId,retryable,details?}`；details只含该owner可见且脱敏的信息。

成功示例：
```json
{"status":true,"msg":"连接已建立","data":{"connectionId":"c1","state":"connected"}}
```
冲突示例（HTTP409）：
```json
{"status":false,"msg":"文件已被修改，草稿已保留","data":{"code":"FILE_CONFLICT","requestId":"r1","retryable":false,"details":{"currentVersion":"v2"}}}
```

| HTTP | 语义/典型code | 调用方处理 |
| --- | --- | --- |
| 200/201 | 完成读取或同步创建 | 按data，不根据msg判断业务 |
| 202 | 异步受理，返回operation/attempt | 展示处理中，等待事件或查询 |
| 400/422 | INVALID_INPUT、UNSUPPORTED_ENCODING | 定位字段，不重试相同载荷 |
| 401 | AUTH_EXPIRED、SESSION_REVOKED | 只在副作用执行前返回；允许已有中间件一次刷新，失败回登录 |
| 403 | TARGET_NOT_ALLOWED、PERMISSION_DENIED | 明确权限，不通过刷新Token无限重试 |
| 404 | RESOURCE_NOT_FOUND | 关闭无效引用，保留草稿 |
| 409 | RESOURCE_BUSY、FILE_CONFLICT、INVALID_STATE、IDEMPOTENCY_CONFLICT | 查询最新状态/用户决策 |
| 410 | SNAPSHOT_EXPIRED、TICKET_EXPIRED | 重新获取快照/票据 |
| 413/429 | LIMIT_EXCEEDED、RATE_LIMITED | 展示实际限制及可用重试时间 |
| 502/503/504 | TARGET_IO_ERROR、AUTH_SERVICE_UNAVAILABLE、TIMEOUT | 只读可手动重试；写入查询operation，不能默认未执行 |

远端SSH认证失败用业务错误`SSH_AUTH_FAILED`（HTTP422），不能返回站点401导致错误刷新网站Token。已执行写操作即使期间Access Token过期，也不能以401替代其未知/完成结果；通过operation查询收敛。

## 2. DTO与状态

| DTO | 必需字段 | 可空/可选字段及约束 |
| --- | --- | --- |
| Profile | id、label、host、port、username、rememberHostKey、createdAt、updatedAt | rememberHostKey为布尔；无任何秘密字段 |
| Desktop | desktopId、ownerUserId、siteSessionId、accessExpiresAt、state、createdAt | activeConnectionId/activeAttemptId可空；ownerUserId仅返回已鉴权的当前owner；state=open/closing/closed |
| Attempt | attemptId、desktopId、state、target、rememberHostKey、expiresAt | rememberHostKey为创建时策略快照；hostKey={algorithm,fingerprint,knownFingerprint?}、error可空；状态见连接专题 |
| Connection | connectionId、desktopId、target、state、generation、createdAt | homePath可空；capabilities独立获取 |
| Capability | id、provider、state、readable、writable、observedAt | reasonCode、providerVersion、details可空；limits按架构配置 |
| Terminal | terminalId、connectionId、ordinal、state、cols、rows | exitCode、signal可空；state=creating/ready/exited/closed/error |
| FileEntry | name、path、kind、readable、writable | kind=file/directory/symlink/other；size/mtime/mode/uid/gid/linkTarget/version可空；versionStrength=stat/content-hash或null；权限未知用null |
| DirectoryPage | snapshotId、path、entries、totalCount、nextCursor、expiresAt | nextCursor末页null；totalCount仅枚举完成后给出 |
| ShortcutDirectory | id、label、path、kind | kind=home/standard/custom/root；仅返回目标实际存在的目录及根目录`/` |
| FileShortcuts | homePath、homeSource、desktopPath、directories、observedAt | homeSource=sftp-realpath/passwd/fallback；desktopPath可空 |
| TextDocument | path、text、version、versionStrength、encoding、bom、newline、size | versionStrength=content-hash；encoding=utf-8；newline=lf/crlf/mixed；contentType仅提示 |
| Operation | operationId、kind、connectionId、state、seq、createdAt、updatedAt、cancellable | progress={completedBytes,totalBytes}、result、error、cleanupPending可空；状态见文件专题 |
| Challenge | challengeId、operationId、kind、deviceId、expiresAt | displayValue、serviceUuid可空；敏感回答不进入快照/日志 |

## 3. 身份、档案与连接API

以下路径省略`/api/desktop`，桌面资源允许账号或访客身份；`/profiles`云端档案CRUD仅账号身份，使用网站认证且不附带X-Desktop-ID，不依赖桌面或WS，访客本机档案不调用该接口。内容票据与WS认证的例外另述。

| 方法与路径 | 请求 | 成功data/关键结果 |
| --- | --- | --- |
| POST `/guest-session` | 空JSON，精确允许Origin | `{token,expiresAt}`；无站点登录前提，8小时内存凭证，不自动续期 |
| DELETE `/guest-session` | Guest凭证 | `{revoked:true}`；关闭所属桌面 |
| POST `/desktops` | `{clientInstanceId}`，仅本次页面生成 | Desktop；服务器创建新desktopId，不因相同浏览器存储接管旧资源 |
| POST `/desktops/:id/reauthorize` | 空对象，当前有效Authorization | `{accessExpiresAt}`；要求同userId+sid |
| DELETE `/desktops/:id` | 无 | `{state:"closed"}`；幂等释放全部owned资源 |
| POST `/desktops/:id/ws-tickets` | 空对象 | `{ticket,expiresAt}`；一次性，绑定desktop与sid |
| GET `/profiles` | 无 | `{items:Profile[]}` |
| POST `/profiles` | `{label,host,port,username,rememberHostKey?}` | Profile，201；省略开关默认true |
| PUT `/profiles/:id` | 同上，完整替换其余非秘密字段，开关省略保留原值 | Profile；不影响活动连接/在途尝试 |
| DELETE `/profiles/:id` | 无 | `{deleted:true}`；owner删除幂等 |
| GET `/host-trust` | `host,port`查询 | `{items:[{algorithm,fingerprint,trustedAt}]}`；仅该用户 |
| DELETE `/host-trust/:id` | `{expectedFingerprint}` | `{deleted:true}`；变化409，先关闭该目标活动连接/取消在途尝试再遗忘 |
| POST `/connection-attempts` | `{profileId?,host,port,username,rememberHostKey?}` | Attempt，202；profileId关联并核字段与owner，不接password；开关规则见下文 |
| GET `/connection-attempts/:id` | 无 | Attempt |
| POST `/connection-attempts/:id/confirm-host` | `{algorithm,fingerprint,accept:true}` | Attempt；拒绝走DELETE，不创建信任 |
| POST `/connection-attempts/:id/authenticate` | `{password}` | Attempt，202；仅awaiting-password允许 |
| DELETE `/connection-attempts/:id` | 无 | Attempt终态；取消与ready原子收敛 |
| GET `/connections/:id` | 无 | Connection |
| DELETE `/connections/:id` | 无 | `{state:"closed"}`；任务结果另查询 |
| GET `/connections/:id/capabilities` | 无 | `{capabilities:Capability[],limits}` |
| POST `/connections/:id/probe` | 空对象 | Operation，只读重新检测 |
| GET `/connections/:id/terminals` | 无 | `{items:Terminal[]}` |
| POST `/connections/:id/terminals` | `{cols,rows}` | Terminal，202，等terminal.ready |
| DELETE `/connections/:id/terminals/:terminalId` | 无 | `{state:"closed"}`；不发任意shell kill命令 |

`host_trust`响应补充不透明id供DELETE；id只能引用本用户记录。attempt绑定的目标参数不可中途更改；修改表单必须取消旧attempt。

rememberHostKey只接受JSON布尔，null/数字/字符串均400 INVALID_INPUT。POST profile省略为true，PUT省略保留原值。attempt带云端profileId时省略使用创建时档案值，显式提供须与所选档案一致，否则400并提示刷新；无profileId的旧请求省略默认true，本机档案在移除local profileId前捕获并显式发送策略。目标与开关均在异步等待前快照，confirm-host不接策略修改，GET/各动作响应/attempt.changed均返回同一顶层布尔。本机投影也保存该布尔，缺字段旧数据补true，显式false不能被默认值覆盖；指纹和秘密不进入本机档案。

例：`{label:"家中 Ubuntu",host:"home.example",port:22,username:"wan",rememberHostKey:false}`保存后，所选attempt快照为false；首次核验及密码登录照常，成功不新增host-trust。`rememberHostKey:"false"`为400，已有/并发指纹变化仍阻断。前后端须配套，旧前端省略兼容；新前端遇旧服务拒绝字段时展示错误，不偷偷回退为照常记住。

顺序：建desktop → 取WS ticket/WS认证 → 建attempt → 指纹确认（已信任时跳过）→ 提交password → connection.changed connected → 获取capabilities → 用户创建PTY。不得在指纹确认前向目标发送凭据。

### 本地映射页面准入

前端消费的direct协议版本1，前缀`/api/local-direct/v1`，响应沿`{status,msg,data}`；宿主目前未实现，真实来源/CORS与映射管理待后续后端工作。密钥仅用于建页，不复用网站认证/账号cookie。以下定义作为前后端对接的唯一字段来源，候选宿主流程仍见[08](../plan/system-desktop-terminal/local-connection/08-direct-connection.md)。

| 方法/路径 | 输入 | 成功data |
| --- | --- | --- |
| GET `/info` | 无凭据 | `directProtocolVersion:1,desktopProtocolVersion:1,instanceId,bootId,mappingId,generation`；其他版本信息/能力可选，不返回目标或秘密 |
| POST `/sessions` | `{accessKey,clientInstanceId,requestId}` | `sessionId,token,ownerScope,expiresAt,absoluteExpiresAt,instanceId,bootId,mapping`；mapping=`{id,generation,keyVersion,name,target:{protocol:'ssh',host,port},browserProtocol:'http-ws'}` |
| POST `/sessions/:id/renew` | 原页面`Authorization: LocalDirect <token>`，`{requestId}` | `{sessionId,expiresAt}`；不能延长绝对期限或更换sid/目标 |
| DELETE `/sessions/:id` | 原页面Authorization | 释放原页及资源；对原页已撤销凭据有界幂等 |

`ownerScope=local-direct:<mappingId>`，映射代号和keyVersion为正整数，期限Unix毫秒；前端核对info与建页绑定一致。租约初值10分钟、绝对12小时，续期单飞，无父登录；凭据失效401、限速429、协议不匹配阻断。建页失败不自动重发密钥。旧响应在关闭后到达时仅向原origin尽力释放该页，不写入新身份。核心HTTP仍为`/api/desktop/*`；本地请求使用精确origin、CORS/omit/no-store/redirect:error，不走网站token中间件；只准白名单业务路径，不允许绝对URL、路径逃逸、远程重定向或映射管理。控制WS由origin派生`ws://…/api/desktop/ws`，沿原首帧ticket认证，不将凭据放URL。

## 4. 文件与任务API

| 方法与路径 | 请求 | 成功data/关键结果 |
| --- | --- | --- |
| GET `/connections/:id/files/shortcuts` | 无 | FileShortcuts；实际home、XDG标准目录、已有Docker/File及root。新增language（zh/en）、locale（未知null）、missingIds（确认缺失的标准项）；directories可带availability（available/unknown）与reason，unknown路径为空且不可直接导航。失败/权限问题不列入missingIds |
| GET `/connections/:id/files` | `path,sort=name\|size\|mtime\|kind,order=asc\|desc,hidden=0\|1,filter?,cursor?` | DirectoryPage；改变排序/过滤须重新取得cursor |
| POST `/connections/:id/files/entries` | `{directory,name,kind:"file"\|"directory"}`，必需Idempotency-Key | Operation，201；kind=file.create，成功result={path,kind,entry}；同名409 FILE_CONFLICT，不覆盖 |
| POST `/connections/:id/files/stat` | `{path}` | FileEntry及可用version |
| POST `/connections/:id/files/text` | `{path}` | TextDocument，有界完整读取 |
| PUT `/connections/:id/files/text` | `{path,baseVersion,text,bom,newline:lf\|crlf,createOrReplace?}` | Operation，202；保存结果含newVersion。普通保存和覆盖须提供已读取的内容版本；`createOrReplace:true` 且 `baseVersion:null` 仅创建新文件，不能覆盖同名目标 |
| POST `/connections/:id/files/preview` | `{path,kind:"image"}` | 有界Blob（成功）或JSON错误；nosniff/no-store |
| POST `/connections/:id/uploads` | `{directory,name,size,conflict:"reject"\|"replace",expectedVersion?}` | `{operation,chunkBytes,nextOffset}`；replace必须expectedVersion |
| PUT `/uploads/:operationId/chunks` | FormData：offset、sha256、chunk（一个文件part） | `{nextOffset,receivedBytes}`；同块重试幂等 |
| POST `/uploads/:operationId/complete` | `{size,sha256}` | Operation，202；收齐不等于已提交 |
| POST `/connections/:id/downloads` | `{path,expectedVersion?}` | `{operation,ticket,expiresAt}` |
| POST `/downloads/:operationId/content` | 原生表单body只有ticket | attachment文件流；票据代替浏览器Authorization，服务端仍核原会话 |
| GET `/operations` | `connectionId?,cursor?,limit?`（最多200） | `{items:Operation[],nextCursor}`；默认仅当前desktop；不跨用户 |
| GET `/operations/:id` | 无 | Operation；网络事务重连例外见下文 |
| POST `/operations/:id/cancel` | 空对象 | Operation；不可取消时409并返回当前状态 |

文件内容URL不带真实路径/长期Token；预览根据服务端成功Content-Type解析Blob，错误JSON需识别。上传multipart只接受一个chunk，字段和总大小都受限，拒绝多余part。chunk hash为该块字节SHA-256；complete hash为整体文件hash，前端用增量计算，不全量读入ArrayBuffer。

DirectoryPage增加`directoryCounts={totalCount,fileCount,directoryCount,otherCount}`：当前hidden条件下、名称过滤前完整快照的分类计数，分页不改变；原`totalCount`仍是名称过滤后总数。符号链接/特殊对象计other，不探测整目录每个链接。缺少分类字段时客户端提示统计待更新，不以当前页代替全目录。

新建接口复用桌面/连接所有权、单段名称及POSIX路径校验：名称/类型无效400、无父目录404、无权限403、同名409。创建及读回均确认才succeeded；可能已创建但响应/关闭句柄/读回失败返回结果为unknown的Operation并提供目标路径，禁止自动重发/清理已创建对象。创建进入committing后不可取消，幂等在副作用前预留；刷新读取现状不是重试创建。

`Idempotency-Key`对相同块重试保持相同；新offset使用新键。服务端先鉴权再读写数据；断网结果未知时查询nextOffset，不能把已ACK块重复追加。

任务查询/取消默认要求原desktopId和connectionId。网络切换导致新连接的有限例外：同一userId+sid，明确提交旧operationId及新connectionId，服务端核target fingerprint+host+port+username一致后才允许reconcile/confirm/rollback；不会向新目标重放旧动作。

### 终端 Git API

均为 `POST /connections/:id/git/{status,index,history}`，要求本桌面和连接的原有身份。服务只运行固定 Git 操作（远端普通账号、无 PTY）；路径是数据，不能指定任意命令或选项。`status` 接受 `{cwd}`（绝对路径），返回 `{repository: null}` 或 `{repository: {root, branch, head, version, entries}}`；`head` 未创建时为 `null`，条目分别包含 `path`（根目录相对路径）、`staged`、`unstaged` 和该条目是否可操作；状态两列可以同时存在。忽略项不纳入，重命名按删除和新增呈现；冲突项与子模块只显示不从侧栏修改。Git 不可用、权限错误与非仓库分开处理。

`index` 接受 `{cwd, root, version, action, scope}`：`action` 为 `stage` / `unstage`；`scope` 为 `{kind:"group"}`、`{kind:"folder",path:"src"}` 或 `{kind:"files",paths:["src/main.ts"]}`。服务核对当前仓库及状态版本，只作用于匹配的文件路径；取状态或版本已变化时不猜测目标。成功返回与 `status` 相同的最新快照；未知结果不自动重放，先刷新。

`history` 保留分页请求 `{cwd,root,head,offset}`，`head` 为打开历史时的提交哈希（无提交为 `null`），从该锚点读取固定页，返回 `{commits,nextOffset}`，无下一页时 `nextOffset:null`。另接受单次文件查询 `{cwd,root,commit}`（不带 `head` 或 `offset`），`commit` 为 40 或 64 位小写十六进制完整提交哈希，成功返回如 `{files:[{path:"src/main.ts",status:"M"}]}`；无变更是 `{files:[]}`。文件路径相对仓库根，状态为 `A` 新增、`M` 修改、`D` 删除、`T` 类型更改；重命名按删除和新增呈现。初始提交与空树比较，合并提交与第一父提交比较。仍按连接所有权和 `cwd` 所属仓库核对；参数不合规返回 `INVALID_INPUT`，仓库不匹配返回 `GIT_SNAPSHOT_CHANGED`。实现见 [`terminalGit.js`](../../workspace/backend/desktop/ssh/terminalGit.js) 的 `createTerminalGit`。

Git 操作不会访问远程仓库。输出、请求大小、执行时间和并发受限，超过上限报错而不是展示截断的结果。

## 5. 系统API

| 方法与路径 | 请求 | 成功data |
| --- | --- | --- |
| GET `/connections/:id/system/state` | `section=network\|network-details\|bluetooth\|audio\|environment` | 对应快照，含observedAt、capability、设备状态 |
| POST `/connections/:id/system/actions` | `{action,params}`，action必须下表枚举 | Operation，202 |
| POST `/operations/:id/challenges/:challengeId/respond` | `{decision:"accept"\|"reject",value?}` | Operation；challenge单次/超时/owner检查 |
| POST `/operations/:id/reconcile` | `{connectionId}` | Operation；仅允许原业务定义的结果查询，非重执行 |
| POST `/operations/:id/confirm` | `{connectionId}` | Operation；仅network awaiting-user确认保留 |
| POST `/operations/:id/rollback` | `{connectionId}` | Operation；仅有有效checkpoint身份的网络事务，远端明确报告回滚成功后才解除互斥；原连接是否恢复仍需核对 |

| action | params（不允许任意command） | 快照/结果必须包含 |
| --- | --- | --- |
| `network.scan` | `{adapterId}` | networks[{networkId,ssidDisplay,security,signal,bssid,connected}] |
| `network.connect` | `{adapterId,networkId,password?,remember:false\|true}` | adapter、SSID、安全类型、IP、deviceState、checkpointExpiresAt、确认状态 |
| `network.set-enabled` | `{adapterId,enabled}` | 同设备实际enabled/rfkill/state；中断性变更走checkpoint |
| `network.disconnect` | `{adapterId}` | 实际连接状态；不能仅凭命令返回成功 |
| `bluetooth.scan-start/scan-stop` | `{adapterId}` | 发现状态及本次扫描会话，自动到期事件 |
| `bluetooth.set-enabled` | `{adapterId,enabled}` | powered/rfkill |
| `bluetooth.pair/connect/disconnect` | `{adapterId,deviceId}` | paired/connected、challenge（如有）、实际设备身份 |
| `audio.set-volume` | `{sinkId,sinkSerial,volumePercent}` | 同一sink实际音量、静音、默认身份 |
| `audio.set-mute` | `{sinkId,sinkSerial,muted}` | 同上 |

音量0–100，PIN/passkey按BlueZ挑战kind校验；networkId/deviceId/sinkId是当前连接探测结果引用，过期返回DEVICE_CHANGED。remember=true是目标保存网络凭据，不是网站保存SSH密码。

系统快照至少包含：network.adapters（id/name/provider/enabled/hardwareBlocked/state/currentNetwork/ipAddresses）；bluetooth.adapters及devices（id/address/name/paired/connected）；audio.defaultSink（id/serial/name/volumePercent/muted）或null；environment（os/versionId/arch/uid/helperVersion/providerVersions/capabilities，以及供磁贴控制中心展示的 hostname/kernel/uptimeSeconds/loadAvg/cpuPercent/memory{totalBytes,availableBytes,usedBytes,usedPercent}）。未知字段值null并给reasonCode，不伪造false/0。

蓝牙能力的`details.discoverySupported`、`powerControlSupported`、`pairedDeviceActionsSupported`、`pairSupported`分别声明动作实现支持；缺失或非`true`不开放对应控件。这些字段不代表设备存在、用户有权限或实机验收通过，实际动作仍须检查目标并报告失败。

### 网络只读快照

`GET /connections/:id/system/state?section=network`保留原`capability/adapters/networks/observedAt`（NM Wi-Fi专用），新增`inventory`基础快照。`section=network-details`返回同形快照并按需补充ethtool驱动/固件信息；不创建任务、不执行扫描或变更。不存在新的浏览器命令/路径/接口参数。

`inventory`含`observedAt`、`interfaces`、`routes`、`dns`、`capabilities`。旧客户端仍消费Wi-Fi字段；新客户端发现旧服务端没有inventory时提示尚无基础快照，不将Wi-Fi数组当作完整接口清单。

| 对象 | 字段及语义 |
| --- | --- |
| interface | `id`为本次快照的ifindex字符串，`ifindex/name`；`kind`为内核link kind，`hardwareClass`为hardware/virtual/unknown，`medium`为ethernet/wireless/other/unknown；`adminUp/carrier/operstate`独立；`mac/mtu/master/link`为当前链路属性；`addresses`为全部IPv4/IPv6，`hardware`为可读设备属性（含`permanentMac`，未取得为null），`statistics`为十进制字符串计数 |
| address | `family/address/prefixLength/netmask/scope/broadcast/peer/validLifetime/preferredLifetime`；netmask仅IPv4，来源未证实时不推断DHCP；时间沿ip返回的秒值或forever |
| route | `family/destination/gateway/device/metric/table/protocol/type/nextHops`；nextHops含gateway/device/weight，默认目的地为default。不强行挑一个网关代表所有路由，最多1024条，超限能力说明不完整 |
| dns | `source`及`resolvConfServers/stubResolvers/servers/searchDomains/links`；links含`ifindex/name/servers/domains`。servers仅已知非stub服务器，resolv.conf原值保留并标来源，不能证明实际外网可达 |
| capability | `network.interfaces/addresses/routes/dns/hardware/driver`使用现有Descriptor格式，均只读；driver仅详情采集时出现。`details.message`为可读诊断、`details.partial`标部分数据，基础及增强分别降级，不覆盖原network写能力 |

基础取数或某一分项失败时仍返回200及可用快照，失败分项`readable=false`并给稳定原因码：`NETWORK_TOOL_MISSING`、`NETWORK_READ_FAILED`、`NETWORK_OUTPUT_INVALID`、`NETWORK_READ_TIMEOUT`、`NETWORK_OUTPUT_LIMIT`、`NETWORK_PERMISSION_DENIED`；DNS仅能读resolver配置、含stub而无法确认上游时标`DNS_UPSTREAM_UNKNOWN`且保留readable=true，详情不完整不得等同无DNS。不存在的设备属性为null或未列出的统计项，不伪造0/false。SSH连接/owner不合法仍沿既有401/403/404/409失败，不通过分项降级绕过鉴权。

正常示意：`inventory.interfaces=[{id:"2",ifindex:2,name:"enp1s0",hardwareClass:"hardware",medium:"ethernet",adminUp:true,carrier:true,addresses:[{family:"inet",address:"192.0.2.7",prefixLength:24,netmask:"255.255.255.0"}]}]`；无NM时原`capability.readable=false`不影响`network.interfaces.readable=true`。示意省略其余明确类型字段，完整前端DTO以`src/api/desktop.ts`为声明入口。

网络中断性动作必须由helper声明`details.checkpointTransactionVersion: 1`并通过checkpoint事务；全局无线开关另须声明`networkSwitchTransactionVersion: 1`，不能把单设备checkpoint支持推断为全局开关可回滚。缺少声明时服务端拒绝动作，不回退到旧式无保护调用。

## 6. WebSocket

路径`/api/desktop/ws`，仅WSS（开发授权的回环环境例外）。升级时核Origin精确允许列表、连接速率/数量和帧上限；不在URL带Token。未认证socket只能发送首帧认证，5秒内没有完成即关闭，不分配SSH。

```json
{"v":1,"type":"authenticate","ticket":"single-use-token"}
```

服务端原子消费票据、复核站点sid，绑定desktopId后回复`ready`；同一desktop最多一个控制WS。重连已关闭desktop不恢复旧资源，必须新建。

服务端定期发送WebSocket原生Ping控制帧，浏览器网络栈自动返回Pong，不以页面JavaScript定时器能否运行作为唯一存活依据。只有当前已认证socket的Pong或有效应用消息更新存活时间，旧socket不能续命替代socket。检测与实例保留时限由[架构配置](architecture.md#5-配置与初始限额)维护；心跳超时与普通断网均释放SSH资源、保留桌面供重新登录，身份到期/撤销仍立即结束。

用户显式重连时，若取原桌面WS票据返回404 `RESOURCE_NOT_FOUND`或409 `INVALID_STATE`，前端在原身份和通道内仅重建一次实例再继续登录；不接管返回404的资源、不改成访客、不循环重试。保留当前页面草稿，隔离旧资源及迟到回执；网络失败、401/403和其他错误不触发实例重建。新实例初始化失败也不清空已有草稿，允许用户再次重试。

普通消息：`{v:1,type,requestId?,connectionId?,terminalId?,operationId?,seq?,payload}`。type决定必填字段；不允许客户端覆盖owner。控制请求ACK包含requestId；广播事件按desktop递增seq，任务另含operation.seq。

| 方向/type | payload | 处理 |
| --- | --- | --- |
| C→S `ping` / S→C `pong` | `{sentAt}` | 保留应用层心跳兼容；非唯一存活依据，不延长站点授权 |
| S→C `auth.expiring` | `{accessExpiresAt}` | 账号通过共享刷新协调器主动轮换再HTTP续期；访客仅提示到期，不调用站点刷新、不自动续期 |
| S→C `auth.revoked` | `{reasonCode}` | 停止所有输入，清理桌面 |
| S→C `attempt.changed` | Attempt | 指纹/认证/取消进展 |
| S→C `connection.changed` | Connection | connected/degraded/offline/closed |
| S→C `capabilities.changed` | `{capabilities,observedAt}` | 按连接更新可用状态 |
| S→C `terminal.ready` | Terminal | PTY可输入 |
| C→S `terminal.input` | `{inputSeq,data}`，data为xterm产生的UTF-8字符串 | 当前terminalId写入；连续序号；重复/缺号拒绝，不重放输入；有效序号的字符串帧即使因背压被拒绝也消耗序号，error携带connectionId/terminalId并提示该次输入未发送 |
| C→S `terminal.resize` | `{cols,rows}` | 合并最后有效尺寸，校验范围 |
| S→C `terminal.output` | `{outputSeq,dataBase64,byteLength}` | 每原始chunk最多16KiB；前端解码Uint8Array交xterm，避免跨块UTF-8损坏 |
| C→S `terminal.ack` | `{outputSeq,processedBytes}` | 累计已处理原始字节；不可超出已发送；xterm write callback后发 |
| S→C `terminal.exit/error` | `{exitCode?,signal?,code?}` | 停止输入，保留输出和原因 |
| S→C `operation.changed` | Operation | 阶段进度；丢事件GET快照 |
| S→C `challenge.created/closed` | Challenge或`{challengeId,reason}` | 模态排队/撤销，不自动接受 |
| S→C `system.changed` | `{section,observedAt,state}` | 目标状态更新，不能当操作成功ACK替代 |
| S→C `error` | `{code,requestId?,message}` | 协议错误与业务错误分开 |

PTY输出流pause/resume由已发送未ACK字节及WS.bufferedAmount共同驱动；ACK只能释放真实已处理字节。隐藏终端也必须继续有界消费/ACK，不允许无限积压。超过硬上限或持续拥塞，发送错误后关闭相关channel；连接级协议违规关闭WS。关闭码4001未认证/到期、4003撤销、4008协议/限额、1011内部故障，理由不含秘密。

## 7. helper stdio

非PTY exec通道，UTF-8 JSON Lines，每行最大256KiB。stdout无banner；解析失败终止helper并降级系统能力，Terminal/SFTP继续。stderr只允许诊断，不混进协议。

```json
{"v":1,"id":"h1","action":"hello","params":{"protocolVersion":1}}
{"v":1,"id":"h1","ok":true,"result":{"protocolVersion":1,"helperVersion":"1.0.0","os":"ubuntu","versionId":"24.04","uid":1000,"capabilities":[]}}
{"v":1,"id":"h2","operationId":"o1","action":"bluetooth.pair","params":{"adapterId":"a1","deviceId":"d1"}}
{"v":1,"event":"challenge","operationId":"o1","seq":1,"payload":{"challengeId":"q1","kind":"confirm-passkey","deviceId":"d1","displayValue":"123456","expiresAt":1794000120000}}
{"v":1,"id":"h3","operationId":"o1","action":"challenge.respond","params":{"challengeId":"q1","decision":"accept"}}
```

示例版本/设备/时间仅演示字段，不是目标实测。响应统一`{v,id,ok,result}`或`{v,id,ok:false,error:{code,message,retryable}}`；事件`{v,event,operationId?,seq,payload}`。同一id只完成一次，服务端保存pending映射和超时，迟到响应不送入新的操作。

允许动作：hello、capabilities.read、state.read、operation.cancel、operation.reconcile、network.confirm、challenge.respond及系统action表中的有限枚举。后端不把浏览器的未知字段/可执行路径透传。helper返回的原始D-Bus错误由适配器映射稳定code，错误消息不得包含秘密。

蓝牙异步配对使用 `pairing.display` 事件传递仅供显示的 PIN/passkey（不等待浏览器回答），使用 `pairing.finished` 事件报告最终读回结果；`challenge.respond` 的成功仅表示挑战回答已提交，不能单独推断配对成功。显示事件不写入任务历史，并随配对结束或连接断开清除。

stdio EOF/SSH断开：取消未完成蓝牙挑战、注销本Agent/订阅、释放句柄；网络rollback由NM持有。helper请求被受理与真正完成分别发accepted及最终result/event，不能靠`ok:true`的受理回执显示成功。

网络事务的内部执行必须分两步：桌面服务先调用仅创建指定设备、非零超时NM checkpoint的内部`network.prepare`，并将helper返回的checkpoint路径、NM owner、目标启动 ID、checkpoint 的 `Created`、原目标身份和保守截止时间持久化到任务后，才能发送包含本次秘密的`network.apply`。后续动作必须重新核对启动 ID、owner、创建时间及设备；缺少或不匹配时拒绝操作，不能仅凭复用的路径识别检查点。浏览器不能指定checkpoint路径。任一步骤失败或写入结果不明确时不得继续变更；NM自行计时回滚。断线后的同用户、同站点会话和同目标身份连接只可使用服务端保存的checkpoint身份执行核对、确认或回滚，不能重发apply；checkpoint缺失、过期或设备状态不匹配时不得报告成功。该内部两阶段约定是实现目标，并非当前代码已具备完整切网能力。

## 8. 契约验证

前端在`src/api/desktop.ts`声明接口/联合类型，服务端schema运行时验证；测试用固定JSON fixtures同时核对响应和消费者，不通过复制两份不同字段表维护类型。V-API覆盖未知字段、版本不匹配、401重试幂等、secret不落日志、旧seq、超大帧、错误owner、chunk重试、过期/重放票据、未知状态不默认成功。
