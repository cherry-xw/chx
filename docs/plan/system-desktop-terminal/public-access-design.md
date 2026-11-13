# 公开访问与SSH凭据保存设计

**文档创建时间：** 2026-11-07T22:47:25+08:00

> 性质：P-04方案依据及未实施的中转候选，不是接口权威。第5/6节的“只准公网/整IP封禁”是旧基线，已被P-05用户确认取代，不再作为执行规则：现行要求见[需求基线](../../desktop/requirements.md#公开化改版要求)和[端点保护契约](../../desktop/architecture.md#公网运行边界)。已有内网/隧道路由可用，不新增插件、Relay或连接器；发布、验证和授权唯一见[总任务](README.md)。

用户后续要求绕过慢公网、最大限度复用当前桌面，新增[本地连接与浏览器扩展调研](local-connection-research.md)作为当前 P-15 候选比较入口。此处中转资料仅保留历史比较价值，不代表已批准或实现插件/本地运行方案。

## 1. 问题与改版前核对快照

调查时主要未知是“访客如何安全拥有连接、保存哪些信息、网关能连接哪些网络”。下表为修改前证据快照，行号不是当前实现定位；现行契约及代码入口见[模块导航](../../desktop/README.md)。不能仅增加菜单或删除登录守卫。

| 链路 | 当前代码证据 | 对改版的影响 |
| --- | --- | --- |
| 左侧入口 | [`nav.ts`](../../../workspace/frontend/src/stores/nav.ts)的`navOrigin`，L25–38；[`nav-icons.ts`](../../../workspace/frontend/src/components/layer/nav-icons.ts)的`navIcons`，L2–28 | 尚无desktop节点；应独立于个人服务，不只增加服务目录卡片 |
| 路由和退出 | [`services-session.ts`](../../../workspace/frontend/src/router/services-session.ts)的`servicesSessionGuard`，L7–32；[`desktop/index.vue`](../../../workspace/frontend/src/pages/desktop/index.vue)的挂载/Token清理监听，L36–45 | 现有桌面强制站点登录，退出即回登录；访客须有独立且明确的生命周期 |
| 服务端身份 | [`desktop/app.js`](../../../workspace/backend/desktop/app.js)的`requireSiteAuth`及创建桌面，L153–217；[`introspectClient.js`](../../../workspace/backend/desktop/auth/introspectClient.js)的`introspect`，L4–7、L69–105 | HTTP、WS与资源所有权均依赖站点userId/sid，不能仅取消前端守卫 |
| 档案 | [`desktopRepo.js`](../../../workspace/backend/desktop/db/desktopRepo.js)的`toProfileDto`/档案SQL，L3–13、L64–89 | 已按站点用户云存host/port/username等，未存密码；改版须兼容既有档案，不删除或自动改归属 |
| 凭据与目标 | [`connectionManager.js`](../../../workspace/backend/desktop/ssh/connectionManager.js)的`resolveAndValidateTarget`，L315–337；`authenticateAttempt`/认证回调，L617–687 | 密码在网关内存参与认证；现有目标为管理员准入，不是公共出站策略 |

这是跨前后端安全边界变更，不是原先的小型导航修正；初评文件5+依赖5+需求3+技术4+业务4＝21/25，应先完成设计再拆实施任务。该评分不代表用户已选择任何候选方案。

## 2. 已确认方向与尚待细化的产品行为

用户已接受保存方向，要求正文已迁入[需求基线](../../desktop/requirements.md#公开化改版要求)，本稿不再作为其第二份定义。网站身份不赋予目标SSH权限，独立桌面路由及先连接后展示目标首页的未受影响流程保持不变。

公网简案已获确认并迁入[连接规格](../../desktop/connection-terminal.md)和[身份契约](../../auth/desktop-sessions.md#公网访客身份)，不再将默认值/信任范围列为未决。Terminal输出、文件正文及草稿的非持久化边界见[架构](../../desktop/architecture.md#4-持久化与恢复)，配置同步不扩大该范围。

host与用户名不是认证秘密，但属于隐私/资产信息；提供清除本机记录、删除云端档案和共享设备提示。云端档案仍需严格账号隔离、受限数据库访问及日志脱敏；不称“没有密码就无需保护”。

## 3. 密码保存的已选方向与候选比较

| 方案 | 收益 | 代价和保证边界 | 建议 |
| --- | --- | --- | --- |
| 不持久保存SSH密码 | 改动最小；避免形成凭据库及密钥恢复负担 | 每次新认证重新输入；连接时网关仍会短暂接触密码 | 用户已确认选用；要求由需求基线维护 |
| 本地加密保险箱 | 可在同设备复用；独立主口令可降低浏览器档案离线泄露风险 | 需可靠KDF、认证加密、独立主口令与锁定机制；不能把解密密钥与密文同存当作隔离；解锁时XSS仍可窃取或调用凭据 | 只有确需保存密码时单独设计 |
| 云端加密保险箱 | 跨设备复用密码 | 服务端可解密方案仍信任运营方；客户端加密方案需独立解锁及恢复设计，遗忘主口令可能无法恢复；两者都不消除连接时网关读取密码的事实 | 不作为公开化的附带功能 |

如果以后选择保险箱，应使用成熟KDF/加密实现，例如经参数核验的KDF配合AES-GCM及独立随机数，不自行设计加密算法、写死前端密钥或以Base64充当保护。SSH密码不能像网站密码一样只保存哈希后继续完成原密码认证；网站身份认证与SSH凭据保管分开。

“只记住本机配置”“不持久保存密码”“服务器从未接触密码”是不同保证。当前链路为浏览器经HTTPS/WSS访问网关，再由网关使用SSH连接目标；网关能在运行时接触认证密码、终端和文件数据。必须清楚告知用户，不宣称浏览器直连、零知识或对运营方端到端保密。仅数据库加密不能提供这些保证。

## 4. 访客会话与登录切换（早期候选，已收敛）

本节保留早期比较依据，**Cookie候选未采用**；正式使用仅内存显式Guest认证头，期限/清理及切换以[身份契约](../../auth/desktop-sessions.md#公网访客身份)为准。以下不是并存实施规则。

1. 不要求注册，但由服务器创建有期限的不可猜测访客会话；建议使用独立的`HttpOnly; Secure; SameSite` Cookie及服务端会话验证，不能用IP、浏览器传入userId或固定“guest”用户作为资源所有者。
2. 区分访客主体与账号主体；每个desktop/attempt/connection/PTY/传输/任务仍核对所属主体、会话和桌面实例。WS保持同源校验、一次性票据及定期会话检查；HTTP补齐CSRF防护，不能把SameSite当唯一防护。
3. 服务器强制到期和资源回收；正常关闭尽力释放，崩溃或断网依赖心跳清理，不能承诺浏览器一关就收到通知。具体期限和长任务行为须在终版确定，不直接复用站点JWT期限。
4. 登录不自动把访客活跃SSH或任务转成账号资源；可以显式复制非秘密档案。账号退出/切换时关闭其账号绑定连接，不把失效账号连接静默降级成访客继续使用。迁移时保留现有账号档案及指纹记录。
5. 本地档案区分访客、本账号及云端缓存；退出后不把上个账号缓存显示给下一个账号。任务所需的最少恢复/限流元数据仍可能保留在服务器，不能把“不保存密码”描述成“服务器不保留任何数据”。保留时间、删除和未解决网络checkpoint互斥须另行明确，不随访客会话到期直接丢弃恢复证据。

## 5. 公共SSH网关边界与内网后续考量

建议首期只接受合法公网目标，支持域名/IP和自定义SSH端口；使用应用和网络两层出站限制，拒绝本机、私网、链路本地、云元数据、保留地址及服务自身基础设施目标，覆盖IPv4/IPv6和映射形式。域名解析后的每个候选连接地址、重试和实际socket目的地址都需验证并固定，不能用一个`SSH_ALLOWED_TARGETS=*`代替。

仅阻止内网不能防止公网扫描和SSH密码猜测；当前工程限流初值及双层边界已迁入[公网运行边界](../../desktop/architecture.md#公网运行边界)。必要时再评估人机验证、封禁与滥用处置，不把工程初值当作压测结论，也不把“知道SSH密码”当作允许任何出站探测的证明。

公共出站worker宜隔离到不能访问站点私网/秘密的网络环境；当前普通OS用户隔离不等同于网络隔离。与控制面通信仅保留固定必要链路，不能通过公开目标输入访问内部认证接口。

用户浏览器中的`192.168.x.x`是其局域网地址，但当前发起SSH的是云端网关，云端并不能因此访问用户局域网；直接放开私网还可能连接到服务器自己的网络。若需要家庭/公司内网，应另选用户自托管网关或受控连接器/VPN方案，不能当作公共网关的一次白名单放宽，也不擅自给生产服务器建立隧道。

### 内网SSH的条件与候选方式（未选定）

内网不受SSH协议本身禁止，必要条件是**实际发起SSH的节点到目标TCP端口有可用路由、回程及防火墙许可**，并具备现有连接实现支持的认证方式与主机指纹确认。当前实现是网关发起SSH；用户浏览器与目标同在Wi-Fi内，或仅在用户电脑上开启VPN，都不会自动给云端网关增加路由。当前认证仅支持password，内网不会自动补齐密钥或交互式认证能力；PTY/SFTP及系统helper仍按原模块分别检测。

| 方式 | 用户/管理员需准备 | 对本项目的影响与限制 |
| --- | --- | --- |
| 内网自托管桌面网关 | 内网电脑、NAS或目标机运行网关；浏览器可访问该网关的页面，网关可访问目标SSH；管理员授权相应目标 | 页面与网关宜同源部署；可将SSH及数据处理留在用户网络。当前仍依赖站点内部鉴权，不是拷贝桌面进程就能独立使用，需设计自托管身份/配置边界。直接从公共HTTPS页面访问用户本地HTTP/WS网关另有浏览器跨源、安全上下文与本地网络访问限制，不能承诺只填网关地址即可 |
| 内网主动连接的受控连接器 | 在目标机或能访问目标的内网设备上运行组件，允许其主动建立到指定云入口的加密连接；使用期间该组件在线 | 通常可避免入站端口映射，仍受单位出站策略限制；需新增配对/撤销、主体与连接器绑定、指定目标授权和超时清理，防止变成公用内网代理。若只是转发SSH字节、SSH仍由云端终止，云端仍会接触密码和应用数据；具体连接器/协议未选型或验证 |
| 网关与用户网络之间的受控VPN/隧道 | 管理员在网关侧和内网目标或路由节点配置连通、路由及ACL；仅用户电脑加入VPN不够 | 适合固定受管环境；公开多用户服务还需逐用户/连接器网络隔离、处理重叠私网地址，不能把所有用户私网并入站点进程。既有VPN/隧道不等于本应用已支持其生命周期和隔离 |

已有公网跳板机可作为上述隧道的一种路径，但本应用当前没有跳板机配置/认证界面；OpenSSH命令行支持不代表本项目已接入。路由器端口映射或允许公网IPv6访问也能提供可达性，但此时暴露的是公网SSH入口，需管理员授权、防火墙及账户防护；运营商NAT等环境不保证能做端口映射，不作为默认建议。

若用户不愿部署组件、没有网关可用的VPN/跳板/隧道，也不提供公网可达入口，普通网页无法凭空访问纯内网SSH。建议先确认使用场景：仅同一局域网内使用，还是仍从本站访问家庭/公司内网；前者优先评估自托管，后者优先评估受控主动连接器。两者都是未批准的方案建议，不以解释条件作为安装、连接或上线授权。

### 参考项目已有中转的核对（尚未决定复用）

用户指定的本地参考目录为`/home/chery/dev/cheryClaw`，该仓库当前正式名为cheryNyxus。按其文档路由只读核对当前工作树，HEAD为`79729735ddd907585ebb73c64b134e9ed1833569`，`apps/relay/src/rathole.ts`有未提交改动，未覆盖；下列是当前源码证据，不代表本站具备这些功能或参考项目当前生产已验收。

下表路径均相对上述外部参考目录，是该工作树的调查引用，不是本项目的受管文档或运行依赖；不建立越出项目边界的本地Markdown链接。

| 核对项 | 参考项目源码与权威说明 | 结论与本站影响 |
| --- | --- | --- |
| 是否已有主动中转 | `docs/shared/protocol/relay.md`；`apps/relay/src/client.ts`的`RelayBackendClient.start/connect/accept/handleClose`，L101–107、L142–155、L234–312 | 已有设备主动连接Relay、动态启动rathole client、隧道ready、心跳及退避重连，不是仅有设想 |
| 是否真正接入后端生命周期 | `apps/backend/src/service/relayLifecycle.ts`的`startBackendRelay`，L9–24；`apps/backend/src/service/index.ts`的ready/stopIngress，L297–306 | Backend读取独立配置并拥有客户端启停，不要求浏览器直接访问内网，也不由Manager启动隧道副本 |
| Relay能否独立运行 | `apps/relay/package.json`的`engines/scripts/dependencies`，L6–16；`apps/relay/src/index.ts`的`main`，L15–29；`docs/guides/relay-deployment.md`，L5–11 | 已是独立应用入口，不必随AI Backend一起启动；依赖共享protocol包、部署配置及外管rathole server，不是单文件即拷即用。其运行约束为Node24，与本站Node22不同，若复用需保留独立运行环境或另行评估移植，不擅自升级本站 |
| 转发的具体内容 | `apps/relay/src/rathole.ts`的`assertPrivateRatholeServices/servicesFromAccepted`，L20–33、L116–149；`apps/relay/src/server.ts`的HTTP/WS入口，L127–155、L321–355 | 固定HTTP与WS双服务，两端私有映射限制loopback，禁止Manager端口；HTTP限其`/api/*`业务，WS固定`/ws`并校验业务票据，不是用户任意填内网IP/22端口的通用TCP代理 |
| 设备身份、隔离及就绪证明 | `apps/relay/src/client.ts`的`answerChallenge`，L206–231；`apps/relay/src/identityStore.ts`的`claim`，L47–77；`apps/relay/src/ratholeLeaseManager.ts`的`add/remove`，L46–73；`apps/relay/src/server.ts`的tunnel.applied处理，L474–489 | 有设备Ed25519签名/指纹绑定、分设备租约、保留其他租约的完整配置及带认证探测；不能从端口能连或WS 101推导业务ready。隧道加密校验见`apps/relay/src/encryptedTransport.ts`的`validateEncryptedTransport` |
| SSH在哪一侧发起 | `apps/backend/src/service/terminal/manager.ts`的`createTerminal`，L118–129、L185–202 | 由运行Backend的机器调用ssh2连接目标；Backend若部署在用户内网且能到达目标，可组成“浏览器→Relay→rathole→内网Backend→SSH”的结构，但本轮未验证该完整终端往返 |
| 已有验证入口及限制 | `apps/backend/test/protocol-completeness/scenarios/relayRatholeLan.test.ts`，L21–89；`docs/shared/architecture/authentication-flows.md`，L37 | 有真实rathole双Backend的HTTP/WS、撤销、重连及另一设备保持可用的LAN测试代码；未设置`LOGIN_RATHOLE_BINARY`时跳过。文档记录既往LAN验证，本轮没有运行或启动服务，不能声称生产TLS、浏览器、Pocket或本站SSH路径通过 |

因此应优先比较复用其主动隧道、设备身份与生命周期设计，而非从零再造同类中转；不表示需要用户安装整个AI后端。与其结构接近的候选是“本站浏览器→桌面Relay→主动隧道→用户内网桌面网关→指定SSH目标”，这属于待确认方案。若选择云端仍发起SSH，则需另定受限SSH字节通道，不能绕开现有双HTTP/WS服务限制，把22端口冒充HTTP服务。

复用前仍需确定：访客如何与自己的连接器安全配对/撤销、连接器允许哪些目标；本站桌面`/api/desktop/*`与`/api/desktop/ws`和现有sid/票据如何适配；跨网关档案/指纹/任务的owner，以及文件大流/超时和恢复语义。不照搬其Backend业务密码、Pocket登录或首次自动SSH信任来改变本站已确认要求。中转处理HTTP/WS时仍能接触应用数据，不因隧道加密就宣称零知识。

参考仓库的`docs/relay/README.md`仍有旧会话秘密及“不实现Pocket”的过时说明，与当前协议、部署指南和`server.ts`不一致；本轮按现行协议与源码判断，未修改参考仓库，也不据此使用过时部署参数。

### 浏览器扩展与独立中转的取舍（建议，未确认）

用户进一步比较“浏览器插件”与“参考项目中转独立运行”。这两者并非同一层面的替代：中转负责公共入口，内网仍需主动连接器/已有受控通道；扩展提供浏览器侧能力，不能据此假设云端自动获得用户私网路由。比较目标是保留本站公开网页入口、既有Terminal/SFTP/系统控制和已确认保存策略，尽量减少普通访问者的安装负担。

| 方案 | 用户与部署条件 | 具体收益 | 代价与适用限制 |
| --- | --- | --- | --- |
| 仅普通浏览器扩展 | 安装扩展并授权网络/页面访问；若要连接已有HTTP/WS桥接，还需该桥接可用 | 可增加浏览器侧集成 | 不能将扩展权限等同标准SSH任意TCP能力，也不能凭空穿透NAT；尚无本项目已核验的纯扩展直连实现，不作为免组件承诺 |
| 扩展加本机辅助程序 | 安装扩展及独立原生程序，使用Native Messaging或受保护本地接口；运行它的电脑能访问目标 | 可以在本机发起SSH，设计得当可让终端/文件主流量不经公共Relay | 安装、权限、不同浏览器/系统及消息/文件传输适配均需维护；本机可达性仍是前提，不能自然获得人在外部时的家庭内网访问。适合固定桌面端和明确的本地直连需求，不优先作为所有访客的必装前提 |
| 独立Relay加内网轻量网关 | 部署公共Relay及其隧道服务；目标或能访问目标的内网设备运行轻量网关/连接器并主动接入，使用期间保持在线 | 浏览器无需扩展，可复用已核对的HTTP/WS、设备身份、隧道与生命周期设计，适合从不同设备通过本站访问 | 平台承担中转带宽、运行和防滥用成本，用户仍需一次内网侧准备；终端/文件应用数据可被Relay运行时接触，不能宣称对运营方保密。本站访客配对、API/WS与权限尚需适配 |

当前建议是保持普通网页为使用入口，优先评估独立Relay与可选内网连接器，不把扩展列为必装条件；公网目标不因此强制安装内网组件。只要内网组件具有可达路径，一台可服务其获准访问的多台SSH目标，不要求每台目标都安装；目标授权与隔离仍须终版明确。若主要目标变为“仅同一电脑/局域网内使用，且主流量不能经过公共中转”，应优先比较本地自托管网关，必要时才增加扩展集成，而不是为省掉Relay反而维护一整套扩展与本机程序。

复用参考项目模块、共享同一线上Relay实例、独立部署一份桌面Relay是不同决定；当前只证明独立入口已存在，尚未选择共用实例、接口扩展或部署方式。此处“独立运行”的架构建议不是用户要求立即启动服务。

## 6. 本轮公网版简案与开工核对

用户已明确“先只做一个简单的设计和考量，当前只实现公网的版本即可”，并要求立即完成和部署。内网中转、插件和连接器不阻塞本轮，也不产生参考项目修改/启动授权；上方比较仅保留为以后选择依据。保存策略不重问，不新增凭据保险箱，不升级本站Node22。

采用现有“浏览器→独立桌面进程→公网SSH”链路，不增加Relay。用户已选择“按公网简案实施并上线”，以下确认项已迁入权威契约并实施，进度以总任务为准：

| 环节 | 最小完整设计 | 现有入口与验证影响 |
| --- | --- | --- |
| 可发现与访客准入 | 一级SSH桌面导航；解除桌面专属站点登录前提，个人服务守卫保持；初始化可重试、失败明确提示 | `nav.ts`的`navOrigin`、`services-session.ts`的`servicesSessionGuard`、桌面页挂载及退出监听 |
| 访客资源隔离 | 服务端签发随机、不透明、有期限的访客凭证，浏览器仅内存持有，通过显式认证头传递，不放URL或持久存储；访客与账号命名空间分离。继续逐层检查owner、session、desktop；WS一次性票据、下载票据与周期核验同样覆盖访客 | `desktop/app.js`的鉴权、`introspectClient`适配、`connectionManager`的owner及WS票据、`wsServer`及`fileService.streamDownloadContent`；两个访客、伪造owner、过期、重启及票据重放回归 |
| 生命周期 | 访客有效期工程初值8小时，到期关闭连接并提示重新连接，不自动延长或继承旧资源；页面刷新创建新实例，断网按既有心跳清理。账号模式保持sid撤销；登录/换账号不自动认领访客活跃连接，失效账号不偷偷降级访客 | `DesktopRuntime`续期分支、store及页面Token监听；访客到期不得清掉无关网站账号，退出/迟到响应不得恢复旧连接 |
| 连接档案与信任 | 新连接默认仅本次使用；本机保存及账号同步均显式选择，不默认上传。本机档案按访客/账号分区；云端接口仍须站点鉴权，保留旧数据。访客主机信任限本次会话内存，首次确认和变化阻断保持；账号既有信任保留 | `DesktopConnectionPanel`、desktop store、档案持久化适配、`desktopRepo`；存储失败保留本次可用并明确未保存；密码仅内存 |
| 公网目标和滥用防护 | 公网模式独立于旧管理员白名单：拒绝特殊IPv4/IPv6及映射/过渡地址、全部本机接口和站点基础设施；检查全部DNS结果并固定已验证地址，核对实际socket。访客创建、建连和认证按可信来源/主体/目标/全局限流，连接尝试也占并发额度，不能通过换访客绕过来源限制 | `config`、`resolveAndValidateTarget`及建连/认证入口；新增地址绕过、并发竞争和限流回归。限额是保守工程初值，不宣称已压测容量 |
| 运行与发布 | 仅桌面运行身份增加必要的出站边界，保留固定认证/DNS通信，不改全站入站防火墙；先核对生产支持，隔离不成立不得用通配放行上线。两端测试/构建通过后使用原npm deploy命令；显式重启独立桌面服务并核对HTTP/WSS、拒绝路径及产物 | 现有deploy不重启桌面；沿部署指南，不新建备份、不初始化数据库、不轮换密钥、不访问真实SSH目标或执行设备动作 |

保持自由窗口、Terminal、文件/传输/编辑及已有系统APP、单活跃目标、指纹确认、不自动sudo、文件unknown不自动重试等未受影响决定。真实Ubuntu及浏览器验收继续保留P-01/P-02，不用本次自动测试或部署成功宣称已经通过。

必要验证至少覆盖：两个访客隔离及伪造owner、WS/HTTP会话过期与CSRF、登录/退出不串访客和账号、旧档案无丢失、本机与云端删除/同步失败、持久存储/日志无密码、指纹变化阻断、DNS及IPv4/IPv6出站绕过、网关隔离和滥用限流；真实公网SSH、浏览器及有进行中任务的清理须在获授权环境验证。旧版本129项回归不能替代这些新增证据。

## 7. 原始依据

2026-11-07查阅并对照当前实现；资料是设计依据，不证明本项目已经实现相应防护：

- [OWASP HTML5 Security：Storage APIs](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html#storage-apis)：localStorage/IndexedDB不提供秘密隔离，同源XSS可读写；加密与密钥管理须按威胁模型设计。
- [OWASP Cryptographic Storage](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)：优先减少敏感数据保存，认证加密与密钥分离不等于应用被攻陷后仍保密。
- [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)：匿名会话同样需要不可猜测标识、服务端到期及资源授权；HttpOnly只限制脚本读取Cookie，不阻止XSS发起已授权操作。
- [OWASP SSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)：SSRF不限HTTP；任意外部目标与固定白名单是不同场景，需校验解析结果、连接时地址和网络层边界。
- [OpenSSH `ssh(1)`：远端转发](https://man.openbsd.org/ssh.1#R)、[跳板机](https://man.openbsd.org/ssh.1#J)及[VPN示例](https://man.openbsd.org/ssh.1#SSH-BASED_VIRTUAL_PRIVATE_NETWORKS)：本轮读取官方当前手册，证实由内网侧建立反向转发及配置路由的通用方式；仅作为候选原理依据，不是本项目已具备跳板/连接器/VPN支持的证明，不照抄OpenBSD配置到Ubuntu或生产环境。
- [MDN WebExtensions Native Messaging](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging)：本轮读取原文，扩展通过明确授权与用户机器上另行安装的原生程序通信，浏览器不负责安装/管理该原生程序；Firefox与Chrome的host配置/安装位置有差异。Chrome Native Messaging、Direct Sockets及旧Chrome Apps TCP页面本轮读取超时，不以搜索摘要承诺普通扩展或本站具备Direct Sockets能力。
