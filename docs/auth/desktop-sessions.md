# 桌面关联登录会话

> 本文维护账号关联及公网访客身份契约；当前部署与真实验收状态见[桌面实施计划](../plan/system-desktop-terminal/README.md)。通用认证行为见[认证入口](README.md)。

## 本地接口映射适用范围

P-15最新要求移除随包网页，已选择每条映射独立访问密钥，不建设本地账号后台；不复用本文的网站密码/OIDC/JWT或刷新协调器，也不将旧web账号/cookie自动转成映射权限。原网站及扩展配对不因此改为无认证。

密钥交换页面令牌、映射/代号绑定及撤销细化见[08第5–6节](../plan/system-desktop-terminal/local-connection/08-direct-connection.md#5-映射访问密钥与页面凭据生命周期)，当前整体后端细化待确认，尚无产品实现。旧`auth/webAccounts.cjs`、`http/webRouter.cjs`及前端`desktop-local/session.ts`仍在源码但退出新交付，删除网页装配不清空其数据；定位及受影响验证见[开发映射](../desktop/development.md)与P-15 V14，不把旧账号测试当作新密钥证据。

## 公网访客身份

- `POST /api/desktop/guest-session`以空JSON创建随机256位凭证，返回`{token,expiresAt}`；仅内存保存，使用`Authorization: Guest <token>`显式提交，不使用Cookie、URL、localStorage或sessionStorage。响应禁止缓存，服务端仅索引凭证摘要。有效期8小时（工程初值），不可续期，服务重启失效；到期关闭所属资源。
- 原账号仍通过站点Authorization和sid核验。无效账号凭据不得降级访客；已进入的桌面模式固定，不因另一标签页登录自动接管。访客过期不清除无关站点Token；账号退出/切换继续撤销其资源。`DELETE /api/desktop/guest-session`撤销当前访客及其桌面，凭证不得用于云档案接口。
- 浏览器`onTokenSessionChanged`比较同页登录及跨标签页Token更新的sid（只作生命周期信号，非鉴权）；同sid轮换不关闭桌面，sid替换停止旧runtime/清理旧上下文并要求重新打开，不清除新账号Token。后端仍按userId+sid核验每个桌面请求，不能依靠前端事件授权。
- 前置连接配置与桌面运行时分开：本地分区使用当前网站用户ID（未登录为guest），不依赖访客凭证或桌面初始化；云端`/profiles`固定通过网站`tServe`认证且不携带X-Desktop-ID，不继承旧桌面的Guest身份。配置可按网站身份更新，但不能接管旧SSH资源；身份改变清除旧配置上下文并隔离迟到回执。无效网站认证不降级访客或自动改成本地保存，具体保存行为见[连接规格](../desktop/connection-terminal.md#1-档案及连接表单m-02--r-conn)。
- HTTP、WS绑定及周期检查、原生下载票据统一通过同一身份解析器核验；owner使用独立`guest:`命名空间，sid、desktop和资源所有权检查保持。访客主机信任仅服务端内存，过期清理，不进入账号信任库。
- HTTP拒绝非允许Origin及跨站Fetch Metadata；显式认证头不会由浏览器自动附带，因此不依赖Cookie的SameSite抵御CSRF。创建访客须允许Origin；原生下载表单携带一次性内容票据，亦检查来源。WS升级要求精确Origin；票据不放URL。
- 公开创建、连接、认证及WS入口按可信来源、主体、目标和全局限额控制；仅信任回环反代覆盖的`X-Real-IP`，不信任客户端`X-Forwarded-For`。阈值和网络边界见[架构](../desktop/architecture.md#公网运行边界)。访客任务的最小恢复元数据沿既有保留政策，未解决checkpoint证据不因身份到期删除。

## 1. 必要性与实现入口

稳定`sid`把长连接授权关联到可撤销站点会话；仅轮换Refresh Token的jti不足以撤销已建立的桌面WS。保留现有`{data,status,msg}`、本地密码、OIDC及双Token刷新入口，不新增一套用户密码系统。

实现顺序与入口：[`db/sqlite.js`](../../workspace/backend/db/sqlite.js)的`initSchema`执行`003_auth_sessions_for_desktop`迁移；[`db/authRepo.js`](../../workspace/backend/db/authRepo.js)的`createAuthRepository`维护会话和轮换/撤销事务；[`utils/token.js`](../../workspace/backend/utils/token.js)的`createTokenService`统一签发、轮换及`introspectDesktopToken`核验；[`routes/users.js`](../../workspace/backend/routes/users.js)的`createAuthRouter`接入登录、刷新、退出及内部核验。桌面调用方见[`introspectClient`](../../workspace/backend/desktop/auth/introspectClient.js)，浏览器共享刷新协调器见[`token.ts`](../../workspace/frontend/src/api/middleware/token.ts)。

访客签发/撤销与来源限流由[`publicAccess.js`](../../workspace/backend/desktop/auth/publicAccess.js)的`createGuestSessions`/`requestSource`维护，HTTP接入在`createDesktopApp`，WS与下载复用`introspectClient`。专项验证入口为[`public-access.test.js`](../../workspace/backend/tests/desktop/public-access.test.js)、`desktop.test.js`的`public HTTP/WS/download`及`ws-lifecycle.test.js`的`guest WebSocket`。

## 2. 数据与 Token

| 对象 | 字段与约束 |
| --- | --- |
| `auth_sessions` | `id TEXT PK`、`user_id` FK users、`created_at`、`expires_at`、`revoked_at nullable`；用户索引；时间为毫秒 |
| `refresh_tokens`（迁移） | 新增 `session_id nullable` FK auth_sessions；新签发记录必须非空；迁移旧行保留 null |
| Access JWT | 保留原字段，新增 `sid`；有效期仍沿用站点配置 |
| Refresh JWT | 保留 `id/jti/type`，新增同一 `sid`；轮换改变 jti，不改变 sid |

登录、注册、OIDC exchange/complete-registration 成功都由同一签发器创建 auth_session。刷新事务同时检查用户、旧 jti、session 未撤销/未过期并轮换；滑动有效期与当前 refreshTokenTtl 一致。竞争刷新沿用现有单次轮换规则，不能创建两条 session。

旧 Access Token 无 sid 时，普通现有接口在原到期前保留旧行为；桌面内部核验返回 HTTP 401 `SESSION_UPGRADE_REQUIRED`，前端现有刷新机制升级一次。旧的、仍有效且未撤销的 Refresh Token 在轮换事务中创建 session 并签发带 sid 的新 Token；已撤销的旧 Token 不可升级。升级失败正常回登录，不修改用户数据或默认静默接管连接。

## 3. 内部核验接口

`POST /api/internal/desktop-auth/introspect`只允许配置的桌面服务调用，公共反代不转发`/api/internal/`。

- Headers：`Authorization` 为待验证用户 Access Token；`X-Desktop-Service-Key` 为独立内部共享秘密。两者均不记日志。
- Body：`{ "expectedSessionId": "可选sid" }`；已有桌面/续期必须传 expectedSessionId，新建可省略。
- 成功 HTTP200：`{ "status": true, "msg": "ok", "data": { "userId": "u1", "siteSessionId": "s1", "accessExpiresAt": 1794000900000, "sessionExpiresAt": 1794604800000 } }`。
- 核验顺序：服务身份 → JWT签名/type/exp → 用户活动状态 → sid归属/未撤销/未到期 → expectedSessionId一致。
- 用户授权无效返回401，服务身份错误返回403；内部故障返回503。错误仍使用标准 envelope，data含稳定 `code`，不把网络错误误报密码错误。
- 只输出最小身份，不返回密码、Refresh Token、JWT签名秘密或完整用户资料。

桌面进程逐个HTTP控制请求调用核验；其执行副作用前必须完成校验。首期不做跨请求授权缓存。WS建立/续期也核验；连接期间每15秒检查一次站点会话，检查失败立即停止输入和新动作并关闭连接。不能把“心跳正常”当作授权仍有效。

Access Token 仅在桌面进程内存持有用于周期核验；到期前60秒通过 `auth.expiring` 通知前端。前端的共享刷新协调器主动调用现有 `/api/refreshToken` 轮换一次，再经 `tServe` 调用桌面续期；只调用 `/userinfo` 不会刷新尚未过期的Token，不能代替主动轮换。401重试、桌面主动续期及同页并发调用共用一个pending refresh Promise和退出代号检查；多标签页通过Web Locks跨标签互斥及storage通知复用同次轮换，不能让两个调用用同一旧jti竞争后把有效登录清掉。取得锁后重读Token，如果其他标签已经完成轮换则复用新值。桌面的支持浏览器要求安全上下文及Web Locks，缺能力时连接前说明不支持，不静默创建无法保证续期的会话。协调器属于本期认证实现范围。

新的Token必须是原userId+sid；换账号/新登录sid不能接管原桌面。到期未续期终止，浏览器后台节流不构成无限延长授权；单次续期失败不无限重试或延长服务端截止时间。

## 4. 退出、禁用与故障语义

1. `POST /api/logout` 有合法Refresh Token：事务撤销该sid及其整条Refresh Token族；用有效Access Token兜底时撤销其sid。保留原有无有效Token时幂等返回，不声称撤销了未知会话。
2. 管理员禁用/删除用户：认证核验立即拒绝；撤销其全部auth_sessions和Refresh Token。现有 `requireAuth` 对带sid的Token也检查session，防止退出后继续用旧Access Token创建桌面。
3. 前端主动退出：先执行桌面离开守卫；确认后尽力关闭该页桌面，再请求站点logout并清理前端状态。其他标签页收到Token清理通知立即销毁其账号桌面视图/连接，处于账号工作区时回公开配置页；配置页本身不因网站认证失效被强制送到网站登录，仍可本地保存。独立访客桌面不受无关网站退出影响。
4. 服务端撤销提交后，新HTTP请求立即拒绝；已有WS最长一个核验周期内关闭。不能承诺撤销已提交文件写入；进行中任务按业务状态记录 cancelled/unknown。
5. 退出请求网络失败时，前端清理不等于服务器撤销成功；提示未确认，关闭本页连接，服务器仍靠WS断开/心跳及Token到期收敛。不得在文档把这种情况写成即时全局撤销。
6. 内部认证服务不可用：新动作503，已有WS停止控制并关闭；用户可恢复站点认证后重新连接，不绕过校验保持高权限会话。

本地手工断开一个桌面只关闭该desktopId，不撤销网站登录；关闭Terminal只关闭其PTY。跨标签页独立连接，但同一站点sid退出会撤销它们。

## 5. 迁移与验收

- SQLite迁移先创建session表和索引，再扩refresh_tokens；重复执行幂等；迁移失败不开启桌面认证入口。
- 签发、轮换、logout、用户禁用与内部接口一起发布。桌面服务在认证功能未部署时返回明确依赖未就绪，不接受仅JWT签名的退化模式。
- `npm run test:backend`覆盖同sid刷新、旧Token升级、退出后旧Access/WS拒绝、OIDC签发一致、其他sid不串会话、已轮换旧Refresh不能复活、服务key错误与认证服务故障；入口为[`auth.test.js`](../../workspace/backend/tests/auth.test.js)的`V-AUTH`及[`desktop测试`](../../workspace/backend/tests/desktop/)。前端协调器回归由`npm run test:frontend`执行。
- 验证编号V-AUTH；自动回归与隔离启动不代替生产真实账号、多浏览器/多标签页及目标连接验收，当前证据与剩余条件由实施计划维护。
