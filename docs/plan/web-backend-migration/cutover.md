# M5 停写、切换与验收

**文档创建时间：** 2026-12-17T16:51:00+08:00

2026-12-17 旧机 API 维护期间停止临时主站，最终两库 SQLite 备份经 SSH 传输、SHA-256、完整性及外键核对通过；新库升级 010 前后用户 2、会话 14、刷新令牌 289、设备 1、指令 0，登记及归属保留。旧机 4000/4001/4010/8883 均已关闭，旧 PM2 单应用恢复文件归入 `/var/backups/chery-cutover-20261217`（含旧页面、Nginx、服务与快照）。新机迁移前备份 `/var/backups/chery-migration/final`。已放量，回退须先停写并保全最新数据，禁止直接恢复旧 009 库。

验证：公网首页与 1.0.90 构建 SHA-256 一致，两站版本均为 1.0.24。HTTPS www 预检 200，HTTP 来源拒绝；用户与设备未登录 401，内部路径 403。桌面、IoT WSS 握手成功，公网 8883 TLS 1.2 主机名和证书链正确。Chat 代理保留旧机 .7 和新机 .14，移除 .13；双端路由及新机按实际业务身份读取 8 个模型通过。

wan 验收：从 www 登录并刷新，核对本地及 Pocket ID 登录、Chat 历史和图片流、SSH 终端与传输；独立项目固件支持 TLS 后在断开负载情况下验收设备反馈和重连。工位生产账号未配置。观察期和清理时间另行决定。

## Pocket ID

2026-12-17，按原镜像摘要迁移 2.15.0，部署与备份见[认证运维入口](../../auth/README.md#任务定位)。两次启动检查提前失败均在放量前回退，最终重新停写、完整复制 `/root/pocketid`，双机 `/var/backups/pocket-move-20261217/cutover.tar.gz` SHA-256 一致。SQLite 完整性、外键、1 用户、1 通行密钥、4 客户端、8 个上传文件及新备份解包核对通过；原 6 份备份在新机同一迁移目录的 `pocketid-backups/`。旧容器已停止，旧备份 cron 已停用。已接受新写入，回退前必须停新端并同步最新数据。

新机证书续期演练通过。旧 IP 经校验证书的 HTTPS 代理到新机，两入口首页 200、发现文档及 JWKS 与迁移前一致。用户待将 `pocket.xcherry.top` A 记录改为 `192.210.248.150`。DNS 收敛后复验通行密钥、主站和其他客户端登录；旧 `www.xcherry.top` 证书还包含 pocket，需在续期前重签保留 www、hermes 的证书并调整旧站点，不能直接删除共用证书。

## 新机、网络和证书

`service` Debian 13、1.9 GiB RAM、1 GiB Swap。NVM 0.40.3、Node 22.24.0、pnpm 9.15.0、Nginx 1.26.3、Certbot 4.0.0。两个 systemd 单元 `chery-backend` 和 `chery-desktop` 使用独立账号、`/usr/local/lib/chery-node22/bin/node`、`/etc/chery/{site,desktop}.env`，开机自启。部署更新需明确重启对应单元，不能依赖 PM2 watch。

EasyTier 2.6.4 新实例 10.2.3.14/24，双端路由确认，现有记录未发现冲突，不代表离线地址清单。`chery-inbound.service` 限制入站，桌面账号阻断访问 10.2.3.0/24，并按 `chery-desktop-egress` 限制控制面。主站 4000、IoT HTTPS 4001 和桌面 4010 只监听回环。`/etc/nginx/sites-available/chery-service` 80 仅供 ACME；443 与 8883 已开放。未开 1883。

Let's Encrypt 签发成功，有效至 2027-03-17 UTC，`certbot.timer` 已启用。手动执行 `/etc/letsencrypt/renewal-hooks/deploy/40-chery` 确认 Nginx 校验重载、受限证书副本和主站重启；443、8883 TLS 1.2 验链、主机名和指纹一致。`certbot renew --dry-run` 成功，日志 UTC 08:36:01。实际设备重连待独立固件交付。

## 双域适配与发布链路

`workspace/frontend/src/api/cloudOrigin.ts` 为主站 API 与长连接地址入口。核对刷新、Chat、云桌面、设备反馈与 OIDC。`workspace/backend/app.js` 限制生产来源，`bin/www` 限制回环，`utils/iotBroker.js` 检查升级请求，`routes/iot.js` 仅发 TLS 参数。独立固件 `2989451` 未实现 TLS，不能作为兼容客户端。

后端发布脚本同时使用 `DEPLOY_HOST` 推送和验版；本地后端 `.env` 已切到 service.xcherry.top:22，显式指定对应身份，SSH 和 rsync dry-run 验证成功。前端发布目标保留。

2026-12-17 Node 22.23.2：前端 492/492、后端 150/150、前端类型和两端构建通过；本轮前端定向 ESLint 通过，全量 `pnpm lint --no-fix` 仍有[既有 V4 问题](../esp01-control/README.md)（8 错误、8 警告）。后续发布脚本 `node --check` 通过。新机 `/var/lib/chery-backend/migration-stage` 仅放隔离构建和生产锁依赖，PM2 7.1.2、SQLite 内存建库、完整性和外键检查通过。暂存目录已清理。正式发布使用手动 systemd 切换，新发布脚本已做语法检查，未重复触发部署。

## 隔离演练与恢复测试

`www` SQLite `.backup` 经 SSH 传入 `service:/var/backups/chery-migration`，两库 SHA-256 相符、完整性及外键通过。副本启动升级 009 → 010 后主库完整、外键无异常，用户 2、设备 1，未删除旧登记。正式切换必须重新取最终快照，停进程后处理 WAL 和 SHM，校验登记、用户、会话与业务记录。

公网版本接口 200，允许 HTTPS www、拒绝 HTTP www（403），其他公网 API 演练阶段拒绝。回环经 HTTPS 测试：登录及桌面预检 200、内部路由 403、未鉴权用户和 IoT 401，桌面 Git 路由缺少 X-Desktop-ID 按契约 400。未执行真实故障回退。
