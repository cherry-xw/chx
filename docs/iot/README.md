# ESP-01S 继电器控制

适配 [esp01 MQTT V1](https://git.xcherry.top/cherry-xw/esp01/src/commit/924270f96abecca09ab8d1771007bddcf79726cf/docs/mqtt-v1.md)（`src/protocol.h`、`src/mqtt.cpp`）。本页维护平台契约；固件控制的是输出引脚，不代表触点或打印机反馈。

| 修改意图 | 权威说明 | 代码入口 | 关键符号 | 验证入口 |
| --- | --- | --- | --- | --- |
| 账号、设备及命令 | [接口](#接口与状态) | [路由](../../workspace/backend/routes/iot.js)、[状态与指令](../../workspace/backend/utils/iotRelay.js)、[数据库](../../workspace/backend/db/sqlite.js) | `createIot`, `createRelayService`, `initSchema` | [HTTP 与 MQTT 联调](../../workspace/backend/tests/auth.test.js)（`IoT API`）、[服务测试](../../workspace/backend/tests/iot.test.js) |
| MQTT 接入或新固件能力 | [通道](#通道与部署) | [Broker](../../workspace/backend/utils/iotBroker.js)、[启动](../../workspace/backend/bin/www) | `createIotBroker`, `startIot` | `npm run test:backend`、`npm run build:backend` |
| 设备操作与反馈 | [工作台](../frontend/README.md) | [设备面板](../../workspace/frontend/src/pages/main/mqtt/DevicePanel.vue)、[反馈同步](../../workspace/frontend/src/pages/main/mqtt/useRelayControl.ts)、[API](../../workspace/frontend/src/api/devices.ts) | `DevicePanel`, `useRelayControl` | [MQTT 回归](../../workspace/frontend/tests/mqtt.test.mjs)、`npm run test:frontend`、`npm run build:frontend` |

## 接口与状态

在线指示灯：0.5.2 起 `info.capabilities` 可声明 `indicator`。设备接口返回 `capabilities`、`state.indicatorEnabled`（布尔偏好，非瞬时亮灭）。关闭仅取消在线常亮，配网、连接提示由固件管理，重启保留。离线仅展示上次核实值。设备所有者通过下述命令接口提交 `{"action":"setIndicator","requestId":"led-1","sessionId":"87a492bcf13d8e20","expectedSeq":0,"indicatorEnabled":false}`，禁止混传 `relay`。与继电器共用会话、序号、并发与去重规则；仅实际变化时序号加一，来源为 MQTT。继电器保持原值，成功回执与后续状态须匹配序号及两项布尔值才确认保存。`STORAGE_FAILED` 表示未保存；超时仅在就绪时查询，禁止重发写命令。验收时核对开关前后输出、重启读回及旧固件隐藏入口。

账号尺寸偏好：`GET /api/iot/tile-sizes` 返回 `data:{sizes:{},updatedAt:0}`（初始值）。`PATCH` 同路径提交 `{"deviceId":"esp01-112233aabbcc","size":"2x1"}` 或 `{"reset":true}`，返回完整快照。合法档位 `1x1/2x1/1x2/2x2`，默认 `2x2` 不存；非法参数 400，非本人设备 404。SQLite `iot_tile_sizes` 按账号保存，解绑清除对应项。服务端事务合并单卡修改，同卡最后写入生效，`updatedAt` 为递增毫秒时间戳。[前端同步](../../workspace/frontend/src/pages/main/mqtt/useTileSizes.ts)在进入控制页和窗口重新聚焦时读取，通过 storage 同步同源标签。同步失败提示用户并保留本机选择，重新读取成功以服务端为准。

设备管理是唯一登记与配置入口。一台硬件对应一个 `deviceId`，同型号多台也分别登记、配置凭据、维护状态与指令记录。设备控制展示当前账号全部已登记实例，不按在线状态过滤。登记成功即显示，首次连接前和断线后均标为「离线」并禁用控制，重新上线后原卡片更新。只有成功读取到零条登记记录时才显示「暂无设备」，控制页不提供添加入口。当前登记协议仅支持 ESP-01S MQTT V1；仅该协议的实例显示继电器操作，其他硬件须按各自协议接入，不能默认套用开关。

1. [出厂绑定 V1](https://git.xcherry.top/cherry-xw/esp01/src/commit/28df773/docs/factory-binding.md) 平台契约：`/api/iot/devices` 支持 GET、`/:id` GET 与 PATCH `{name}`；`POST /bind` 接受 `{deviceId,bindCode,name?}`，可离线绑定，二维码为 JSON `{version:1,deviceId,bindCode}`，使用 jsQR 本地识图、uqr 本地生成。按账号、来源及设备限速，事务消费一次性 HMAC 码。`POST /:id/unbind` 重新核验本地密码或 Pocket ID，清空归属、别名和快照，可选 `transfer:true` 返回 15 分钟转让码；用户另清 Wi-Fi。历史与推送按授权代次隔离，未确认输出时不能转交。禁止用户直接注册、换密、删除硬件。退出撤销该用户所有现有 IoT 会话。
2. 设备使用 `chx_<deviceId>`、Clean Session、MQTT 3.1.1、QoS 1、离线遗嘱。仅可订阅本机 `cmd`，发布本机 `info/state/availability/ack`。本次连接已订阅、上报 V1 信息、状态和 online 才就绪。重启仅恢复末次快照与操作记录，未决操作标为未知。状态超过 90 秒（固件每 60 秒上报）只允许查询。
3. `POST /api/iot/mqtt-ticket` 换取 60 秒内可用一次的票据，浏览器经 `wss://<主站>/api/iot/mqtt` 订阅自己的只读事件主题（QoS 1）；每次转发检查会话，重连重新取票并读取设备列表。事件驱动刷新，断流时用 HTTPS 重新核对。设备密码不进入浏览器连接配置。调试面板支持平台反馈和独立手动连接，后者不保存凭据；`GET /api/iot/device/list`（兼容 `/api/device/list`）仅返回当前用户的设备摘要。
4. `POST /api/iot/devices/:id/commands` 提交 `{"action":"get","requestId":"read-1"}` 或 `{"action":"set","requestId":"on-1","sessionId":"87a492bcf13d8e20","expectedSeq":0,"relay":true}`，必须使用页面所见会话和序号。响应 `{status:true,msg,data}` 中的 `pending` 只代表受理。先落库再发非保留命令；同 ID 同参数返回已有结果，换参数、并发、过期或离线拒绝。匹配设备、会话和 requestId 的有效 `ack` 决定结果；状态以最新有效 `state` 为准。断线、超时显示未知，重新查询，禁止补发 set。在线且状态有效时单击电源直接切换，关闭不再二次确认。等待时显示目标亮暗和处理中标记，禁止连点；失败回到上报状态。状态过期或未知时原位查询，离线点击操作只提示“设备离线”。

指令返回示例：HTTP 202，`{"status":true,"msg":"已受理，等待设备回执","data":{"requestId":"on-1","status":"pending"}}`。设备断开或 8 秒未回执时，记录为 `unknown`，超时的 set 仅在连接仍就绪时自动补一次 get。设备拒绝为 `failed`，有效成功回执为 `success`；上报序号落后于回执时禁止新写入。设备列表每台附最近 10 条操作。旧序号提交返回 HTTP 409，`{"status":false,"msg":"设备状态已变化或过期，请刷新后重新确认","data":null}`。跨用户请求设备详情返回 404。服务未开启时返回 503。

## 通道与部署

单进程内嵌 Aedes 1.3（兼容项目 Node 22.12 基线），不另设外部 Broker。发布包需按[构建指南](../guides/monorepo.md#后端构建推送与服务端自动重启)安装新依赖。默认关闭，按[配置模板](../../workspace/backend/.env.example)设置 `IOT_TLS_CERT`（完整证书链）、`IOT_TLS_KEY`（私钥），两者均需进程可读。IoT 独立 HTTPS/WSS 上游仅监听回环地址，MQTT TLS 默认 8883。

生产入口：[控制工作台](https://www.xcherry.top/#/main/mqtt)、`wss://service.xcherry.top/api/iot/mqtt`、`mqtts://service.xcherry.top:8883`。`service` 网关 `/api/iot/` 转到 `https://127.0.0.1:4001` 并按 `service.xcherry.top` 校验证书。`certbot.timer` 续期后由 `/etc/letsencrypt/renewal-hooks/deploy/40-chery` 校验并重载 Nginx，更新 `/etc/chery/tls/` 下主站可读的证书和私钥、重启运行中的 `chery-backend`。复核 443 和 8883 证书、API 及重连。

设备仅允许 MQTT over TLS 1.2 或更高版本，工位下发 `tls: true`、`host` 和 `port: 8883`。固件须校验证书链、有效期及主机名，校验失败即停止连接，不回退明文，不提供局域网转接。0.3.0 和 0.4.0（`2989451`）均不符合要求，须升级后接入。续证和重连核对见[分机部署与恢复](../guides/monorepo.md#分机部署与恢复)。

## 设备接入与核对

生产工具入口：[FactoryPanel](../../workspace/frontend/src/pages/main/mqtt/FactoryPanel.vue)；[绑定卡](../../workspace/frontend/src/pages/main/mqtt/BindingCard.vue)只包含认领参数。`GET /api/iot/access` 返回登录账号的生产权限和本地密码可用性。生产名单按用户 ID 判断，`chery` 也需显式授权。生产操作不赋予用户控制权。

解绑请求带 `password`（本地账号）或 `proof`（纯 Pocket ID 账号）。后者先 POST `/api/iot/devices/:id/reauth`，在新窗口打开返回的授权地址，重新登录同一身份，将回调页 3 分钟一次性验证码填入原窗口。提供方缺少新鲜 `auth_time` 时拒绝解绑。绑定、二次验证及解绑共用每分钟账号 10 次、来源 40 次、设备 15 次限制；只信任本机反代覆写的 `X-Real-IP`。

1. 配置 `IOT_FACTORY_USERS`（逗号分隔站点用户 ID）、`IOT_FACTORY_HOST`（与 MQTT TLS 证书匹配的域名）、`IOT_BIND_SECRET`（独立高熵随机密钥，至少 32 字节，变更会使在外码失效）。生产人员通过 `/api/iot/admin/devices` 列档，POST `/provision` 提交 `{deviceId}` 一次领取写入参数，工位另生成热点密码。`pending` 自动工测 get；核对回读、清测试 Wi-Fi 后 POST `/:id/release` 放行并一次签发首绑码。`/:id/disable` 断连，`/:id/rotate` 换密后重新工测，`/:id/reissue` 核验后补码。旧库 009 升级保留记录；生产旧机按计划单独清理。
2. 新固件只配 Wi-Fi，用户在设备管理扫码或手填绑定。绑定、重连、过期需新 get 回执和后续匹配状态才能写入，均不自动切换输出。
3. 待控制页显示在线，使用允许断电的设备依次查询、单击开启和关闭，核对等待期间防重复、回执和输出；按键后旧序号应被拒绝，断网后离线禁用，重连只同步，不重放。切换用户核对隔离，检查断流重连和明暗主题、窄屏与键盘操作。
