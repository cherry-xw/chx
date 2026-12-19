# 部署测试与运维入口

本文提供操作材料，不代表已部署或已验收。执行安装、启动、反代重载、SSH 或设备动作前仍须取得用户具体授权；当前结果见[实施计划](../plan/system-desktop-terminal/README.md)。

## 1. 发布与配置预检

1. 在具备两个工作区、根锁和`tools/desktop-notices.cjs`的完整开发仓库执行根 `npm run build:frontend`、`npm run build:backend`。前端发布目录为 `workspace/frontend/dist/`，后端为 `workspace/backend/dist/`；两端均附`desktop-third-party-notices.txt`，须一起发布，范围见[实际依赖许可](technology.md#21-实际采用依赖与许可)。不要运行会推送、递增版本或重载远端的 `deploy` 脚本来代替构建。
2. 本地先按仓库`.nvmrc`执行`nvm use`，后端部署沿用Node22 LTS（允许范围见[后端manifest](../../workspace/backend/package.json)的`engines.node`）、pnpm9.15.0；不因开发机曾使用24而升级生产Node。获得安装授权后，在发布目录执行 `pnpm install --prod --frozen-lockfile`。`better-sqlite3` 含原生绑定，不能复制另一架构或Node ABI的 `node_modules`。构建从根 pnpm 锁导出后端生产 importer（保留同一依赖图），不在构建时联网解析新版本；不要改用无锁的 `npm install`。
3. 认证进程与桌面进程使用**不同 OS 用户、不同 SQLite、不同环境文件**。桌面账号只可写自己的状态目录，不可读站点用户库、JWT 密钥和站点 `.env`。站点配置 `DESKTOP_INTERNAL_SECRET`，桌面配置 `AUTH_INTERNAL_SECRET`，值相同且至少32随机字节；不提交秘密。
4. 以发布包的 [.env.desktop.example](../../workspace/backend/.env.desktop.example) 为模板建立 `.env.desktop`，权限0600；桌面进程只加载该文件或显式`DESKTOP_ENV_FILE`，不读取站点`.env`，显式指定的文件不存在时预检失败。显式设置端口、网站真实 origin、认证内部地址、准入 SSH 目标和绝对 SQLite 路径。配置语义及限额唯一见[架构](architecture.md#5-配置与初始限额)。跨机认证链路使用 TLS 或独立受保护网络，内部接口不公开反代。
5. 在后端发布目录运行 `node desktop/bin/check-config.js`。它只读取配置并输出脱敏摘要，**不监听、不创建库、不连接认证服务或目标机**；通过只证明配置格式正确，不证明 DNS、权限、端口、认证和设备实际可用。

### 1.1 实际发布与后续更新

取得发布授权后，仓库根执行现有`npm run deploy:backend`、`npm run deploy:frontend`；它们各自递增patch版本、构建并rsync上传，后端还会轮询站点`/api/version`。脚本入口见[Monorepo指南](../guides/monorepo.md#后端构建推送与服务端自动重启)。只检查状态时不要重跑deploy。

deploy不安装依赖、不首次配置systemd/nginx，也不重启独立桌面进程；生产主站由 systemd 独立重启，其版本校验通过不代表桌面已重载。依赖图变化时在服务器按本节生产锁安装并验证SQLite绑定；获准更新桌面后须显式`systemctl restart chery-desktop.service`，再检查鉴权、WSS和服务状态。重启会断开现有桌面资源，不以滚动多副本接管代替。

### 1.2 当前生产运维入口

以下为现有部署位置，不是新的默认路径；当前版本、部署结果及限制见[实施计划](../plan/system-desktop-terminal/README.md)。不要据此重复初始化、轮换密钥或覆盖既有数据库。

| 对象 | 入口与边界 |
| --- | --- |
| 浏览器 | `https://www.xcherry.top/#/desktop`；前端静态目录`/var/www/html/` |
| 站点 | `ssh service` 的 `/var/www/chery-backend/`，`chery-backend.service` 以 `chery-backend` 运行，仅 `127.0.0.1:4000`；`/etc/chery/site.env` 为 root 0600，用户库在 `data/chery.db`，数据目录 chery-backend 0700。日志 `journalctl -u chery-backend` |
| 桌面 | `/etc/systemd/system/chery-desktop.service`，用户/组`chery-desktop`，单进程监听`127.0.0.1:4010`；`systemctl status chery-desktop.service`及`journalctl -u chery-desktop.service`查看状态/日志 |
| 桌面环境与状态 | systemd从root0600的`/etc/chery/desktop.env`注入环境，无需读取站点`.env`；`/var/lib/chery-desktop/`为运行账号0700，SQLite为`desktop.db` |
| Node入口 | 桌面使用`/usr/local/lib/chery-node22/bin/node`，由服务器既有同版本二进制安装到低权限用户可执行的位置，不依赖`/root/.nvm/`可读性 |
| 网关 | `service` 的 `/etc/nginx/sites-available/chery-service` 处理 `https://service.xcherry.top`；`www` 的 `/etc/nginx/sites-enabled/chery-mini.conf` 保留经证书验证的 HTTPS 兼容代理；桌面HTTP/WS转发到4010，`/api/internal/`外部固定403；改动须先`nginx -t`，获准后reload |

管理员模式准入由`SSH_ALLOWED_TARGETS`维护。公开版使用`SSH_TARGET_MODE=public`（含已有LAN/隧道/本机路由）及明确的`SSH_PROTECTED_ENDPOINTS`控制面IP+端口清单，并先安装仅作用桌面运行身份的出站规则；不能使用`SSH_ALLOWED_TARGETS=*`代替。升级旧配置时删除非空`SSH_DENIED_TARGETS`，仅把实际内部认证/桌面端点迁入新清单，不迁移整台DNS/站点主机封禁。需要单独运行生产配置预检时，管理员显式传入`DESKTOP_ENV_FILE=/etc/chery/desktop.env`；不要把带秘密的环境正文复制到命令、文档或日志。具体安装与线上结果在本轮验证记录维护，不重复初始化或备份。

出站实现入口为[`public-egress.js`](../../workspace/backend/desktop/deploy/public-egress.js)：管理员显式配置环境文件，先`node desktop/deploy/public-egress.js --check`，再经授权`--apply`。仅创建/原子替换`inet chery_desktop`表的UID output链，不flush其他表、不改input；固定认证IP/端口及`/etc/resolv.conf`内固定DNS有最小例外，其余TCP遵守[端点/元数据保护](architecture.md#公网运行边界)，不再有本机或内网整段拒绝。认证例外只由应用拒绝用户SSH输入，DNS地址其他端口可以SSH。认证/控制面配置变更须同步规则并复验。生产通过[独立oneshot](../../workspace/backend/desktop/deploy/chery-desktop-egress.service.example)及桌面unit的`Requires/After=chery-desktop-egress.service`依赖在桌面启动前恢复规则；oneshot不设`RemainAfterExit`，每次启动桌面重新应用。加载失败时桌面不启动，禁止使用全局`nft flush ruleset`。

生成器适用于当前Debian/Ubuntu布局，显式调用`/usr/sbin/nft`，不依赖桌面受限`PATH`；缺少工具时预检失败并报告原因，不自动安装或放宽规则。

## 2. 启动与反向代理（获得授权后）

- 独立进程：发布目录 `npm run start:desktop`；认证进程仍用原站点入口。导入模块不会自动启动桌面服务。
- 服务托管示例：[systemd unit](../../workspace/backend/desktop/deploy/chery-desktop.service.example)。管理员先核对 Node 路径、运行用户、发布目录、状态目录和环境文件，再安装/启动；同一数据库只能运行一个桌面进程，不用 cluster 或多副本接管内存 SSH 资源。
- 同源 HTTPS 反代：[nginx 示例](../../workspace/backend/desktop/deploy/nginx-desktop.conf.example)。桌面前缀先匹配，WS 精确位置 upgrade，上传不缓冲，下载不全量缓存；HTTP/WS 超时应覆盖长传输。`/api/internal/` 必须拒绝外部访问。访问日志不得记录 Authorization、POST 正文、票据或密码；下载票据不放 URL。
- 停止进程会关闭 SSH/PTY/helper 并把未确认动作保留为 interrupted/unknown；不承诺终止目标上所有子进程。网络 checkpoint 由目标 NM 自身到期处理，停 Web 服务不等于已回滚。

## 3. Ubuntu helper 准备

1. 按[环境采证卡](verification.md#3-目标环境采证卡d00准备)核对 Ubuntu 24 的点版本、架构、账号权限、SFTP 和设备。helper 不可用时 Terminal/SFTP 仍可独立工作。
2. 将发布包内 `desktop/helper/desktop_helper.py` 与 `desktop/deploy/` 一并交给目标管理员，核对来源和摘要；不得从可被普通用户替换的临时目录直接以 root 执行未知脚本。
3. 管理员阅读 [helper 安装脚本](../../workspace/backend/desktop/deploy/install-ubuntu24-helper.sh)，先运行 `--dry-run`；只有明确授权后运行 `--apply`。安装器不安装 apt 包、不改 renderer/polkit、不启用服务、不重启网络；固定入口的每级父目录及文件必须由 root 拥有且普通用户不可写，不允许符号链接覆盖。
4. 依赖、权限与人工准备方法见[系统能力规格](system-helper.md)。不要为让按钮可用而安装 GUI、赋予免密全域 sudo、开放任意 D-Bus 权限或将 helper 作为 root 常驻服务。音频须在实际 SSH 用户的 PipeWire/WirePlumber 会话验证；root 安装器不能代替该账号的能力测试。
5. 安装完成后，由实际 SSH 账号执行固定入口的 `hello`/只读检测，或在桌面点“重新检测”。记录 helperVersion、protocolVersion、providerVersion 和 reasonCode；缺依赖/没硬件/无权限须分别解释。安装失败可移除本次**已核对清单中的文件**，不递归删除未知目录。

## 4. 故障、备份与恢复

- Git 页提示接口未匹配：先对比回环 `127.0.0.1:4010` 与线上 HTTPS 的同一路径 `POST /api/desktop/connections/route-check/git/status`。发送空 JSON，不带 Authorization、Cookie 或 `X-Desktop-ID`；命中当前路由时返回 `400 INVALID_INPUT`（字段 `X-Desktop-ID`），在鉴权和 SSH 执行前结束。回环返回路由兜底 404 时，核对 systemd `ExecStart` 指向的发布目录及启动时间；若只有 HTTPS 404，查反代路径与上游。若两处均命中但页面仍失败，从 Network 核对页面实际请求的方法、地址及响应 JSON，不索取凭据。发布包含新路由不等于进程已加载，见[独立服务更新流程](#11-实际发布与后续更新)；本机模式另核宿主核心和在用扩展。不要重发 Git 写操作或改用交互终端绕过。
- 数据库备份：仅在取得具体备份授权后执行；停止桌面进程后备份 SQLite 及必要 WAL/SHM，或用 SQLite 一致性 backup API，不在运行中只复制主 db。保留档案、信任、任务和临时文件台账，不复制 Token/SSH 凭据；发布本身不意味着允许随意备份。
- 文件保存/上传出现 unknown：重新连接同一目标，重新 stat/读取内容核对；不凭 HTTP 超时自动重传。只清理台账登记且属于该目标/账号的临时文件，保留原错误与 cleanupPending。
- 网络 unknown：保留原浏览器站点会话，重连**同一指纹/账号/主机/端口**，在任务中心核对 checkpoint；仍存在时选择确认或回滚，已不存在时先经独立通道核对现状，再显式人工收口。该操作只解除互斥，任务仍 unknown，不表示回滚或保存成功。
- 原站点会话已失效：新 sid 不接管旧事务。管理员先经独立通道检查目标 boot ID、NM unique owner、checkpoint path/Created 及实际联网状态；只要原 checkpoint 仍可能存在就不得解锁。保留原数据库与任务证据，不删库/删除信任来“修复”。当前没有绕过 sid 的在线管理 API；需要管理员离线恢复时先停止桌面进程、备份并审批具体台账修改，不能靠重发原网络动作恢复。
- 所有网络测试需独立串口/控制台/第二链路，远端 Web/SSH 本身不算救援通道。全局 Wi-Fi 开关无可靠独立恢复保护，继续禁用；不把缺保护绕过去作为验收。

## 5. 部署后检查

按[需求验收矩阵](verification.md)和[本轮人工操作卡](../plan/system-desktop-terminal/verify/manual-final.md)执行。先身份/只读，再临时测试目录写入，最后才经专项授权测试网络、蓝牙和音频。每项记录版本、输入、实际结果、错误/恢复和执行人；失败项修复后复验，未经 wan 批准不进入最终验收或删除计划。
