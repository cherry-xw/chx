# 01 核心复用与本地宿主详细设计

> P-15工程设计，核心切口部分实施、本地宿主尚未交付。范围、状态与授权见[计划入口](README.md)。本文独占本地身份、配置、持久化、核心切口和宿主生命周期；桥接消息见[02](02-bridge-protocol.md)，构建见[04](04-windows-release.md)。参数是工程初值，修改须同步消费者和验证。

**适用边界：** 本文配对、回环监听、扩展来源及禁止profiles仅约束原扩展入口，共享核心原则保持。07随包网页已退出交付，旧源码依赖核对见[07](07-desktop-web.md)，不能继续开发账号/静态网页或为新映射全局删除旧保护。

网页SSH映射的固定目标/逐条listener、密钥/页面令牌及API-only装配见[08](08-direct-connection.md)。方向/密钥已选，整体后端细化待确认；新映射不以扩展配对或旧账号为前提。本次只改文档，旧源码尚未改造。

## 1. 复用不是复制维护

云宿主和本地宿主最终调用同一个 backend `desktop/app.js:createDesktopApp()`。连接、文件、任务、helper逻辑只在backend修改；本地构建产物里可以包含该代码的版本化副本，local-runtime源码目录不得出现手工维护的`ssh/connectionManager`或`files/fileService`分叉。不要为此先把整个Express服务改写TypeScript、RPC框架或微服务。

代码文件定位相对仓库根；下表保留设计起点及改造义务，不表示当前源码仍未改造。实际实现/验证状态由计划入口维护，不能凭文件存在认定已交付。

| 文件/符号 | 设计起点 | 最小改造目标与验证义务 |
| --- | --- | --- |
| `workspace/backend/desktop/app.js:createDesktopApp` L36起 | 注入resolvedConfig/db/directIntrospect；创建repo/核心 | 增加显式host policy入口，默认云行为保持；不因传入本地选项跳过所有鉴权 |
| 同文件 L136–167/182–219 | CORS与跨站拒绝在前，HTTP归属核验集中 | source policy控制允许来源/Host；route gate区分本地允许业务路由；HTTP仍经introspect、owner和desktop检查 |
| 同文件 L222–238/320起 | guest/profile路由已挂载 | 本地禁用guest及profiles，返回明确不可用错误；不会把云profileId写入本地库 |
| 同文件 L279–290 | reauthorize仅排除guest | 允许本地会话的显式续期，保持同owner+sid校验；不能将local冒充网站account |
| 同文件 L1115–1120 | shutdown同步调用三类核心清理，不关闭DB/HTTP | 本地宿主负责网络/数据库最终关闭，清理promise可等待；必要时核心添加幂等async dispose切口，云调用同步兼容并更新测试 |
| `desktop/auth/introspectClient.js:introspect` L3–53 | Guest前缀先分支，directIntrospect可替换云核验 | 注入本地resolver；local token不得用Guest前缀；云默认内部核验不变 |
| `desktop/config.js:loadDesktopConfig/assertProductionReadyConfig` | 通用限额与云环境校验混合 | 抽出纯默认值/校验组装供两个宿主调用，保留云export和原启动行为；本地不调用云生产预检、不填假内部URL |
| `desktop/ssh/connectionManager.js` L93/339起 | publicPolicy构造强依赖controlPlaneProtection含auth URL | 注入经校验的target policy，默认仍原云策略；本地使用同一个createPublicTargetPolicy但自建保护端点 |
| `desktop/ssh/targetPolicy.js` L40–57 | 自动纳入网站认证端点 | 拆通用本机控制端点收集与云认证端点装配；不要用无实际服务的auth URL骗过校验 |
| `desktop/ws/wsServer.js:handleUpgrade` L407起 | 根据Origin升级；首帧票据+周期introspect | 与HTTP共用host policy、保留票据和周期检查；本地仍只接受文本业务帧，不因扩展二进制支持改业务WS协议 |
| `desktop/ssh/connectionManager.js:releaseControlResources` | WS丢失关闭attempt/SSH，桌面脱离保留时限由[共享核心配置](../../../desktop/architecture.md#5-配置与初始限额)维护 | 本地不改变为后台保活SSH；同desktop可重新绑定控制，但旧SSH已终止 |
| `desktop/db/sqlite.js`及`desktopRepo.js` | 当前业务schema、trust/operation/幂等 | 不建第二套业务schema；本地新增身份库分离，现有迁移继续运行 |
| `desktop/files/fileService.js:streamDownloadContent` L2070起 | 单次ticket、核原身份、流与任务 | 内容路由来源例外只在本地policy；复用流、stat校验、取消及sent-to-browser含义 |
| `desktop/tasks/taskRegistry.js:getTaskForOwner` L87–99 | 跨desktop恢复另核sid | 不开放“同配对即任意旧任务接管”；依旧owner/sid/desktop/目标逐级检查 |

### 1.1 宿主切口契约

采用一个小型显式选项，例如`hostPolicy`，不要在每个业务模块到处读取`process.env.LOCAL_MODE`。建议结构语义固定如下，函数名称可随周边风格调整但文档同步：

- `kind: 'cloud' | 'local'`，默认cloud。
- `assertHttpSource(req)`：纯来源/Host校验，不返回owner、不伪造Origin。
- `assertWsSource(req)`：升级前校验，未通过直接403。
- `assertRouteEnabled(method, relativePath)`：本地屏蔽云专用接口。
- `maxDesktopsPerSession: number | null`：本地固定1；云默认null，仍沿原每user限制。`createDesktopApp`把该约束传给`createConnectionManager`，由`createDesktop`按已认证的userId+siteSessionId同步检查活动实例并写入Map；检查与插入之间不得await。超限返回429 `LOCAL_DESKTOP_LIMIT`，不能只靠扩展内计数或HTTP响应后的绑定检查。
- `targetPolicy.resolve(host,port)/assertAllowed(address,port)`：与现有调用语义一致，DNS所有结果及实际socket复核不丢。
- 身份仍走已有`directIntrospect`，数据存储仍走已有`db`；不在policy里重复实现repo/SSH。
- 幂等HMAC独立可注入`idempotencySecret`；缺省云兼容原`authInternalSecret`；本地必须32字节随机持久秘密，禁止退到`desktop-dev-idempotency-secret`。

配置模块只能读取调用者显式提供的环境集合。本地进程不继承云`.env`/`.env.desktop`参数，不用站点JWT/内部服务秘密，测试中设置这些变量也不得改变本地端口/身份策略。

桌面创建仍先经过原`idempotency.checkOrExecute`：同键同载荷返回原结果，不重复占额度；同键不同载荷409；不同键并发由上述核心约束保证最多一个活动desktop。创建成功后即计入限额，即使HTTP回执丢失也不能释放额度；仅创建未成功或核心确实关闭后释放。插件重试保持原键并绑定返回的desktopId；若原记录指向已关闭实例，不复活它，关闭旧session再由明确重连建立新sid。V03-06必须直接并发调用核心HTTP验证，不能只测插件拦截。

## 2. 本地项目源码分工

| local-runtime路径 | 责任 | 禁止混入 |
| --- | --- | --- |
| `src/main.cjs` | 读取显式配置、启动宿主、接启动器stdio控制；仅直接执行才启动 | require时监听端口 |
| `src/createLocalRuntime.cjs` | 装配核心/db/HTTP/WS、返回start/stop/status；依赖可注入 | 复制核心业务路由 |
| `src/config.cjs` | 有类型检查的本地配置、共享限额、路径解析 | 读取云.env或接受任意网页URL作为配置 |
| `src/auth/pairing.cjs` | 一次性配对码、签发/撤销配对 | SSH密码/云账号逻辑 |
| `src/auth/sessions.cjs` | 短期会话、续期、introspect、撤销回调 | 同配对所有页面共用sid |
| `src/db/localIdentityDb.cjs` | local_identity.sqlite迁移与配对摘要 | 业务文件/任务/主机信任表副本 |
| `src/http/localRoutes.cjs` | `/api/local/v1`控制API | 面向网页的通用HTTP代理 |
| `src/hostPolicy.cjs` | 本地HTTP/WS来源、Host、路由门禁 | 修改req.headers规避原策略 |
| `src/lifecycle.cjs` | 状态机、有界退出、IPC结束处理 | taskkill所有node |
| `launcher/` | Windows原生托盘和唯一子进程 | SSH/SFTP/本地HTTP业务 |

Node宿主优先CommonJS，沿backend现有模式；扩展/前端TypeScript禁any、边界unknown后校验。Node模块也须为导出接口给JSDoc或明确结构测试，不能靠猜字段。

## 3. 配置与运行域

| 项目 | 设计值/来源 | 无效处理 |
| --- | --- | --- |
| 本地监听 | IPv4 `127.0.0.1`，工程默认端口`17863`；管理员可在本地配置改为1024–65535，扩展设置同步 | 禁止0.0.0.0/任意LAN绑定；端口冲突明确失败，不自动换端口 |
| 本地HTTP/WS | `http://127.0.0.1:<port>`与`ws://127.0.0.1:<port>/api/desktop/ws` | 使用明确IP，不因localhost解析差异扫描IPv6/域名 |
| SSH目标 | 本机可达域名/IPv4/IPv6及合法端口；仍保护元数据和本地控制端点 | 使用共享targetPolicy，禁止用停用目标校验解决连接错误 |
| 允许扩展 | 唯一发布扩展ID，对应`chrome-extension://<id>`；构建public配置生成 | 空值/格式不符启动失败 |
| 允许网页 | HTTPS精确origin集合；从实际发布配置取得 | 无通配`*`；开发origin仅独立开发配置且获服务授权 |
| 网站打开地址 | 固定已允许origin下的`/#/desktop` | 不接收网页传任意URL给启动器 |
| 身份库/业务库 | `%LOCALAPPDATA%\Chery\LocalRuntime\local_identity.sqlite` / `desktop.sqlite` | 相对路径、不可写目录、损坏库阻断；不当空库重建 |
| 配置/秘密 | 同数据目录`config.json`、`instance.json`；只本地读取 | 缺省首次生成instanceId和幂等秘密，原子写失败不启动 |
| 业务限额 | 读取backend共享默认值和校验，原桌面限额继续生效 | 不在插件/前端另复制一套1GiB/2MiB业务限制 |

Host必须精确等于`127.0.0.1:<port>`，连接remoteAddress必须loopback；不信任`X-Forwarded-*`。本地可将额外控制端点加入配置，但不能借配置加载云内部秘密。HTTP预检只允许manifest对应extension origin及必要方法/头；非允许来源拒绝。`Sec-Fetch-Site`实际值由LC01采证，本地允许受控扩展跨站并同时核凭证，云原拒绝策略不变。

默认端口不是实测空闲保证。端口被其他进程占用时展示“端口17863被占用，请退出占用程序或在本地与扩展设置中使用相同端口”；不连接未知服务、自动配对或停止对方进程。

## 4. 身份、配对与持久化

### 4.1 四种标识的含义

| 标识 | 生成方/生存期 | 使用规则 |
| --- | --- | --- |
| `instanceId` | 本地首次初始化生成，随数据目录持久 | 插件固定已配对实例；同端口换实例必须重配对 |
| `bootId` | 每次本地进程启动随机生成，仅内存 | 检测重启；变化后旧token/ticket/desktop不可恢复 |
| `pairingId` | 成功配对生成，绑定此扩展浏览器配置文件与允许网页集合 | 转成核心`userId = local:<pairingId>`；不得使用`guest:`命名空间；一处配对的持久信任不冒充网站账号 |
| `sessionId` | 每个有效网页Port新建，仅内存 | 核心`siteSessionId = local-session:<sessionId>`；不是网站sid；同页面续期不变，换页面/账号上下文需新sid |

网页只得到通道/桌面标识及能力，不得到配对凭据或短期本地token。`ownerUserId`可继续由核心DTO返回用于偏好作用域，但不能作为授权输入。

### 4.2 一次性配对流程

1. 用户从Windows托盘选择“配对浏览器（复制配对码）”；启动器经受信stdio请求Node生成128位随机base64url码，120秒有效，最多一个活动码。
2. 启动器将码写到剪贴板，托盘提示已复制/有效期；失败就显示复制失败，不谎称成功。不要把码放命令行、HTTP URL、日志或网站页面。
3. 用户打开扩展设置页，输入本地端口（默认17863）、浏览器标签（默认“此浏览器”，1–40字符）、粘贴配对码，点击“配对”。密码型输入可显式显示；提交结束清空。
4. 扩展先读取公开info核对产品/协议，再POST pair body `{code,clientNonce,label}`。clientNonce为每次点击生成UUID，同次通信重试保持；pairing请求仅扩展origin可达。
5. Node恒定时间比较码摘要，校验有效期和尝试计数；任意失败累计5次使该码失效，另有来源速率限制每分钟10次。返回相同“配对码无效或已过期”，不泄露局部匹配。
6. 成功生成256位随机pairToken，仅保存SHA256摘要及pairingId/label/allowedWebOrigins/extensionId/createdAt/revokedAt；原子数据库提交成功才返回。配对失败不得部分创建可用记录。
7. 成功结果含instanceId/pairingId/pairToken。为应对响应丢失，相同code+clientNonce的已消费请求在30秒内返回内存缓存的同一结果；不同nonce拒绝。缓存过期不重建凭据，提示重新生成配对码；进程重启丢失该缓存。
8. 扩展使用`chrome.storage.local`保存凭据、instanceId及端口，设置access level为trusted contexts；不使用sync，不向网页/内容脚本提供。说明它依赖当前OS/浏览器配置文件权限，不承诺抵御本机恶意进程。
9. 新配对不自动接管旧pairingId或主机信任。卸载插件丢凭据后重新配对需重新信任；删除旧配对可从本地管理入口执行。

配对码复制只是首次安装/重新配对动作，不是每次SSH认证。若剪贴板仍为本次码，120秒后可定向清空；若已被用户改写，不覆盖其他内容。

### 4.3 会话与续期

- 配对凭据只可请求本地session管理/撤销自身，不能作为业务HTTP token；业务token只可访问其owner/sid资源，不能创建配对。
- session token为256位密码学安全随机base64url串，有效期10分钟；插件在活跃页面租约有效且剩余小于5分钟时续期。token在该session内不轮换，续期仅更新expiry。这样已签发下载引用和核心accessToken不会因token轮换失效；Node校验用摘要，原文只在插件内存及必要的核心运行引用中存在。
- 创建session要求pairToken、instanceId、当前允许网页origin、`clientInstanceId`；origin必须从Chrome sender取得，不信网页消息自报。允许域集合来自本地配对配置，不能由body扩权。
- 同次session创建用requestId幂等，唯一域为pairingId+requestId，比较instanceId/webOrigin/clientInstanceId规范摘要；同ID不同载荷409。结果内存保留到session结束，避免丢回执生成多个sid。每pair最多4个活跃页面session；本地核心每user桌面上限同为4，每session活动desktop上限按第1.1节由核心原子检查。关闭session后旧requestId不用于新用户意图，插件每次新建生成新UUID。
- resolver输出`{ok:true,data:{userId,siteSessionId,accessExpiresAt,authMode:'local'}}`；`userId`、`siteSessionId`格式如上；失败`{ok:false,status:401,code:'LOCAL_SESSION_EXPIRED'}`或`LOCAL_PAIRING_REVOKED`。存储故障返回503，不能降级guest。
- 成功续期后插件使用同一token调用现有`POST /desktops/:id/reauthorize`更新核心expiry；必须串行防并发续期。收到`auth.expiring`触发同一协调器，不调用网站refreshToken。
- 续期响应丢失可用同一session查询/重试续期；确认成功前不假定核心expiry已更新。已到期session禁止续期，新建sid同时关闭旧资源；不重新提交密码。
- 网站暂时不可达不阻断本地续期。页面已观察到网站身份切换时，立即停止新动作，关闭其本地会话，保留可复制草稿并要求重新连接；同网站sid刷新只更新网站云档案认证。

### 4.4 撤销、遗忘与主机信任

- 扩展“解除本机配对”：先确认会结束此浏览器所有网页的本地连接；调用撤销自身pairing，核心逐sid撤销desktop，再删除本地token和下载映射。网络失败展示“仅清除浏览器凭据/本机尚未确认撤销”的明确选择；不能显示已完全撤销。
- 托盘“管理配对”通过本地原生菜单列出label及短ID，可撤销单项；只有启动器受信IPC可管理全部pairings，不提供未认证HTTP管理员接口。
- 撤销事务标记pairing不可用后同步撤销session、关闭HTTP在途/WS/SSH、失效未用ticket；同pair所有标签页受影响。已经落盘的下载文件不自动删除。
- 本地主机信任复用业务库`host_trust`，owner为local:pairingId；rememberHostKey=true且认证成功才写，false仍核已有冲突但不新增。两页面并发首次信任用现有事务规则。
- 在网页“清除旧记录并重新核验”时，原共享影响范围变成同配对浏览器的全部本地桌面；云信任不删。按expectedFingerprint处理，不自动信任新指纹。
- 撤销配对后删除其host_trust；业务任务/临时文件记录保留原既有保留与清理规则，不为移除配对偷连目标清文件。新pair不继承旧owner/sid；未收口系统事务继续按已记录目标身份阻断并要求人工核对，不越权接管。

### 4.5 数据清单与原子性

| 数据 | 位置/内容 | 清理/限制 |
| --- | --- | --- |
| 本地实例信息 | instance.json：schemaVersion、instanceId、idempotencySecret | 首次创建原子写；不随正常升级重置；不打进发布ZIP |
| 配对 | local_identity.sqlite：pairingId、tokenHash、label、extensionId、allowedWebOrigins JSON、createdAt、revokedAt | SQLite迁移事务；不保存配对码或原始pairToken；撤销标记不可恢复 |
| 运行session/短期token | Node内存：tokenHash、owner/sid/expiry/context | 到期/撤销/退出删除；重启全部失效；不把token写日志 |
| SSH信任/任务/幂等 | desktop.sqlite，现有schema | 保留现有约束；不复制网站用户/密码/refreshToken表 |
| 插件凭据 | Chrome storage.local（trusted contexts） | 卸载/解除配对删除；无sync、无网站JS访问 |
| 活跃下载映射 | Chrome storage.session：downloadId、operationId、pageContextId、instanceId/bootId、状态 | 无票据/token/远端路径正文；结束后保留当前浏览器会话内的有限摘要，最多200条 |
| 日志 | 用户数据目录logs，轮转3×5MiB | 版本、错误码、阶段、随机请求ID；不记headers/body、token、密码、文件正文、终端字节、配对码 |

DB不可打开/迁移失败：停止启动并报告路径与脱敏错误，不删除库重建；正常升级不复制运行中SQLite文件作为“备份”。数据迁移/备份如需要另获具体指示。业务未知状态不能因重启转成成功。

## 5. 资源生命周期与退出

状态：`starting → ready → stopping → stopped`；任一步不可恢复错误进入`failed`。仅ready对外开放业务；info在starting可返回状态但不得创建session/SSH。

启动顺序：读取配置/构建元数据→取得唯一实例约束→检查依赖/目录→打开身份库和业务库/迁移→装配核心与本地路由→监听HTTP/挂WS→告知启动器ready。任一步失败逆序释放已创建资源；不留下显示运行的托盘或仅半服务端口。

退出顺序：

1. 若用户主动退出且有连接/任务，启动器先原生确认“退出将断开本机服务的所有SSH连接，正在进行的操作可能中断”；等待/取消期间Node仍ready且不开始10秒倒计时。崩溃/OS结束不假称能显示确认。
2. 确认后发送shutdown，Node原子设置stopping，多次退出共用同一promise，10秒宽限从此开始；新pair/session/业务请求返回503 LOCAL_STOPPING。即使确认期间新增资源，实际退出仍关闭全部本地资源。
3. 撤销全部session，发送auth.revoked/关闭WS，调用核心shutdown释放PTY/SFTP/helper/任务；未完成写入按已有unknown/interrupted规则，不宣称回滚。
4. 取消活动下载HTTP流及未用票据；server.close停止监听，显式处理升级socket与keepalive；不可只依赖server.closeAllConnections关闭WS。
5. 等待应用异步清理完成或截止；checkpoint回滚由远端NM持有，不用本机强杀证明远端成功。
6. 关闭SQLite并flush已允许日志；总宽限10秒，到期启动器只结束自己管理的子进程树，保留非零退出码/错误说明。
7. 托盘退出、释放mutex。Node意外退出时托盘显示失败及错误入口，不自动重启/重新发SSH；启动器被杀时job object/管道EOF保证Node不成为无管理常驻进程。

stdio控制采用每行一个有界JSON，控制帧上限64KiB，stdout只协议、stderr只脱敏日志；id关联请求/回应。动作白名单：`status`、`pairing-code.create`、`pairings.list`、`pairings.revoke`、`shutdown`。命令不接任意路径、shell字符串、网页URL；EOF进入退出。IPC不暴露到HTTP，也不用全局可猜命名管道接收无认证管理命令。
