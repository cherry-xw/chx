# 07 随包网页退出交付与旧实现核对

> **已被最新要求取代，禁止继续按本页旧方案开发或交付。** 用户明确移除本地提供网页，改为服务公网网页SSH的接口映射，并选择每条映射访问密钥；当前设计见[08](08-direct-connection.md)，范围/授权/进度唯一见[计划入口](README.md)。旧独立网页从未交付，源码尚在；不能写成网页已删除，也不能将旧V13或账号测试改记为映射通过。

本页剩余材料仅用于**撤下旧源码时核对依赖/数据边界**，第1–8节的“新增/保留/实施”均描述已退出的旧方案，不构成有效执行指令。待LD05完成撤下及引用迁移后移除本页，不长期保留第二份失效契约。

| 待撤下范围 | 必须保护的边界 |
| --- | --- |
| `src/desktop-local/`、独立HTML/Vite/构建脚本及其根命令 | 不删除主站、共享Desktop APP/Store/API/Runtime或`stores/theme.ts`等共用成果 |
| `http/staticWeb.cjs`、web listener/cookie/账号HTTP装配及web/combined网页输入 | 不清空旧账号/档案/信任库；映射密钥不继承旧授权 |
| 本地Desktop/网页地址/账号初始化恢复菜单、静态产物required文件及来源依赖 | 保留核心封闭清单/依赖许可/Job监管；扩展源码不作为附带删除范围 |

以下原路径均相对`workspace/frontend/`，显式写出local-runtime/backend者除外。旧同源cookie/表单下载不得套用为新跨站接口的认证或下载方案。

## 1. 已退出的网页范围（仅核对旧源码）

- 在现有 `workspace/frontend/` 中新增独立 Vue 应用入口、专用首页和构建命令；只包含 Desktop，不把整站 App/router 打包后隐藏菜单，也不直接挂载原配置页充当新首页。
- 首页以现有连接配置页的内容与已确认交互为基础重新组织，包含连接入口、搜索、原位增改删、保存目的地、安全说明和服务器身份核验；桌面工作区、APP、窗口、文件、任务和 helper 能力全部保持。共享 Desktop 业务组件及基础主题，不复制一套业务维护。
- 新网页使用随包本地后端，同源 HTTP/WS，无需扩展或原网站在线。浏览器运行在 LAN 其他设备时，SSH 仍从安装本地程序的主机发起，不是从访问网页的手机/电脑发起。
- 原网站、云端中转、网站登录/云档案、浏览器扩展及其回环通道继续保留。独立版只提供本地账号，不新增原网站账号/云档案接入；这不删除原网站对应能力。
- 本地账号登录是网页服务准入；目标 SSH 登录仍按现有“配置→核验指纹→桌面内只填 SSH 密码”进行。两种密码不得共用、自动填入或持久保存 SSH 密码。
- 用户选择 LAN HTTP，接受其无法防止窃听/中间人篡改的事实。不能称为端到端安全、依赖前端 AES 代替 TLS，或教用户关闭浏览器安全策略；本期不自动装证书、防火墙规则、Windows 服务或开机项。

## 2. 旧实现依据与入口

查阅日期：2026-11-09。下表定位当前源码及增量切口；源码存在不表示产物或平台已通过，具体证据及阻塞只见计划入口。

| 链路 | 当前证据 | 增量方向 |
| --- | --- | --- |
| 构建/启动 | 原`vite.config.ts`/`src/main.ts`仍服务整站；新增`vite.desktop.config.ts`、`desktop.html`、`src/desktop-local/{main.ts,App.vue,router.ts}` | 独立构建输出`dist-desktop/`，不依赖固定扩展ID；`scripts/desktop-build-plugin.mjs`核加载模块图并散列最终落盘资源 |
| 首页 | 原`src/pages/desktop/connections.vue`保留；新增`src/desktop-local/pages/HomePage.vue`和共享`ConnectionEntryCard.vue` | 专用首页复用Store连接/档案操作和共享卡片，不复制桌面APP或原站点框架；保存文案按目的地区分 |
| 身份/请求 | `src/features/desktop/entry.ts`定义网站默认适配，独立构建精确替换为`src/desktop-local/entry.ts`；共享`api/desktop.ts`仍冻结上下文 | 新增`desktop-local/session.ts`及`transport/localWeb.ts`固定原父登录与document页面会话；构建期排除网站认证和cloud/extension适配 |
| 宿主/来源 | `workspace/local-runtime/src/createLocalRuntime.cjs`装配一个核心；`webHostPolicy.cjs`、`runtimeHostPolicy.cjs`及`http/{webRouter,staticWeb}.cjs`接网页 | 双入口来源/认证按真实listener分派；新增本地账号仓储/服务在`db/webAccounts.cjs`、`auth/webAccounts.cjs`，不放宽原扩展策略 |
| 核心 | `workspace/backend/desktop/app.js` 的 `requireSiteAuth`、profiles、下载票据；`ws/wsServer.js` 的 `attachToServer` | 共用一个核心实例、connectionManager、业务库与限额；按可信 listener 身份分派 host policy，网页登录结果仍经 owner/sid/ticket 核验 |
| 认证复用范围 | `backend/scripts/export-desktop-core.js` 不导出网站认证；`backend/utils/hashers.js` 是现有网站同步 PBKDF2/AES 工具 | local-runtime 拥有新增本地账号准入与异步密码散列，不复制网站用户/OIDC/JWT 后台；桌面档案和信任仍调用 backend 核心 |
| 浏览器限制 | [MDN Secure contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts)、[Clipboard API](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard_API)；`TerminalApp.vue:clipboard`、`EditorDocument.vue` 使用异步剪贴板 | 普通 LAN IP 的 HTTP 不是 localhost 安全上下文；保留菜单但解释限制，提供原生复制/粘贴入口。`DesktopRuntime.ts:sha256ArrayBuffer` 已有纯JS回退，不能误报上传全部不可用 |

## 3. 已退出的双入口、监听与来源

### 3.1 一个 Node、一个核心，两类 HTTP 入口

| 入口 | 监听与职责 | 来源与认证 |
| --- | --- | --- |
| 原扩展 | 仍为 `127.0.0.1:<extensionPort>`，旧默认17863；只挂原控制/核心路由 | 原精确Host、extension Origin/client头、Pair/Local凭据原样保持；仍禁profiles/guest |
| 新网页 | 默认 `0.0.0.0:<webPort>`，工程初值17864，可在本地 `config.json` 改端口/指定本机IPv4接口；托管 Desktop 静态页、`/api/local-web/v1` 和核心HTTP/WS | 接受回环与RFC1918 LAN客户端；Host限本机实际回环/私有接口IPv4及正确端口（回环可用localhost），不接受任意域名/通配Host。登录后才有业务权限 |

两个端口不能相同。开启双入口时必须都成功保留端口后再迁移数据库，任一失败释放全部本次资源，不留半服务或默默改端口。网页端口不提供扩展配对/撤销接口，扩展端口不提供网页账号接口；启动时和停止时均有统一状态与截止时间。

当用户指定单个私有接口而非通配/回环时，同一web端口额外保留`127.0.0.1`网页监听，确保初始化/恢复仍可从真实回环连接完成；仍使用同一静态页/账号/核心，失败原子释放，不额外开放管理API。

共享核心来源策略使用宿主绑定的 listener/socket 上下文分派，绝不信任客户端自报通道头，不通过重写 `Origin`/`Host`/`Authorization` 绕过已有保护。只创建一个核心与WS服务，分别挂到已授权 listener，以免翻倍全局限额或拆散任务事件。核心本地 `maxDesktopsPerSession=1` 继续生效。

网页HTTP写请求、登录/初始化及WS要求 `Origin` 精确等于该连接允许的网页origin；只读请求无Origin时仍核Host、实际listener、客户端网段与Fetch Metadata，跨站/opaque/null Origin拒绝。拒绝转发头，不开放跨源CORS；不支持反代头自动扩权。客户端/Host源校验不是身份认证，仍必需有效会话。网络接口变化后只接受实际有效接口，不自动信任其他主机或DNS名。

两个监听端口在所有本机地址上的控制端点都加入共享 SSH targetPolicy 保护，云元数据保护不变；不能借SSH目标去访问本程序登录/配对接口。不自动改系统防火墙；文档说明 LAN 连不通时由用户决定放行该端口，当前不执行系统操作。默认IPv4，额外地址族/反代需求另行明确，不声称0.0.0.0会自动支持IPv6。

### 3.2 配置与运行模式

宿主/打包显式支持 `extension`、`web`、`combined` 三种模式：原入口保持extension兼容；新增独立版使用web；combined同时提供两通道。缺扩展配置只能在显式web模式不读取它，extension/combined仍明确失败，不自动降级，最终全能力组合包仍需要真实扩展参数。

扩展公开参数继续唯一来自根 `config/desktop-local-public.json`，不能为web模式捏造网站origin/key。网页监听默认值由local-runtime配置模块维护，用户覆盖只从用户数据目录读取；无网站秘密、无远程网页传入任意URL。`info/status`显示实际模式、webPort与extensionPort；监听地址不作为可点击的 `0.0.0.0` URL，页面/托盘只给可访问的回环地址和实际LAN IP。

## 4. 已退出的本地账号、初始化与恢复

### 4.1 身份和存储

- 使用现有 `local_identity.sqlite` 新迁移维护 `web_accounts`：随机不可变accountId、规范用户名、密码散列、状态、管理员标记、凭据版本及时间。与配对表、网站用户库分开；业务档案/信任不复制到身份库。
- 核心owner为 `local-web:<accountId>`，与网站账号、访客和 `local:<pairingId>` 严格分域。同账号多设备共享后端档案/信任，各页面sid独立；不同账号不能枚举或操作他人资源。重置密码不变更accountId、不继承其他身份。
- 用户名工程校验为3–40个ASCII字母/数字/下划线/连字符，大小写统一；密码12–128字符，不裁剪。随机盐＋异步Node scrypt，保存算法/参数/盐/散列，验证用恒定时间比较；并发KDF最多2、有限等待队列，登录按来源与用户名限速，错误不区分用户名存在/密码错误。数据库失败返回503，不降级访客或空库。
- 不新增公开注册。首位管理员由本机操作者初始化；后续管理员可创建/禁用普通账号及重置密码，不能禁用最后一位可用管理员。只提供本地账号必要管理，不引入整站后台、邀请码、OIDC或云账号同步。

### 4.2 首次初始化与忘记密码

1. 启动时未有账号，只开放静态页面和脱敏状态；LAN页说明须先在服务主机初始化，不能让LAN第一位访问者抢占管理员。
2. 托盘新增“初始化/恢复本地账号”动作，经受信stdio生成128位随机、120秒、最多5次失败的单次授权码；不在HTTP信息、URL、命令行或日志暴露。新码使旧码失效。
3. 用户在服务主机的回环网页登录页输入该码，创建首位管理员及密码。接口同时核真实回环连接、Host/Origin和授权码，数据库事务提交才消费/返回成功。无默认账号密码，不自动登录Windows账号。
4. 已初始化时，恢复动作经原生确认后生成针对选定账号的重置授权码；回环页重置密码并撤销该账号全部网页登录/页面会话，不删除档案或信任。恢复码不能创建第二个管理员、修改其他账号或作为普通业务token。
5. 管理员的必要账号管理由独立版首页账号区按需进入：新增账号、禁用普通账号、重置密码；用户修改自己的密码须验证当前密码。敏感动作撤销受影响账号会话，明确提示将中断连接。密码/授权码提交后清输入，不记录到存储。

这是新增账号的准入闭环，不改变原托盘“配对浏览器/管理配对”动作。共享OS用户权限能控制本地程序和恢复码，不承诺抵御本机恶意程序。

初始化/恢复成功仅保留30秒内的非秘密回执，原码＋相同requestId＋完全相同载荷可重取成功结果，不重复写库；载荷冲突409、换requestId不能复用。只在内存保存带密钥的载荷摘要，新授权码或停机清除旧回执。

## 5. 已退出的网页登录会话

### 5.1 凭据和用途

| 凭据 | 范围/时限 | 用途与撤销 |
| --- | --- | --- |
| 网页登录cookie | 256位随机，服务端内存保留摘要；绝对12小时，绑定当前实例/boot及网页origin | `HttpOnly; SameSite=Strict; Path=/api/local-web/v1`，无Domain；因用户选择HTTP不能设Secure。只管理登录和签发页面session，不能直接操作核心 |
| CSRF值 | 登录态内存、由session查询返回，随登录变化 | 所有cookie认证写接口的自定义头；另核精确Origin/Host，不能用SameSite替代来源校验 |
| 页面token | `LocalWeb <256位随机串>`，只在页面内存，10分钟；sid为 `local-web-session:<随机值>` | 正常核心HTTP用此Authorization；每页独立，可在父登录有效时续期，核心reauthorize同步expiry。任何页面token都不能调用账号管理/扩展配对 |
| WS/下载票据 | 沿核心现有短时单次票据 | WS首帧认证、下载POST正文；不把任何秘密放query或路径 |

HTTP cookie在不同端口不能提供浏览器级隔离，因此扩展端口绝不消费网页登录cookie、两端口互不挂载对方认证API；不能把“不同端口”当作cookie安全边界。HTTP下cookie/token仍可被网络窃取；CSRF、HttpOnly或散列存储不能抵消此风险。

页面session由cookie＋CSRF＋clientInstanceId/requestId建立，幂等与载荷冲突规则沿原会话原则；创建/查询配置不创建desktop/SSH。每次浏览器document重新载入建立新页面sid，之前SSH不可恢复；同一账号最多4个活动页面session，达到上限明确提示，不淘汰不相关页面。续期协调器单飞、到期不可复活，不调用网站refreshToken，不重放密码/输入/写操作。

账号密码改变/禁用立即撤销该账号全部父登录和子session；退出当前浏览器登录撤销该cookie下全部页面。来自后端的撤销停止新动作、关闭HTTP/WS/SSH、失效票据；保存的档案/信任保留，草稿只读可复制。主动退出先走未保存/上传/系统任务守卫，取消则不退出；被动过期不能等用户保存后才撤销权限，也不能覆盖掉内存草稿。

同源标签页仅广播“身份已变化”非秘密事件，每页重新向后端核验，不以广播内容授权。换账号/login迟到回执与原冻结请求上下文原则相同；账号A的旧响应不能恢复到B。更换访问IP属于新origin，需要重新登录；不自动把cookie/token迁到另一地址。进程重启丢弃所有登录/session/票据，保留账号及档案/信任。

### 5.2 控制面API概要

前缀 `/api/local-web/v1`，统一 `{status,msg,data}`，所有身份/控制响应 `Cache-Control:no-store`，严格字段与有界JSON。以下是新增契约；核心已有业务字段不复制，实现/验证状态见计划。

| 方法/路径 | 输入与身份 | 成功含义/关键失败 |
| --- | --- | --- |
| GET `/info` | 无登录，来源已核验 | 脱敏产品/协议/模式、是否初始化、HTTP风险；不返回账号、token、授权码或路径 |
| POST `/bootstrap` | 回环＋初始化码、username/password、requestId | 201返回已创建账号公开信息；初始化后重放不创建新账号；失败无部分账号，授权码错误统一401 |
| POST `/login` | 精确Origin；username/password | 设置登录cookie，返回公开用户、expiresAt/CSRF；用户名不存在/密码错误同401，限速429，存储故障503 |
| GET `/session` | 登录cookie、同源读头 | 当前公开身份/expiry/CSRF；过期401，不以本地缓存用户当已登录 |
| POST `/logout` | cookie＋CSRF | 当前父登录及其全部页面已撤销、清cookie；已退出幂等成功，不改变其他设备登录 |
| POST `/sessions` | cookie＋CSRF；clientInstanceId/requestId | 201返回页面sessionId、token、ownerScope、expiresAt；同请求返回原session，冲突409、超限429 |
| POST `/sessions/:id/renew`；DELETE `/sessions/:id` | 原父登录＋CSRF，核该sid归属 | 只续期/关闭自己的页面；过期不恢复，跨账号或其他父登录拒绝 |
| POST `/password` | cookie＋CSRF；currentPassword/newPassword | 修改并撤销当前账号所有会话，要求重新登录；失败保留原凭据 |
| GET/POST `/accounts`；PATCH `/accounts/:id`；POST `/accounts/:id/password` | 管理员cookie、写操作CSRF；创建/状态/密码字段白名单 | 只返回公开账号、创建/禁用/重置结果；403非管理员、409最后管理员保护，不开放任意profile owner |
| POST `/recover` | 回环＋受信stdio定向重置码、newPassword/requestId | 只重置码绑定账号并撤销其会话；不能靠username指定另一对象 |

正常示例：`POST /login` 的body为 `{ "username": "operator", "password": "<用户输入>" }`，成功data为 `{ user:{id,username,isAdmin}, expiresAt, csrfToken }`，原始登录token只进Set-Cookie。`POST /sessions` 成功data为 `{sessionId,token,ownerScope,expiresAt}`，只交给独立版transport内存。401为 `{status:false,msg:"用户名或密码错误",data:{code:"LOCAL_WEB_LOGIN_FAILED"}}`，密码/令牌不回显。

## 6. 已退出的独立首页与档案入口

独立版只注册登录/初始化/恢复、首页和桌面工作区的命名懒路由，保留标题/进度与统一离开守卫；不导入站点侧栏、站点页签、站点导航、个人服务、MQTT或网站管理员页面。专用首页可有紧凑名称、主题和当前本地账号/退出入口，因为它没有站点页签代替页面身份；沿原卡片与六主题标尺，不新增视觉语言或宣传大屏。

首页最顶部常显简短 HTTP 风险提示：“局域网HTTP未加密，账号密码、SSH密码、会话及文件可能被窃听或篡改，请仅在你信任的网络使用。”另明确“SSH由运行本地程序的主机发起”，不误写成访问设备直连；HTTP限制只说明真实受影响能力，不隐藏远端功能。

保存按钮使用 **“此浏览器 / 本地账号”**，不继续叫“本地 / 云端”：

- 此浏览器：原非秘密参数保存能力，按 `instanceId＋本地accountId` 分区，再由浏览器origin隔离；无localStorage时当前页面可用并说明无法持久化。不得读取/迁移原网站guest/account分区，登录不自动上传。
- 本地账号：调用同一backend核心的profiles CRUD，以已认证的 `local-web:<accountId>` 为owner；同账号其他设备可读，不与扩展pair owner或网站账号共享。保存不依赖SSH桌面初始化，失败保留草稿。
- 名称选填、缺字段点击才高亮、原位编辑、跨目的地另存不删原、安全说明/rememberHostKey及指纹冲突确认保持；本地账号保存遵循后端已有严格字段校验，不谎称浏览器原始未校验值一定可保存到后端。
- `accountRequest` 不全局改成新后端；网站仍固定网站tServe。独立入口通过显式环境适配选择本地账号profile请求，禁止旧网站账号刷新逻辑介入。保存来源DTO如需扩展，使用可辨别目的地，不能把网站account和local-web account混为同一持久键。
- 选择入口后建立/复用当前页面session→核心desktop/WS→原指纹attempt→工作区SSH密码；后端档案可按原core profileId传入，此浏览器档案展开参数。无扩展检测/云回退控件；只有明确“返回配置”才回新首页，不跳原网站。

共享 Desktop Runtime/Store/APP 的入口环境只决定身份、存储与transport；冻结请求上下文继续包含通道/instance/owner/sid/desktop/connection/generation。编辑、图片/属性、上传队列及系统动作不得跨账号、document或实例复用。不得复制独立版 editor/files/system 实现来规避兼容问题。

下载沿原生同源POST单次票据流，不用Blob搬运大文件。网页来源策略只允许精确下载content路径作为不带自定义认证头的form例外，仍核Host/Origin/父会话与票据绑定的有效页面身份；不是开放整个前缀。普通浏览器无Chrome downloads最终落盘事件，继续区分 `sent-to-browser` 与用户文件已保存，不伪造完成状态。

菜单剪贴板在非安全上下文中明确提示限制，保留原生copy/paste事件和键盘路径；用户可手动粘贴，多行确认不变。UUID生成不得依赖HTTP LAN缺少的 `crypto.randomUUID`，使用可用安全随机字节构造；不能使用Math.random生成任何身份/票据。所有静态资源/字体/APP分包随包，不从CDN或网站动态取代码。

## 7. 已退出的网页构建与托盘要求

- 根 `build:frontend:desktop` 转发前端独立构建；产物只写 `workspace/frontend/dist-desktop/`，原 `dist/`、deploy与版本递增保持不变。独立构建不启动Vite/Node服务。
- 为独立产物生成封闭文件hash/依赖manifest、frontend与根工具revision/dirty、协议版本和许可通知；验收检查实际模块图，不只检查菜单可见性。禁止把网站路由及无关业务分包带入“Desktop-only”目录。
- web/combined装配必需显式Desktop静态产物输入，纳入原封闭清单、路径隔离与来源规则，随包 `web/`；extension模式无需该输入。Node只静态托管该目录，API未知路径不回index，拒绝隐藏/路径逃逸/用户数据和未列入产物的内容。
- 发布 `build-info` 增加能力模式、frontend revision/静态manifest hash/网页协议版本/端口；web模式的extension字段明确无，不伪造ID，combined必须含真实扩展配置。Windows launcher的包核验/required文件/READY协议按能力同步更新，不丢失原封闭检查。
- 托盘保留所有原动作；web/combined新增“打开本地Desktop”“局域网访问地址”“初始化/恢复本地账号”。只打开由已校验配置和实际接口构成的固定地址，不接受网页传任意URL。extension/combined仍有原“打开网站SSH网页”、配对与管理配对。
- 一次退出同时关闭两个入口、全部父/子会话和同一核心；主动确认仍说明所有连接/任务会中断。失败不能留下另一listener运行、另一个业务核心或未管理Node进程。
- 操作手册区分“本地Desktop账号登录”与“原网站＋扩展配对”，列出首次本机初始化、LAN地址/防火墙人工准备、HTTP风险、登录到期/密码恢复、浏览器限制、备份权限与升级保留数据；不自动进行部署、服务启动、安装、备份或实机操作。

实现入口：local-runtime的`scripts/build-runtime.cjs:inspectWebInput/buildRuntime`核静态来源并封闭复制，`scripts/assemble-win.cjs`在Windows装配前复核；`launcher/main_windows.go:inspectPackage`、`protocol.go:runtimeStatus.valid/localWebAddress`及`web_windows.go:webTray`负责按模式验包、READY及网页/恢复菜单。构建与使用步骤唯一见[发布说明](../../../../workspace/local-runtime/release/README.md)，Go源码尚未编译/执行，不能据此认定Windows可用。

## 8. 当前处理路线

不再执行旧LC03账号/LC05独立首页/LC06静态包路线；转按[08第12节](08-direct-connection.md#12-实施顺序与停止条件)与计划入口当前授权实施映射/去网页。实施时迁走仍有用的共享入口说明，完成依赖撤下/引用迁移后删除本核对资料，不为它另建历史档案。当前没有产品源码移除、平台实测或最终验收结果。
