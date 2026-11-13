# 04 共享核心构建与 Windows 便携交付

> 开发中的执行规格，实际完成/验证状态见[入口](README.md)。本文独占构建输入、产物、托盘实现方向与用户操作材料；本地配置/身份规则见[01](01-core-host.md)，协议见[02](02-bridge-protocol.md)。

**当前交付边界：** 本页主体为原extension构建规格，共享核心/来源/闭包/Job监管仍适用；扩展ID/菜单/安装步骤只约束含扩展对象。用户最新要求去本地网页，旧web/combined静态装配及账号菜单退出交付，源码待撤下，依赖核对见[07](07-desktop-web.md)，不能继续沿旧07补齐网页包。

API-only网页SSH映射的能力配置/移除静态依赖见[08第10节](08-direct-connection.md#10-配置构建托盘与迁移)：方向/每映射密钥已选，整体细化待确认，尚未实现。不能提前用不存在的参数，也不能因退出的独立网页许可/扩展ID缺口机械阻塞映射包；实际入包依赖仍须合法可追溯。

后端先行的原生映射列表/编辑、逐条启停/删除、密钥及saved/effective生命周期见[08第10.3–10.7节](08-direct-connection.md#103-后端先行的交付边界与现有菜单事实)，尚待整体确认/实施；不是保存后整服务重启，下方原扩展菜单不代表已有映射管理。

## 1. 不打包整个网站后台

本地包带入backend拥有的桌面核心与生产依赖闭包；不需要站点登录路由、OIDC服务、网站用户库、JWT秘密、PM2、nodemon、云systemd/nft脚本。已有`workspace/backend/scripts/build.js`导出的是完整云发布包，含这些站点/部署入口，**不直接作为本地包模板运行**；复用其锁文件/许可处理思路，增加桌面核心导出目标。

首版保持CommonJS源码目录，少一次bundle转换，降低动态require/原生binding破坏风险。用户不在意目录内部有几个JS文件；免安装以解压双击可用为准，不追求SEA或单JS/单EXE。

### 1.1 backend核心导出

新增`workspace/backend/scripts/export-desktop-core.js`，backend package script `build:desktop-core`；根命令 `build:desktop-core`转发该包。输出仅`workspace/backend/dist-desktop-core/`，不会删除现有dist或workspace。输入为固定源码基准、根pnpm锁和后端manifest。

导出白名单：`desktop/app.js`、`desktop/config.js`及新增共享config/policy模块、`desktop/auth/`、`desktop/db/`、`desktop/files/`、`desktop/ssh/`、`desktop/system/`、`desktop/tasks/`、`desktop/utils/`、`desktop/ws/`。helper源/安装材料只在确需作为目标安装资料时放独立`target-helper/`附录，不作为Windows本机程序执行。排除`desktop/bin/www.js`云启动、`desktop/deploy/`生产控制脚本及任何`.env`、data、*.sqlite、日志/测试。

不能靠白名单一次写死后漏掉新依赖：导出测试从入口加载并检查所有相对require在包内可解析；新增核心文件时同步白名单/依赖闭包/测试。尽可能抽取纯共享默认配置，不复制config默认常量到local-runtime。

输出`core-manifest.json`：schemaVersion、desktopProtocolVersion、backendRevision、toolingRevision、dirty、源文件SHA256清单、根lockSHA256、backendManifestSHA256、productionManifestSHA256、productionLockSHA256、依赖清单/解析版本、生成时间。开发允许`dirty:true`且明显标记“仅本地验证”；正式发布拒绝backend或根构建工具dirty/缺版本来源。不是把HEAD写进manifest就证明未跟踪核心已包含，必须核对文件清单与内容hash。

## 2. 依赖与可重现装配

当前直接依赖至少核对express、cors、ssh2、ws、better-sqlite3、nanoid、busboy及核心实际require；传递依赖由锁文件导出，不能只复制七个顶层目录。动态/可选依赖也列入说明：ssh2可选CPU加速模块缺失不能静默改认证/算法行为，若采用无加速运行须验证并记录性能边界。

Node沿现有backend `engines >=22.12 <23`与`.nvmrc`基线，**发布时固定一个实际验证的22.x补丁**与Windows x64官方包SHA256，不使用latest下载链接构建不可复现产物。原生better-sqlite3必须匹配win32/x64及该Node ABI；在Windows构建或经证明可用的对应预构建绑定上装配，不能从Linux node_modules拷贝。

首版依赖装配规则（源码入口见第3节，验证状态见计划检查点）：

1. backend导出精确生产manifest/独立importer锁，不改变解析版本；共享`buildProductionLockfile`能力可提取复用，不能让本地脚本以宽泛semver重新求解。
2. 在Windows构建机新staging目录，用固定pnpm和锁执行生产依赖安装；获取原生预构建包/必要编译工具只发生在构建机且需相应授权。
3. 按精确锁的生产依赖图核对已准备安装树，再物化为普通文件；包内不保留pnpm链接/Windows绝对junction。安装树的当前锁、生产安装标记、实际包版本及每条可达依赖均须匹配输入，缺失可选依赖单独记录，不以顶层版本检查代替闭包核对。
4. 在仓库之外的独立目录禁用系统Node/npm PATH，仅用随包node执行模块加载、SQLite临时库读写关闭、ssh2/ws导入；再在干净目标机实际启动。
5. 第三方许可按实际装配闭包收集，现有根`tools/desktop-notices.cjs`可扩展使用；加入Node、原生库与启动器依赖许可/NOTICE，不能仅列包名。

构建失败不回退到用户首次启动时`npm install`，不把安装包下载隐藏在运行时。缺原生绑定/架构错误在打包验证阶段失败；最终用户不安装Go/C编译器/Node/npm。

核心和宿主装配输入使用封闭的相对路径/hash清单：拒绝未列入清单的文件、链接/特殊文件、路径逃逸和大小写冲突；清单本身不自hash。核心清单同时记录导出production manifest/lock的hash。新输出须与源码、核心、依赖、Node及launcher等输入互不包含，校验在创建输出前完成；不允许将构建输入目录作为输出祖先或子目录。

共享构建检查入口为根`tools/desktop-build-integrity.cjs`（封闭清单/路径/来源）及`tools/desktop-production-lock.cjs`（pnpm9生成的registry包图）。锁读取器不作为通用YAML解析器；遇到别名、tarball或格式变更明确拒绝，先评审适配而非猜测依赖。Windows生产安装树及这些格式约束仍须在LC06实际装配中验证。

## 3. 本地项目与发布目录

local-runtime实现入口：`src/`（01）、`launcher/`（原生托盘）、`scripts/build-core-input.cjs`（核心清单检查）、`scripts/build-runtime.cjs`（无副作用装配）、`scripts/package-win.ps1`（Windows发布入口）、`tests/`、`release/README.md`（构建输入与操作说明）。源码存在不表示发布已通过。

发行ZIP内容约定：

```text
CheryLocalRuntime-win-x64/
  CheryLocalRuntime.exe           Windows GUI托盘入口
  runtime/node.exe               固定版本官方Node
  app/main.cjs                   本地宿主入口
  app/...                        local-runtime宿主模块
  core/desktop/...               从backend导出，不手工改
  node_modules/...               Windows生产依赖闭包
  build-info.json                宿主/核心/Node/扩展配置来源
  config.defaults.json           非秘密默认值/允许网站/扩展ID
  licenses/...                   实际第三方许可
  使用说明.md                    当前包对应的操作与限制
```

发布包中的`core`是构建产物，不在local-runtime源码下修改。生产路径从exe/app文件位置计算，cwd可任意；用户数据按01固定在LOCALAPPDATA，不写Program Files或ZIP旁边。默认不设开机自启、不安装Windows服务、不注册Native Messaging、不要求管理员权限，不修改防火墙开放LAN。

`build-info.json`至少记录runtime/extension桥版本、backendRevision/coreManifestHash、localRuntimeRevision、toolingRevision、Node版本/ABI/架构、锁hash、实际固定Go补丁版本、launcher依赖版本与hash、extensionId、allowedWebOrigins、默认port。不得放私钥/配对token/用户数据。分发ZIP生成SHA256SUMS；相同版本不同内容必须重新编号，不覆盖同版本文件假装未变。

## 4. Windows启动器/托盘实现方向

### 4.1 工程选择与依据

采用小型Go GUI启动器，托盘使用`fyne.io/systray`（仅托盘库，不引入完整Fyne GUI）。候选锁定`v1.12.2`（commit `fd428cd3214656deb9ecfd5691a8324ae669156d`），其Windows实现及`golang.org/x/sys v0.15.0`已只读核对；候选锁不构成平台验证。2026-11-08已查维护者[README](https://github.com/fyne-io/systray#readme)和[Apache-2.0 LICENSE](https://github.com/fyne-io/systray/blob/master/LICENSE)：支持Windows通知区域，`-ldflags -H=windowsgui`隐藏主程序控制台。具体Windows构建链仍须验证，不能把Linux交叉编译等同实机可用。

选此方向是为了把托盘/进程管理限制在一个小原生程序，Node承担全部业务。若LC01发现该库无法满足键盘菜单/退出要求，回到启动器选型；不能未经确认改成Electron整套桌面或另写SSH逻辑。

### 4.2 启动器动作与进程监管

- 用Windows命名mutex实现同一OS登录用户/数据目录单实例；名称由规范dataDir摘要及用户SID构成，避免不同Windows用户互相占用。先取得mutex再启动Node；第二次启动提示“已在通知区域运行”后退出，不发任意未认证HTTP关闭命令。
- 解析exe所在目录，检查node/core/build-info完整性；以argument数组启动固定node.exe和app/main.cjs，禁止拼shell命令；工作目录设包根，中文/空格路径须通过。
- 子进程创建时隐藏控制台，stdio管道传协议，stderr写有界日志；父进程GUI subsystem并不能单独保证子node无黑窗，需相应Windows创建标志。
- 子进程归属带KILL_ON_JOB_CLOSE的Windows Job Object，启动过程避免“Node已跑、job尚未归属”的泄漏窗口；实现时使用可暂停创建/归属后恢复或等效可靠模式，并测试父进程被结束的清理。
- 启动器仅信自己创建的stdio/进程handle，不只凭PID数字杀进程；句柄/管道生命周期finally关闭。Node收到stdin EOF主动stop；Windows不依赖POSIX SIGTERM完成正常退出。
- ready超时15秒：报告实际阶段/日志入口并清理本产品子进程，不假启动成功。启动失败默认无自动重试，用户修正后再启动。

### 4.3 托盘菜单与可访问操作

| 菜单 | 启用/动作 | 失败/取消 |
| --- | --- | --- |
| 状态：启动中/运行中/停止中/失败 | 不可点击；显示当前版本、端口及活动连接数的简短tooltip | 未ready不显示正常连接标记 |
| 打开SSH网页 | ready或失败都可打开固定网站入口，默认浏览器 | 无默认浏览器时明确错误，不启动任意远端command |
| 配对浏览器（复制配对码） | ready；IPC生成并复制一次性码 | 复制失败明确提示，码不进入日志 |
| 管理配对 | ready；子菜单列label和短ID，选择“撤销…” | 原生二次确认，说明结束该浏览器全部连接；取消不动 |
| 打开日志目录 | 仅固定用户数据logs | 不接受来自网页的路径 |
| 退出 | 任意阶段可用，ready有活动资源时先确认 | 确认后01退出顺序；10秒超时仅结束本产品job |

使用Windows原生通知区域菜单/对话框；鼠标左/右键均可找到菜单，键盘Win+B进入通知区域、方向键/菜单键/Enter可打开并执行退出，Esc取消。Explorer重启后图标恢复纳入验收；系统可能折叠图标，用户选择常显，程序不强制更改系统设置。

## 5. 固定扩展ID与插件打包

扩展build输出`workspace/browser-extension/dist/`和可解压ZIP：manifest.json、service-worker.js、options.html/options.js/options.css、图标及必要许可；无node_modules、测试、source secrets、远程JS。Chrome要求manifest.version为合法数字段，展示语义版可用version_name；版本号不要直接复制backend版本。

正式扩展构建同样要求扩展和根构建工具的干净提交，build-info记录两者revision、配置hash及封闭文件hash。`--allow-dirty`只允许生成显著标记的本地验证快照，不把未提交源码伪装成可追溯正式包。

固定ID流程：LC01一次性生成用于开发加载标识的RSA公钥（SPKI DER base64），写入公开构建配置/manifest.key，由公钥hash确定ID，再实际加载两份不同路径的包核对ID相同。公开key不是鉴权秘密；只依靠“ID难猜”不够，本地仍须配对。首版不做CRX签名/商店发布，不需要把私钥带进包；如果保留生成私钥，仅由用户指定位置保管，永不入Git、日志或README。官方[key说明](https://developer.chrome.google.cn/docs/extensions/reference/manifest/key?hl=en)确认该字段用于固定解压扩展ID，实际生成/加载须LC01验证。

公开配置唯一维护在根`config/desktop-local-public.json`；当前v1源码仍含bridgeVersion、公钥/ID、allowedWebOrigins、defaultPort、websiteUrl，扩展生成/派生ID校验及网站URL归属不得放宽。不存在时主站注入null保留云端构建，含扩展对象明确失败。08映射发布拟升级同一源的能力分区，实施前同步AGENTS/工具/消费者；不造第二份源配置，不为无扩展映射包捏造ID，旧combined网页交付退出。

## 6. Monorepo接入与命令

两个新增项目已有manifest/源码，但worktree仍unborn且未提交。Git提交权限单独确认；不能在根用git add workspace误以为提交了项目。新增分支正式可拉取前，setup不能从空ref自动恢复它们。

根`pnpm-workspace.yaml`已加入两个项目；`scripts/setup.mjs`登记可选项目并在显式选择缺失分支时拒绝恢复，不凭空初始化；保留esp8266既有工作不纳入npm安装。根package及各项目脚本已配套，统一入口如下：

| 命令 | 责任 | 副作用边界 |
| --- | --- | --- |
| `npm run build:desktop-core` | backend导出核心 | 只写自己的dist-desktop-core |
| `npm run build:browser-extension` | 编译/校验扩展包 | 不启动Chrome/安装扩展 |
| `npm run build:local-runtime` | 装配宿主JS、核心和元数据 | 不启动监听、不自动安装依赖/下载Node |
| `npm run package:local-runtime:win` | Windows构建launcher并装配已准备Node/依赖 | 非Windows明确不支持；不偷偷跨编译伪称通过 |
| `npm run test:browser-extension` | schema/Port/队列/downloads模拟 | Node内存/并发保护，不能裸跑 |
| `npm run test:local-runtime` | 配对/生命周期/策略/产物检查 | 与现有测试一样显式替身/临时目录；不启动用户常驻服务 |
| `npm run type-check:browser-extension` | tsc无输出校验 | 无运行时副作用 |

以上源码入口已建立并登记AGENTS及项目README；依赖统一安装/冻结锁检查、真实配置、干净来源和Windows工具链仍须在对应命令前准备，不能把入口存在视为已构建通过。所有node --test命令保留`--max-old-space-size=1024 --test-concurrency=2`，根与子包路径一致。新增build命令不调用deploy、不递增线上版本、不修改生产环境。

## 7. 必须随包完成的用户操作手册

### 原扩展对象的安装和首次连接

1. 检查Windows 11 x64、Chrome≥148及两包版本匹配；解压本地包到稳定目录，不直接在ZIP里运行。
2. 双击CheryLocalRuntime.exe，在通知区域找到图标，状态为运行；图标折叠时在系统通知区域展开寻找。
3. 解压扩展包到稳定目录，Chrome打开`chrome://extensions`→开发者模式→加载已解压的扩展程序→选择manifest所在目录；核对扩展ID与发布说明。
4. 托盘选择复制配对码；打开扩展详情的扩展选项，确认端口、粘贴配对码并配对，成功后字段清空。
5. 打开原网站SSH配置页，选择本机直连并检测；保存或选现有档案→去登录→确认主机指纹→进入原密码页登录。
6. 用终端/文件等原功能；解释云档案保存位置与本机连接方式区别。

映射包的新建/密钥/启停及网页直连步骤由08维护，待实施后写入实际随包说明；不复用本节配对步骤当作映射前置，不再生成本地网页安装说明。

### 日常退出、撤销、更新

- 只关闭终端窗口：沿原关闭确认，只结束其PTY。
- 关闭SSH页签：处理草稿/队列/任务，再释放该页面会话；托盘仍运行供其他页面使用。
- 退出本地程序：托盘退出/有活动资源时确认，全部本地SSH断开；不承诺结束远端nohup/tmux。
- 撤销配对：扩展解除自身或托盘管理配对；旧浏览器页面立即失效，下次重新配对需重新核主机信任。
- 更新：先处理草稿/任务并退出本地程序，关闭旧扩展页面上下文，替换可执行目录、保留LOCALAPPDATA数据；在原稳定扩展目录更新文件并于管理页重载，固定ID保持。重载会断连接，需重新SSH登录。
- 不原地覆盖运行中的node/native绑定，不在运行中复制SQLite文件；旧版本如不支持新schema，不自动降级/删库恢复，提示使用支持版本。
- 删除程序目录只删除可执行文件，不自动删除用户数据；彻底清理前退出并明确说明将删除配对/主机信任/任务元数据的用户数据路径，用户自行确认后操作。

### 必须列出的故障排查

端口占用/不一致、系统架构错误、Node/SQLite依赖缺失、数据库损坏/不可写、扩展ID变化、Chrome过旧、配对码过期、配对被撤销、网站origin不符、downloads权限/保存失败、SSH本机不可达、指纹变化、helper缺失。每项写现象→实际错误码/日志位置→用户可执行修复→会否丢会话，不能统一“重装试试”。已保存文件错误正文风险按02说明，不教用户关闭浏览器安全策略或跳过指纹。
