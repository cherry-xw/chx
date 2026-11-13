# IoT MQTT 设计复核与优化建议

> 性质：2026-11-05 设计自查；调查事实与候选建议，不是实施授权或独立评审。范围和当前状态以[任务入口](README.md)为准。

## 结论

架构方向可保留：ESP8266 RTOS SDK、嵌入式 aedes、SQLite、配对码、Web 短时票据、TLS/WSS 双通道。现有设计尚不能直接实施，主要缺口在身份恢复、首次可信校时、长连接权限、控制入口与可靠性语义。优先补齐这些契约，比引入更多组件更有价值。

方法：沿“配对 → 激活 → 持久化 → 连接 → 控制 → 结果 → 断线/重启恢复”推演反例，再查调用方和官方源码。未运行产品测试、硬件实验或线上验证。外部材料固定版本用于能力核对，不代表已选定产品依赖版本。

## 证据入口

本地证据均为当前工作区；外部资料查阅日期为 2026-11-05。

| 编号 | 来源与关键符号 | 可支持的结论及边界 |
| --- | --- | --- |
| E1 | [后端入口](../../../workspace/backend/bin/www)：`http.createServer`；[应用工厂](../../../workspace/backend/app.js)：`createApp` | 当前是 HTTP listener，未嵌入 MQTT；共享“现有 HTTPS server”不是当前事实 |
| E2 | [用户路由](../../../workspace/backend/routes/users.js)：`requireAuth`、`/logout`；[Token 服务](../../../workspace/backend/utils/token.js)：`issueAccessToken`、`issueTokenPair` | 现有用户状态检查可复用，但鉴权函数封装在用户路由内部；Access Token 无稳定会话 ID，Refresh Token 以 jti 轮换，不能直接宣称已有 MQTT 会话撤销关联 |
| E3 | [SQLite](../../../workspace/backend/db/sqlite.js)：`initSchema`、`createDatabase`；[认证仓储](../../../workspace/backend/db/authRepo.js)：`consumeInviteCodeStmt`、注册事务 | 有迁移、事务、外键和 WAL 基础，可参考一次消费模式；不是 IoT 数据模型已存在 |
| E4 | [连接会话](../../../workspace/frontend/src/pages/main/mqtt/useMqttSession.ts)：`connect`、`disconnect`；[连接表单](../../../workspace/frontend/src/pages/main/mqtt/connect.vue)：`loadDevices`、`submit`；[设备 API](../../../workspace/frontend/src/api/devices.ts) | 使用固定 `chx_${config.clientId}`、2 秒自动重连、静态密码；表单禁选 type=device，仍按旧客户端身份设计 |
| E5 | [构建](../../../workspace/backend/scripts/build.js)：`RUNTIME_DIRS`；[PM2](../../../workspace/backend/ecosystem.config.js)：`watch`；[后端 package.json](../../../workspace/backend/package.json)：`scripts.test` | 构建/监听目录为显式名单；test 只运行 auth.test.js，新增 IoT 测试不会自动接入 |
| E6 | [aedes 0.51.3 API](https://unpkg.com/aedes@0.51.3/docs/Aedes.md)：`authenticate`、`authorizePublish`、`authorizeSubscribe`、`authorizeForward`、`publish` | 鉴权为 callback API，可内部异步但不能假定返回 Promise 即可；默认内存持久化；内部 publish 绕过发布 ACL；forward 可复核投递权限；不代表锁定使用此版本 |
| E7 | [MQTT.js 5.16.0 README](https://unpkg.com/mqtt@5.16.0/README.md)：reconnection、`transformWsUrl`、`publish` | transformWsUrl 不支持 Promise；publish 完成回调反映 QoS 流程，不表示设备业务执行完成 |
| E8 | [ESP8266 RTOS SDK v3.4 Kconfig](https://cdn.jsdelivr.net/gh/espressif/ESP8266_RTOS_SDK@v3.4/components/mbedtls/Kconfig)：`MBEDTLS_HAVE_TIME_DATE`、TLS fragment 配置；[esp_config.h](https://cdn.jsdelivr.net/gh/espressif/ESP8266_RTOS_SDK@v3.4/components/mbedtls/port/include/mbedtls/esp_config.h) | 此版本证书日期检查默认关闭；是编译选项，不是单连接 boot 特例。默认非对称 TLS 收/发缓冲为 16384/4096 字节，不能据此推算完整峰值内存 |
| E9 | [v3.4 esp_tls_mbedtls.c](https://cdn.jsdelivr.net/gh/espressif/ESP8266_RTOS_SDK@v3.4/components/esp-tls/esp_tls_mbedtls.c)、[esp_tls.h](https://cdn.jsdelivr.net/gh/espressif/ESP8266_RTOS_SDK@v3.4/components/esp-tls/esp_tls.h)；[MQTT TLS 示例](https://cdn.jsdelivr.net/gh/espressif/ESP8266_RTOS_SDK@v3.4/examples/protocols/mqtt/ssl/main/app_main.c) | TLS 路径可校验 CA/主机名；缺少认证配置的路径会使用 VERIFY_NONE，不能只检查 URI 是否 mqtts。错误事件区分 TLS 错误和连接拒绝。公钥固定/逐连接日期策略未被现有高层配置证明，需适配核实 |
| E10 | [v3.4 OTA API](https://cdn.jsdelivr.net/gh/espressif/ESP8266_RTOS_SDK@v3.4/components/app_update/include/esp_ota_ops.h)、[HTTPS OTA 实现](https://cdn.jsdelivr.net/gh/espressif/ESP8266_RTOS_SDK@v3.4/components/esp_https_ota/src/esp_https_ota.c) | 支持流式更新和启动分区切换；该头文件没有小智所用 mark_app_valid_cancel_rollback 等接口，不能直接照搬 ESP32 自动回滚 |

小智参考代码位于外部工作区 `/home/chery/dev/esp32-s3-0.85-ai/main/ota.cc`：`CheckVersion` 在 HTTP 成功后读取 server_time，并不证明冷启动前已有可信时间；其时区偏移写入系统时间的做法不宜复制，协议时间应统一 UTC。其代码不能代替目标 ESP8266 SDK 的能力证据。

## 审核问题与候选

确认进展以[任务入口的决定表](README.md#3-已确认决定用户确认)为准。首轮已选择 R5 的候选 A，确认 R6 的离线规则及 R2/R10 的加密边界（D6–D9）；下文其他候选不因首轮回答自动获批。

R1–R7 是会影响基础协议正确性的开工前问题；R8–R12 是同样需要纳入终版的状态、资源和交付边界。候选数值与字段仅表达设计意图，未经确认不作为现行契约。处理责任：执行者补设计和技术证据，wan 决定影响使用行为与部署的取舍；T0 统一跟进。

### R1 设备身份与凭据下发没有闭环

**发现：** boot 正文要求 X-Device-Secret，但激活协议未生成或返回该字段，接口表又只写 X-Device-Id。MAC/device_id 是标识，不是身份凭证。服务端只保存 bcrypt 摘要时，不能在每次 boot 恢复原 mqtt_password 明文。“改密后自动 boot 恢复”也必须依赖另一份仍有效的身份凭据，不能循环使用已失效密码。

**建议候选：** 首版采用每设备独立高熵随机 device_secret，供 HTTPS 设备接口和 MQTT 身份校验，boot 只下发连接参数、UTC 时间及固件信息，不重复下发已有密码。随机凭据只存摘要，可用 SHA-256；人类密码的慢哈希策略不必复制到足够高熵的机器密钥。若确有独立撤销 MQTT 密钥的需要，再明确长期设备身份与 MQTT 凭据两层体系，以及轮换确认、旧密钥宽限、断电恢复和吊销语义。

**影响与解决判据：** 关联 D3/T1/T2/T5/T6；必须回答凭据由谁生成、如何首存、boot 如何验证、密钥丢失如何重新配对。明确正常轮换与被盗吊销不同；被吊销设备不得通过 boot 自动获得新凭据。NVS 持久化不等于密钥具备防物理读取能力。

### R2 激活必须覆盖响应丢失和并发消费

**反例：** 服务端消费配对码并生成密码后，响应丢失或设备写 NVS 前断电；重试被“已消费/已绑定”拒绝，设备却没有任何恢复凭据。

**建议候选：** 设备先使用目标 SDK 的密码学随机源生成 device_secret 和 activation_id，提交前持久化；通过已验证的 TLS 上传。服务端在同一事务内校验有效码、唯一硬件标识、绑定记录、密钥摘要和消费状态。同一请求只有在证明持有相同密钥时才能恢复结果，不能仅凭同一 MAC 返回密钥。响应丢失后可使用预存身份调用 boot 找回绑定结果；若服务端事务未提交，则继续原激活请求。

Web 提前创建的管理记录 ID 与 MAC 硬件标识分开，pairing_code 绑定 pending 记录和 owner；设备不能在请求中自行指定 owner。保留前端命名流程。配对码重发原子作废旧码；保存摘要、限制尝试并结合 IP/码/设备维度节流，不能只按共享 NAT 出口 IP 决定所有用户是否可激活。

**配网边界：** 配网页由设备通过已验证 TLS 请求云端，不能把站点用户 Token 交给设备；定义临时 AP 密码、物理进入方式、关闭条件与失败重试。局域网配网 HTTP 是否允许必须与“不能明文”的范围明确；若连本地 AP 也要求 TLS，需要单独解决浏览器信任与资源成本，不能偷偷例外。普通网络故障不应自动开放无需物理授权的重新绑定。

**解决判据：** 响应丢失、NVS 写失败、重复点击、两个设备争抢一码、码过期/作废均有唯一确定结果；配对码表示拥有者授予绑定权，不宣称证明硬件真伪。

### R3 TLS 首次可信校时存在循环，SDK 默认还可能掩盖问题

**发现：** 正常证书日期校验依赖有效时间；HTTPS boot 返回 server_time 发生在握手之后。E8 中 v3.4 默认关闭日期检查，可能让实验“连得上”但没有满足完整校验。编译关闭后，校时不会自动重新开启日期检查。

**建议：** 固定 SDK/子模块/工具链，业务 HTTPS、MQTT、OTA 显式要求 CA、主机名及日期校验，不保留 VERIFY_NONE fallback。保留无 NTP 方向时，应选择不依赖当前日期的独立可信引导机制，例如专用公钥固定的 TLS 校时通道，或验证带随机 nonce 的签名时间；校时通道不能提交配对码/设备密钥，获得可信 UTC 后重新建立完整校验的业务 TLS。它需要明确信任锚、抗重放、超时、密钥轮换及目标 SDK 接口适配，当前尚未证明可直接通过配置实现。

持久化最近可信时间、固件构建时间只能提供下界或快速路径，不能保证长期断电后知道当前时间；普通 SNTP 也不自动提供时间真实性。若用户愿意改变无 NTP 方向，再比较标准校时路径及其信任假设。

**解决判据：** 冷启动、长期断电、证书续签/过期、错误域名/CA、旧签名响应重放均有预期结果；系统时间统一 UTC，界面时区另行转换。不能等 T6 才决定信任模型。

### R4 短时一次性票据与长连接、重连、撤销需要分别定义

**发现：** 票据 5–10 分钟有效仅表示可兑换窗口；aedes authenticate 在 CONNECT 时执行，不会自动在到期时踢掉长连接。现有前端 2 秒自动重连复用已消费票据；E7 的 transformWsUrl 不能等待异步 HTTP 取票据。

**建议候选：** 前端用受控重连状态机，先完成取票据，再连接；每次 CONNECT 尝试用新票据，票据只在内存保存，禁止进入 URL、localStorage 和日志。票据绑定 user、随机 client_id、权限范围、兑换有效期，服务端原子消费。与 user_id 绑定的权限版本或稳定会话关联用于撤销；不能把不断轮换的 refresh jti 直接当作稳定会话 ID。

连接采用独立租约或明确的服务端撤销策略；不必每隔票据有效期主动断线。用户退出、禁用、设备解绑时应撤销相应活动连接/权限；连接中发布和转发也复核权限。首版可选用户级全部 IoT 连接撤销，若要求单次登录精确撤销，需要扩展现有会话模型，属于待确认取舍。

**解决判据：** 兑换成功但 CONNACK 丢失、多个标签页、退出后悬挂连接、票据过期、登录刷新失败均能恢复或明确停止；注销后的旧 Access Token 不能绕过既定撤销策略重新拿票据。

### R5 控制指令必须经过唯一业务入口

**发现：** 原案同时让 Web MQTT 发布 cmd、HTTP POST shadow 下发、后端离线队列补发。Web 直接发布可能绕过持久化、顺序、有效期与审计；在 broker 的 publish 事件事后落库，不能保证落库先于设备执行。

**候选 A（推荐简化）：** Web 业务控制走 HTTPS command API，WSS 接收状态/结果；后端先持久化再 publish 到设备 cmd。仍保留 WSS 与设备 TLS 双通道。原“前端发布”若要求原始 MQTT 调试能力，需要单独确认边界。

**候选 B（需要 Web 发布时）：** Web 只能向独立 request topic 发布控制请求；后端校验、落库后转发 cmd。request 不被设备订阅；HTTP 与 MQTT 两种入口调用同一命令服务，request_id 去重并返回业务 accepted/rejected 结果。两者均禁止 Web 直接写最终设备 cmd。

**解决判据：** 明确采用 A/B；数据库提交后 publish 前进程退出可恢复，publish 后状态落库前退出可安全重试；aedes 内部 publish 绕过 ACL，必须由已鉴权命令服务调用，不能靠外部 SERVICE 超级账号替代业务授权。

### R6 QoS1、8 条缓存和影子不能提供所承诺的指令可靠性

**发现：** QoS1 是 MQTT 交付确认，不是业务执行成功；clean_session 与业务幂等属于不同层。8 条 RAM 缓存经淘汰/断电即失效，只记 ID 而不缓存结果还会使重试永远等不到 ack。所有离线指令按 shadow.version 重放会让过时开关、重启或 OTA 在恢复网络后突然执行。

**建议候选：**

- 分开瞬时命令与 desired/reported 状态：命令使用 command_id、有效期和独立执行状态；影子版本只负责状态收敛。瞬时命令默认离线拒绝/过期不发；持久设置只保留最新 desired。改变离线行为须由用户确认。
- 命令状态至少区分服务端受理、设备接受、成功、失败、过期和结果未知；accepted、PUBACK、业务完成分别提供证据。超时仅能说明未收到结果，不能一概当作未执行。
- 重复 command_id 校验相同负载；设备对重复请求重发已有结果。幂等设置用绝对值而不是 toggle；多个客户端控制同一属性需要顺序/版本规则。
- reboot/ota 持久化最小任务标识并在下一启动报告结果；跨断电“物理动作执行与记录”不能普遍原子化，非幂等动作结果未知时不自动重试。
- 重连后等待设备完成 cmd SUBACK，再发送带 boot_id/connection_id 的 ready；后端随后补发有效任务。仅 broker clientReady 不能证明设备应用已订阅 cmd。
- 限制每设备在途数、队列长度、重试次数和记录保留期；缓存规模由重试窗口和在途上界推导，不把 N=8 当正确性保证。cmd 禁止 retain；MQTT 3.1.1 的有效期由应用显式校验。

**解决判据：** ACK 丢失、重复/乱序、跨重启重试、队列溢出、迟到完成和过期命令均定义可观察结果；UI 不把“发送成功”显示为“设备执行成功”。

### R7 ACL 必须按主体、方向和当前所有权授权

**发现：** `chery/iot/{自身}/#` 未解释“自身”是 user 还是 device，也未限制读写方向。username 前缀只是选择鉴权分支，不能证明身份。只有订阅时检查会让原主人在解绑/转移后继续接收已有订阅消息。

**建议矩阵：** 设备只订阅自身 cmd，只发布自身 ack/state/event/presence；Web 只订阅当前有权设备的结果与状态，若选 R5-B 则只发布请求入口；仅内部命令服务发布最终 cmd。严格绑定 client_id 和凭据主体，拒绝非授权通配符、跨设备路径、设备伪造 cmd、Web 伪造状态和非法 retain。

LWT 在 CONNECT 阶段核对 topic/payload/retain，不能留到断线发布时才发现错误。结合 authenticate、authorizePublish、authorizeSubscribe、authorizeForward 和主动断连；aedes 的 LWT/internal publish 可能没有普通 client 上下文，应区分可信内部来源，不能 `client == null` 就一律放行外部业务权限。

**解决判据：** 跨用户读写、伪造 Client ID、恶意 Will、旧订阅继续投递、解绑后 retained 历史可见性等均有验证断言。

### R8 在线状态与设备属性不宜共用一个 retained 消息

**反例：** state 最后包含 props，随后 LWT 只发布 online:false；同一 topic 的 retained 消息被整体覆盖，新订阅者取不到原属性。相反，broker 崩溃时也不能指望它发 LWT，数据库旧 online:true 可能一直存在。旧连接的延迟离线通知还可能覆盖新连接上线。

**建议候选：** 分开 presence（retain，含 connection_id，供 LWT）与 reported state（retain，含 boot_id/seq）；ack/event 不 retain。服务端区分连接在线、应用就绪、最后观测时间和数据新鲜度。重启时将旧在线记录视为 unknown，等当前会话重新确认；只接受当前连接世代的在线/离线状态。

**解决判据：** 离线仍可读取最后属性、属性标明更新时间；broker 重启不出现永久假在线；快速重连的旧 LWT 不覆盖新会话。SQLite 快照与 broker retained 的权威关系明确，不能恢复 retained online:true 就宣称真实在线。

### R9 ESP8266 资源与 OTA 必须前置核实

**发现：** 方案未固定 SDK/esp-mqtt 子模块、板型、Flash 容量和分区；E8 表明 TLS 缓冲本身就占明显资源，MQTT 常连接同时 boot/OTA HTTPS 会增加峰值。不能以 ESP32 成功证明 8266 同样可行。E10 未提供小智所用的应用启动确认回滚接口。

**建议：** 先核对硬件/工具链与 TLS 握手峰值、最大连续可分配内存、栈水位、固件大小和 OTA 分区。任务以职责划分，不强制多建线程；SDK 已有 Wi-Fi/MQTT 任务，应用可保留监督状态机和控制队列，定时器只投递事件，不直接执行网络/Flash 长操作。MQTT 数据按实际长度复制、检查分片和完整性，再进入有界队列，不保存回调临时指针。

OTA 若双 TLS 会话无法满足内存预算，可选进入 maintenance、回报 accepted 后关闭 MQTT，释放 TLS，再流式 HTTPS 下载；重启后报告最终版本。不要为减少内存盲目缩小 TLS 接收记录长度；需验证服务端记录大小/协商能力。拒绝任意 URL，使用受控 firmware_id/清单约束硬件型号、版本、长度、摘要及来源；摘要不能替代真实性，签名能力与成本按目标 SDK 核实。

**解决判据：** 更新下载中断、断电、镜像损坏、分区不足、新镜像能启动但不能正常联网均有恢复办法。分区切换不等于自动回滚；首版是否包含 OTA、是否接受串口救援、是否要求自动回滚由用户决定。真机实验需具体授权，当前仅完成资料核对。

### R10 嵌入式 broker 的部署与持久化职责需收敛

**发现：** E1 为 HTTP listener；生产 TLS 终止、8883 路由和证书操作尚无实际配置证据。E6 默认 broker persistence 为内存，业务表写 SQLite 不等于已实现 MQTT 持久化插件。aedes 仍需要内部 mqemitter，能移除的是旧 MongoDB 适配与无必要的额外组件。

**建议候选：** 首版单进程 aedes，保留默认内存会话；SQLite 维护设备身份、业务命令和状态快照，clean session + 应用级重试。只有明确要求跨 broker 重启保留协议会话才增加 persistence 插件，避免同时维护两套离线队列。抽出 broker 工厂、命令服务、仓储和 transport 层，app 工厂不在导入时额外监听端口。

公网只接受 TLS/WSS；反代卸载后本机明文 upstream 是否被 D6 允许需要确认，不能默认用户授权。若要求每一跳 TLS，则 upstream 也使用 TLS 或直接透传至 Node TLS。明确证书主机名覆盖、完整链、续签重载、最低协议与套件、8883 公网可达性。主站 HTTPS 可达不能证明 TCP 8883 经现有代理可达；WSS upgrade 自行校验 Origin/路径/限额，Express CORS 不自动覆盖 upgrade。反代后的 IP 只能信任受控代理提供的信息。

嵌入后 API 重启会中断设备连接，这是方案成本；重连使用退避加抖动，明确唯一重连控制方，避免 SDK 与应用重复调度。需要独立可用性或多实例时再评估 broker 独立进程/服务，不先引入分布式组件。

**解决判据：** 固定依赖及 Node 模块兼容性；进程重启、优雅退出、证书更换和资源限额有验证方案；不能无共享状态地直接开 PM2 cluster。

### R11 前端连接模型与设备生命周期需要补齐

**发现：** E4 的浏览器 Client ID 由所选旧客户端条目固定生成，多个标签页会撞 ID；页面禁选真实设备，不能把新设备列表替换 URL 就完成迁移。现有 onScopeDispose 清理不代表用户登出会自动卸载缓存 MQTT 页。

**建议候选：** 分开浏览器连接身份与被控设备；每浏览器会话随机 Client ID，一条 WSS 可订阅多个有权设备。表单改成平台连接/选设备，平台票据不进入旧密码缓存。账号切换清理连接、订阅、消息和异步请求，用户退出同时执行服务端撤销策略。迁移时清理平台旧密码字段，不能把所有未知手工连接记录当垃圾删除。

补足设备改名、禁用、删除/解绑、丢失凭据重新配对的行为。设备身份状态、连接状态、命令状态分离；pending 不等于 offline。Web 必须能区分等待配对、码过期、连接中、设备未就绪、执行中、失败和结果未知。

**解决判据：** 多标签页互不踢线，账号切换无残留订阅；工厂重置不使陌生用户仅凭 MAC 抢占已有设备，原主人有明确恢复入口。

### R12 接口与交付验证存在遗漏

**建议：** HTTP 统一沿用项目 `{ data, status, msg }`；明确设备接口鉴权、禁止缓存凭据响应、字段长度、整数/时间单位、消息版本和错误码。命令与 shadow 使用独立语义，统一定义 ack 的 topic。统一 SDK、依赖、协议和状态版本兼容策略，不默认任意 GPIO 都可远控；用板级通道白名单与参数范围限制方法分发。

E5 的 test 命令不会自动运行新增 iot.test.js；新建 backend/iot 目录也不会自动进入构建包/PM2 监听。T1/T7 需同步这些入口。按现有 monorepo 管理方式明确新固件代码的受版本控制位置与构建命令，不能随意放入被忽略的 workspace 后当作已交付。

**解决判据：** 验证入口真实覆盖新代码；关键自动验证随对应功能建立，综合验证仍在整体闭环后进行。固件构建/烧录/真机操作需明确环境和授权，不从现有 npm 自动化许可推导。

## 优先验证的反例

以下为建议验收目标，全部尚未执行。

| 场景 | 必须观察到的结果 | 方式/关联 |
| --- | --- | --- |
| 激活事务成功后响应丢失，设备掉电 | 预存身份可恢复；一码不绑定两台设备 | 后端故障注入 + 真机，R1/R2 |
| 零时钟启动、长期断电后证书已续签 | 能走可信校时路径；错误 CA/域名和过期业务证书仍拒绝 | 目标 TLS 配置 + 真机，R3 |
| 一次性票据已消费但连接结果未知 | 下一次连接取新票据，多个标签页不互踢 | backend/frontend，R4/R11 |
| 用户退出或设备解绑后旧连接仍活着 | 旧连接无法继续收发，旧登录凭据不能违反撤销策略重新取票 | backend，R4/R7 |
| 写入命令后 broker publish 前崩溃 | 重启恢复投递；同一请求不创建重复业务动作 | backend，R5/R6 |
| 设备执行成功但业务 ACK 丢失 | 幂等命令可重发结果，非幂等未知结果不盲目重执行 | 后端模拟 + 真机，R6 |
| 离线期间产生过时开关/reboot 命令 | 恢复网络后遵循已确认的过期/离线规则 | backend + 真机，R6 |
| 重连后尚未完成 cmd SUBACK | 不提前认为设备 ready 或开始补发 | 协议集成，R6 |
| LWT、快速重连、broker 重启 | 属性快照保留；旧事件不能覆盖新连接；未知状态不伪装在线 | backend + 真机，R8 |
| MQTT+HTTPS/OTA 峰值、OTA 断电与坏镜像 | 内存不越预算，失败恢复符合所选硬件能力 | 真机，R9 |
| 新 IoT 测试文件/模块进入发布流程 | 测试命令真实执行，发布包含运行时依赖文件 | 既有 npm 入口调整后验证，R12 |

## 建议的收敛顺序

1. 保留已确认方向，先确认 R1/R2 的机器身份与恢复方案，R3 的可信时间方案，以及 R5/R6 的控制入口和离线语义。
2. 查明板型、Flash、目标 SDK/子模块和部署拓扑；对资料不能证明的 TLS/内存/OTA 能力提出具体最小实验，获得授权后验证，不先铺完整功能。
3. 合并 R4/R7 的会话撤销与 ACL、R8/R11 的设备状态和前端模型，补齐统一接口与验证入口。
4. 将确认后的候选写回唯一协议正文，消除旧草案冲突；再按“后端身份与 MQTT 最小闭环 → 设备真机闭环 → Web 控制 → 离线/恢复 → OTA”细化 T1–T8。是否推迟 OTA 由用户决定，不自动缩减目标。

下一轮需要 wan 决定的产品取舍：Web 控制经 HTTP 还是 MQTT 请求主题；瞬时指令离线时拒绝/过期还是允许排队；全 TLS 是否包含本地 AP 和反代内部跳；首版 OTA 与回滚要求。具体摘要算法、函数拆分等不需要逐项审批，但影响已确认凭据签发流程的替换需要说明并确认。
