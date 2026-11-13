# SSH 桌面本轮自动验证

本记录区分本地自动检查、真实本地监听和已授权生产发布检查；均不代替真实Ubuntu目标、设备动作或浏览器人工验收。恢复和权限唯一见[总任务](../README.md)，人工与设备项目见[操作卡](manual-final.md)。

网络模块最新本地证据见[P-18R3](#p-18r3-设置接口分组与原位详情2026-11-13)，R2、R1及已发布P-18对象保留历史记录；P-17、P-16及[P-14历史整合对象](#p-14-文件交互与会话缓存2026-11-08)分别记录，不将旧版全量/构建结果用于最新源码。本地自动结果不是生产匹配、浏览器或SSH验收。

## P-18R3 设置接口分组与原位详情（2026-11-13）

按用户“可以”批准的[19.1增量](../interaction-design.md#191-用户目标与当前缺口)完成设置专属分组、卡片内部单项展开/收起与顶部更多信息。正式行为见[网络规格](../../../desktop/system-helper.md#基础网络查看)及[设计语言](../../../desktop/DESIGN.md#设置任务与诊断)；不改托盘/磁贴的共享筛选、无线读取或切网保护。仅修改`NetworkInfoPanel.vue`、`networkPresentation.ts`和对应两份测试及文档，不改版本、依赖、锁或后端；未发布、启动/重启服务、提交/推送或访问真实SSH，不包含P-15/D09最终综合验证。

首轮局部网络验证为52/57通过、5失败（退出1），均因新增测试helper将模板尾随空白作为按钮查找名，且数量文本断言未trim；修正测试查找/断言后58/58通过（含新增路由重分组/身份复位用例），没有以删除失败测试解决。随后补齐明确有线/Wi-Fi介质保留例外，并对最终对象执行下表验证；早期类型检查另退出0，生产构建再次含类型检查。

环境为Linux x64、已有Node v22.23.2、Vite8.3.4；命令前置`PATH=/home/chery/.nvm/versions/node/v22.23.2/bin:$PATH`。根HEAD为`6487e8f7c22d6f53822d589189c943aaf694ab16`、frontend HEAD为`050384990af13237112dac49d64a3760369bb069`，均含未提交共享修改；共享前端版本已为`1.0.30`，非本轮递增。验证前`2026-11-13T03:12:36.881Z`与后`03:13:25.696Z`的源码/输入指纹一致，dist为本轮构建；集合及算法沿[R2的19/9文件及逐文件SHA-256](#p-18r2-网络信息层级与托盘快捷菜单2026-11-13)。公开构建配置仍不存在，不据主站构建推断P-15独立包可用。

| 对象 | 文件数 | SHA-256 |
| --- | --- | --- |
| R3前端源码/测试子集 | 19 | `ed91734df4faf73de3f57a7f0b6fb1864e4296127c7d6a9f7d649b3b9ab38566` |
| frontend全部已跟踪/未忽略未跟踪普通文件 | 204 | `ad397bde4d6a24b42b578988268d02406c7bcfa6a78f2e33656e5806df9f62ab` |
| 根构建输入子集 | 9 | `c2e7f823a5d342bf75b970a9728fbaada8265af5886eaffd34a5ee38c304b32d` |
| frontend本地dist | 97 | `9e6a21367839a8edab1a619dfdfba3d0e2c9990ff6618f386dba7d4df77bacec` |

`DesktopSystemControls.vue`、`WifiConnectionPanel.vue`、`DesktopIcon.vue`三份未修改入口在验证前后聚合SHA-256均为`425306bef13425e0f9f478d6ba835aebcebd0817e5b00ecb111c1d2752580128`；这是本轮对象边界证据，不是与旧R2或生产对象相同的声明。

| ID | 工作目录 / 命令 | 结论 | 退出码与关键证据 |
| --- | --- | --- | --- |
| 18R3-V1 | 根：`node --max-old-space-size=1024 --test-concurrency=2 --test --test-reporter=spec --test-name-pattern='network:\|network presentation:\|system identity:\|task identity:\|tray\|preferences\|taskbar' workspace/frontend/tests/desktop/files-app.test.mjs workspace/frontend/tests/desktop/network-presentation.test.mjs workspace/frontend/tests/desktop/contracts.test.mjs` | 通过 | 0；72/72，含新增6项：设置分组不丢数据/不修改共享筛选、有线/Wi-Fi及默认路由虚拟/多路径与未知类型保留、系统数量/折叠、全虚拟空常用、原位DOM归属/单卡切换收起/顶部增强内容、路由重分组及身份复位；展开卡内恢复全部地址、不额外读取，增强懒读/缓存/刷新失效/设备替换及迟到隔离保持；R2托盘30秒/手动扫描/密码保留及切网风险/checkpoint回归通过 |
| 18R3-V2 | frontend：同V1去掉文件路径`workspace/frontend/`前缀 | 通过 | 0；同72/72，根/子包registerHooks解析一致，不重复计数 |
| 18R3-V3 | 根：`node --max-old-space-size=1024 --test-concurrency=2 --test --test-reporter=spec workspace/frontend/tests/desktop/shell-component.test.mjs workspace/frontend/tests/desktop/overlay-host.test.mjs` | 通过 | 0；26/26，与V1去重98项定向通过；共享主题/菜单/入口及托盘偏好保持，不声明全量前端通过 |
| 18R3-V4 | 根：`npm run build:frontend` | 通过 | 0；含`vue-tsc --build --force`与Vite生产构建，1971模块、97文件，产物在忽略的`workspace/frontend/dist/`；未部署 |
| 18R3-V5 | `npm run plan:lint`、本项文档链接/锚点/可达性及根/前端差异检查 | 通过 | 0；计划3项/3目录、0阻断/0待核对；8份文档341处本地链接/锚点有效且均从docs总入口可达，27份源码/测试/文档（含未跟踪）无空白/冲突问题，根/前端`git diff --check`通过；未提交，不将静态检查当人工验收 |

非DOM renderer保持parent不可枚举、remove置空及原始值断言；远端/Element Plus替身不能证明真实浏览器焦点、六主题、窄窗或硬件/权限/切网。没有新增临时文件，stdout由工具管理，唯一生成产物为忽略的前端dist；未改/重测后端或无关文件/编辑器在途功能。人工条件及下一执行人见[N18卡](manual-final.md#p-18-网络信息与分项降级复验)，新对象环境及真实目标/无线动作授权未具备。

## P-18R2 网络信息层级与托盘快捷菜单（2026-11-13）

按[19.1增量](../interaction-design.md#191-用户目标与当前缺口)及本轮托盘补充指示完成本地实施，正式行为见[网络规格](../../../desktop/system-helper.md#基础网络查看)和[外壳规格](../../../desktop/shell-ui.md#1-路由与页面结构m-03--r-shell)。设置/磁贴/诊断不周期读取；托盘仅打开时每30秒更新已知列表，手动刷新才显式扫描并有界补读。当前真实helper未提供`networkSwitchTransactionVersion=1`，开关按真实状态显示且禁用；模拟可用分支通过不证明实机开关可用。本轮不改后端、版本/依赖/锁，不发布、启动/重启、提交/推送或访问真实SSH；不包含P-15/D09最终综合验证。

首轮57项及类型通过后新增密码保留测试，最新修复前63项为62通过/1失败；恢复时单跑再次复现同一失败（退出1）：同设备/网络刷新后`unfinished-password`变为空。原因是getter每次返回新数组，被watch误当作身份变化。改为多source逐项比较网卡ID/网络ID/安全类型；增加同网络密码/记住偏好保留及设备变化、安全类型变化、所选网络消失的清密反向用例，修复后结果如下，未抹去原失败或沿用修复前构建。

环境为Linux x64、已有Node v22.23.2、Vite8.3.4；命令前置`PATH=/home/chery/.nvm/versions/node/v22.23.2/bin:$PATH`。根HEAD为`6487e8f7c22d6f53822d589189c943aaf694ab16`，frontend HEAD为`050384990af13237112dac49d64a3760369bb069`，均含未提交共享修改，前端版本`1.0.28`非本轮递增。验证前`2026-11-13T02:18:21.021Z`与后`02:19:16.428Z`下列源码/输入指纹一致，dist为修复后构建；算法沿[逐文件SHA-256及相对路径排序](#对象与环境)。

| 对象 | 文件数 | SHA-256 |
| --- | --- | --- |
| R2前端源码/测试子集 | 19 | `b2dd618b557e49c670d6490c7527211d30bddb756c50b00ef4ab82acd5d2f9af` |
| frontend全部已跟踪/未忽略未跟踪普通文件 | 204 | `d4e804d54c1fb8d7a865beeba75224190038337b32b792246f9e7c2fd9ffa25c` |
| 根构建输入子集 | 9 | `c2e7f823a5d342bf75b970a9728fbaada8265af5886eaffd34a5ee38c304b32d` |
| frontend本地dist | 97 | `82890b9e7e6ceacb24ecc9d777a0ff3af72130ae94fcb55732ea43baa425e43a` |

19文件集合为R1的17文件另加`shell/DesktopIcon.vue`与`shell/NetworkInterfaceTags.vue`（均相对`workspace/frontend/src/features/desktop/`）；完整R1集合见[历史对象](#p-18r1-网络读取与托盘wi-fi修正2026-11-13)。根9文件为`.nvmrc`、`package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`及`tools/`的`desktop-build-integrity.cjs`、`desktop-local-config.cjs`/`.d.cts`、`desktop-notices.cjs`/`.d.cts`；公开构建配置不存在，主站仍可构建，不证明P-15扩展或独立包可用。

| ID | 工作目录 / 命令 | 结论 | 退出码与关键证据 |
| --- | --- | --- | --- |
| 18R2-V1 | 根：`node --max-old-space-size=1024 --test-concurrency=2 --test --test-reporter=spec --test-name-pattern='network:\|network presentation:\|system identity:\|task identity:\|tray\|preferences\|taskbar' workspace/frontend/tests/desktop/files-app.test.mjs workspace/frontend/tests/desktop/network-presentation.test.mjs workspace/frontend/tests/desktop/contracts.test.mjs` | 通过 | 0；66/66，三尺寸信息预算/不重复IP、Tag与DNS归属/缺值、前置设备字段、异形icon/有线与无线分层/顶部导航及无底部按钮、短不可用文案；30秒开关生命周期/忙碌跳过/不扫描、扫描有界/关闭、密码保留与真实变化清密、风险/checkpoint及身份/迟到隔离均通过 |
| 18R2-V2 | frontend：同V1去掉文件路径`workspace/frontend/`前缀 | 通过 | 0；同66/66，根/子包registerHooks解析一致，不重复计数 |
| 18R2-V3 | 根：`node --max-old-space-size=1024 --test-concurrency=2 --test --test-reporter=spec workspace/frontend/tests/desktop/shell-component.test.mjs workspace/frontend/tests/desktop/overlay-host.test.mjs` | 通过 | 0；26/26，与V1去重92项定向通过；共享主题/菜单、开始磁贴路由、托盘显隐及身份回归保持，不声明全量前端通过 |
| 18R2-V4 | 根：`npm run build:frontend` | 通过 | 0；修复后重新执行，含`vue-tsc --build --force`及Vite生产构建，1971模块、97文件，前端dist及许可通知；不是部署 |
| 18R2-V5 | `npm run plan:lint`、本项本地文档链接/锚点/可达性及根/前端差异检查 | 通过 | 0；计划3项/3目录、0阻断/0待核对；9份文档337处本地链接/锚点有效且均从docs总入口可达，28份源码/测试/文档（含未跟踪）无空白/冲突问题，根/前端`git diff --check`通过；未提交，不将静态检查当作人工验收 |

本轮非DOM renderer保持parent不可枚举、remove置空及原始值断言；远端/Element Plus适配器不能证明实际浏览器弹层、焦点、六主题对比度或真实硬件/权限/切网。未重测后端和无关文件/编辑器在途工作。stdout由工具管理，无新增临时文件；唯一生成产物为忽略的前端`dist/`。真实验收条件及下一执行人见[N18卡](manual-final.md#p-18-网络信息与分项降级复验)，当前线上完整对象未重新核查。

## P-18R1 网络读取与托盘Wi-Fi修正（2026-11-13）

按用户发布后反馈继续本地修正，设计及授权见[19.1](../interaction-design.md#191-用户目标与当前缺口)。取消网络周期读取（包括诊断/混合控件），首次/手动/操作结果更新仍读取；接口排序/低价值地址收起但保留全部入口，字段小块、开始/托盘核心IP、网络托盘一次迁移、共用Wi-Fi点击密码连接及独立诊断均已实现。扫描只在显式请求后有界补读，关闭菜单或身份变化停止，保留风险确认/checkpoint，不自动扫描或无保护切网。

环境：Linux x64、已有Node v22.23.2，npm命令前置`PATH=/home/chery/.nvm/versions/node/v22.23.2/bin:$PATH`；工作区仍为根`monorepo@6487e8f`及frontend`frontend@0503849`上的未提交共享内容。本轮不改后端、依赖/锁或版本，不启动/重启/部署、提交或访问真实SSH；不是P-15/D09最终综合测试。stdout仅保留工具输出，无新增临时文件；唯一生成产物为忽略的前端`dist/`。

于`2026-11-12T16:02:20Z`（北京时间11月13日）采集本项17份前端源码/测试子集：`src/api/desktop.ts`、`src/stores/desktop.ts`、`src/features/desktop/shell/`下`DesktopSystemControls.vue`、`DesktopTaskbar.vue`、`NetworkInfoPanel.vue`、`NetworkFields.vue`、`WifiConnectionPanel.vue`、`networkPresentation.ts`、`desktopPreferences.ts`、`systemGuidance.ts`、`apps/`下`SettingsApp.vue`/`TasksDiagnosticsApp.vue`及`tests/desktop/`下`files-app`/`contracts`/`shell-component`/`overlay-host`/`network-presentation`五份`.test.mjs`。采用原P-18逐文件hash＋相对路径排序算法，子集SHA-256为`cbe398dad7de4492288ffadf1795ee56c2cd852ecfe5bdfc9e857f340a1c4595`；本地dist共98文件，SHA-256为`b0106ad15245586cab62fd8b5d74e585bf0fd35f223d26f77378cf9edb505be9`。不是整个源码工作区或线上指纹，版本号仍1.0.26但内容未发布。

| ID | 工作目录 / 命令 | 结论 | 退出码与关键证据 |
| --- | --- | --- | --- |
| 18R1-V1 | 根：`node --max-old-space-size=1024 --test-concurrency=2 --test --test-name-pattern='network:\|network presentation:\|system identity:\|task identity:\|tray\|preferences\|taskbar' workspace/frontend/tests/desktop/files-app.test.mjs workspace/frontend/tests/desktop/network-presentation.test.mjs workspace/frontend/tests/desktop/contracts.test.mjs` | 通过 | 0；46/46（含相邻偏好用例），覆盖首次读取/30秒不轮询/手动防连点、混合控件与诊断、排序/内网与全部数据、字段块、核心IP、密码字节/开放与EAP、异步扫描有界/关闭、任务状态触发读取及迟到身份隔离 |
| 18R1-V2 | frontend：同V1去掉路径的`workspace/frontend/`前缀，增加`--test-reporter=spec` | 通过 | 0；同46/46，registerHooks与新增纯函数在根/子包解析一致 |
| 18R1-V3 | 根：`node --max-old-space-size=1024 --test-concurrency=2 --test workspace/frontend/tests/desktop/shell-component.test.mjs workspace/frontend/tests/desktop/overlay-host.test.mjs` | 通过 | 0；26/26，含真实托盘右键网络项、拖拽/显隐及开始/外壳/共享主题/身份安全回归；与V1去重后72项定向通过，不声明全量前端通过 |
| 18R1-V4 | 根：`npm run build:frontend` | 通过 | 0；含Node22 `vue-tsc --build --force`与Vite8.3.4，1968模块、98文件及许可通知；无服务启动，不是部署 |
| 18R1-V5 | `npm run plan:lint`、本项本地文档链接/锚点/可达性及差异检查 | 通过 | 0；计划3项/3目录、0阻断/0待核对；8份文档323处本地链接/锚点均有效且可达，23份源码/测试/文档（含未跟踪）无空白/冲突问题，根/前端git diff --check通过；首轮发现1处新链接锚点拼写错误，修正后复核 |

P-16历史扩查的5项失败中，托盘集合/容量及任务栏菜单3项在本次需求范围内更新为现行规则，已定向通过；其余`client input rejection`、`new session uses the same desktop`不在本轮修改/运行范围，保留原在途处理，不声称原143项全部通过。非DOM renderer继续保持parent不可枚举、remove置空与仅原始值断言；Element Plus弹层/远端接口为适配器，不能证明实际浏览器开关/焦点/遮挡、六主题对比度或真实Wi-Fi硬件/权限/切网。人工条件与下一步见[N18卡](manual-final.md#p-18-网络信息与分项降级复验)。

## P-18 基础网络信息与分项降级（2026-11-12）

用户以“本地实施（推荐）”批准[19节方案](../interaction-design.md#p-18-network-inventory)。固定SSH只读采集、分项能力、网络设置与按需详情、独立诊断及兼容入口已实现；保留Wi-Fi checkpoint写事务，不新增IP/DNS修改或依赖安装。下列18-V1–V5为本地实施证据，不是P-15或D09最终综合测试。收口后用户要求“直接发布掉”，已完成前端1.0.26、后端1.0.9发布及既有桌面重载；首轮502及站点恢复分别记录，不将失败抹去。不访问真实桌面SSH目标、提交或推送。

对象为根`monorepo@6487e8f`、frontend`frontend@0503849`、backend`backend@3dcfa7b`上的未提交工作区；HEAD不代表未提交内容。本项实现入口见[开发映射](../../../desktop/development.md#2-已接入代码与验证映射)。环境为Linux x64、已有Node v22.23.2；表中`node`为`/home/chery/.nvm/versions/node/v22.23.2/bin/node`，npm命令将该目录前置PATH。此前默认Node下SQLite ABI不匹配，改用已有Node22后通过，未重装或重编译依赖。18-V1–V5无持久运行产物，本次发布新增的两端dist为忽略构建产物；固定采集脚本仅由`sh -n`检查语法及SSH输出替身测试，未实际采集本机或桌面SSH目标网络。

2026-11-12T08:31:58Z本项源码/测试子集指纹如下（不是整个工作区或产物指纹）：各文件内容取SHA-256，子包相对路径默认排序，将`hash + 两空格 + 路径 + LF`拼接再取SHA-256。backend集合为`desktop/system/{networkInventory,systemBridge}.js`与`tests/desktop/network-inventory.test.js`；frontend为`src/api/desktop.ts`、`shell/{NetworkInfoPanel,DesktopSystemControls,DesktopOverlayHost}.vue`、`shell/systemGuidance.ts`、`apps/{SettingsApp,TasksDiagnosticsApp}.vue`及`tests/desktop/{files-app,overlay-host}.test.mjs`，其中shell/apps均位于`src/features/desktop/`。采集后的实施代码未变；本次发布由deploy递增两端package.json版本，另同步文档。

| 子集 | 文件数 | SHA-256 |
| --- | --- | --- |
| backend | 3 | `438fe3b0cba93ccb35059ca5c1b6308507a92d866b23dc227d91ce3cf0053a48` |
| frontend | 9 | `4c25943cff080c914b5054fbda79a95ff2b88721491aebbedfee260ab96d69c1` |

| ID | 工作目录 / 命令 | 结论 | 退出码与关键断言 |
| --- | --- | --- | --- |
| 18-V1 | backend：`node --max-old-space-size=1024 --test-concurrency=2 --test tests/desktop/network-inventory.test.js tests/desktop/system-probe.test.js tests/desktop/network-recovery.test.js` | 通过 | 0；42/42，含24项新采集/桥接回归；无helper/NM仍有接口、多地址/掩码/路由/DNS、永久MAC、ECMP、畸形输出/超时/上限/热替换、并发合并及Wi-Fi恢复保护 |
| 18-V2 | frontend：`node --max-old-space-size=1024 --test-concurrency=2 --test --test-name-pattern='network:\|system identity\|task identity\|guidance' tests/desktop/files-app.test.mjs tests/desktop/contracts.test.mjs` | 通过 | 0；26/26，含15项network真实SFC用例；无NM完整页面、三种磁贴/托盘入口、旧服务端、详情懒读/缓存/刷新、MAC/MTU/速率不被旧详情覆盖、迟到身份/设备隔离及独立诊断/重检乱序 |
| 18-V3 | frontend：`node --max-old-space-size=1024 --test-concurrency=2 --test tests/desktop/overlay-host.test.mjs tests/desktop/shell-component.test.mjs` | 通过 | 0；26/26，实际开始菜单“网络”入口、缺helper/NM不误门控、失败不冒称无网卡及菜单/窗口接线回归；共享六主题令牌色对通过不代替真实页面视觉 |
| 18-V4 | 根：`npm run type-check:frontend` | 通过 | 0；最终网络组件与DTO通过vue-tsc |
| 18-V5 | 根：`npm run plan:lint`；本项文档链接/锚点与三工作区差异检查 | 通过 | 0；计划3项/3目录、0阻断/0待核对；26份源码/测试/文档（含未跟踪文件）无空白/冲突标记问题，14份文档的379处本地链接/锚点有效且均从docs总入口可达；不是已提交或验收证明 |
| 18-V6 | 根：`npm run build:backend`、`npm run build:frontend`；发布目标及生产锁只读核对 | 通过 | 均0；前端含vue-tsc与1961模块，均生成依赖许可；后端包含networkInventory.js。目标为www.xcherry.top现有两目录，远端Node v22.23.2、桌面active/running；生产锁SHA-256与本地产物均为`1458619379fa69a05c3eaea4839090e2f44fc90bb0e27496c6c8c1518ae3aa3a`，无需安装依赖。扩展公开配置不存在不阻断云端主站构建，不声明P-15独立包通过 |
| 18-V7 | 根：`npm run deploy:backend` | 上传完成、首轮版本核验失败；已由18-V8恢复 | 退出1；版本1.0.8→1.0.9，构建/rsync完成，六次/api/version均502。随后PM2进程表为空、站点4000未监听；未在发布前采集站点在线基准，不能断言由本次代码导致。未重复deploy递增版本 |
| 18-V8 | 生产既有目录：`npm run dispose`；独立GET `/api/version`；根`npm run deploy:frontend`及桌面配置预检 | 通过 | 恢复前确认既有.env/非空用户库存在，不创建新库或改配置。既有chery进程以Node22恢复online/watch，GET返回200、status=true、1.0.9；前端deploy退出0，1.0.25→1.0.26并rsync成功。显式DESKTOP_ENV_FILE运行桌面check-config返回valid=true，不访问目标或初始化服务 |
| 18-V9 | 生产：`systemctl restart chery-desktop.service`、状态复查与逐文件SHA-256核对 | 通过 | 重载退出0；2026-11-12 10:16:13 UTC启动，PID38876，active/running，NRestarts=0；站点chery PID37859、online、1.0.9、watch开启、重启计数0。远端后端41文件、前端98文件与本地最终dist逐文件一致；采集器/桥接源码与发布包相同 |
| 18-V10 | 公网HTTPS静态/版本/拒绝路径与WSS探针（10:17 UTC） | 通过 | index、入口JS、网络控件/设置/诊断JS及许可均200且与本地产物匹配；实际版本所在entrance chunk为1.0.26。/api/version为200/1.0.9；未认证profiles及带合法格式X-Desktop-ID的network读取均401，外部内部认证接口403；合法Origin WSS升级101后无效票据返回TICKET_EXPIRED/关闭4001，不允许Origin握手403 |
| 18-V11 | 发布文档收口：`npm run plan:lint`、三工作区`git diff --check`、文档链接/源码指纹核对 | 通过 | 计划3项/3目录、0阻断/0待核对；5份本轮文档167处本地链接/锚点有效且均可达，无空白/冲突问题；两端P-18源码/测试子集指纹与18-V1–V5对象一致。未提交或推送，人工卡/台账/唯一恢复点已同步 |

最终dist指纹按全体普通文件相对路径排序，逐文件内容SHA-256以`hash + 两空格 + 路径 + LF`拼接再取SHA-256；远端逐文件匹配为零差异，不对受保护的.env、数据库或node_modules做镜像删除或产物验收。本次是共享工作区的完整主站构建，不是只上传网络文件；没有额外实施其他在途功能，也不声明它们已通过综合/人工验收。

| 发布对象 | dist普通文件数 | SHA-256 |
| --- | --- | --- |
| backend 1.0.9 | 41 | `708cd97144c81ec8911c21fcf5d2b0f849eea1c88383e1419376beb5e53028f9` |
| frontend 1.0.26 | 98 | `4564451e36ad26152aa373f96bd86fba1a888aab8b584dd95c2d2f3ae7c148d6` |

首轮公网探针错误假定版本位于主入口chunk，且network请求未带必填X-Desktop-ID，检查脚本因此退出1；更正为实际entrance chunk及合法格式请求头后分别200/版本一致与401，不修改服务端或绕过参数校验。WSS只使用无效票据，未签发访客、创建桌面或发起SSH。PM2检查时CLI按自身机制启动空daemon，随后仅按既有ecosystem恢复chery；未执行pm2 update/save、修改开机策略、安装依赖、改生产环境/数据库或备份。桌面重载使用既有unit及其出站依赖，不另改网关或网络规则。

补测曾复现畸形Wi-Fi capability未拒绝、旧Wi-Fi成功/失败覆盖新探测的问题，修正后18-V1全部通过；前端旧测试按表单始终渲染定位，已改为先通过真实“Wi-Fi 连接”按钮展开再验证原安全流程，18-V2通过，不回退默认折叠行为。其余文件/编辑器在途工作及历史失败不在本项中顺带修改；未执行整套前端或P-15最终测试。

人工与真实目标项目仍**阻塞**，下一步与条件见[N18操作卡](manual-final.md#p-18-网络信息与分项降级复验)。本项通过只证明替身/组件和类型结果，不证明真实Ubuntu硬件、权限、解析服务输出、浏览器六主题/窄窗/键盘或实际Wi-Fi切网已验收。

## P-17 弹窗通知、刷新遮罩与线上部署（2026-11-12）

用户授权保留桌面画布顶部断联/工作区级横幅、将所有已打开软件窗口内部顶部横幅通知改为独立模态弹窗（`desktopMessageBox.alert`）、为文件管理器刷新增加内容区半透明旋转遮罩与重复点击拦截、使编辑器“选择保存位置”确定按钮及新建文件内联行保持loading直至远端写入与目录缓存`reconcile`/`statRemotePath`全部完成再关闭、修复桌面映射快捷方式双击打开或空白处点击后选中高亮（`is-selected`）残留的问题，并全量构建部署前后端及重启线上`chery-desktop.service`。

| 检查 / 命令 | 结论 | 实际结果 |
| --- | --- | --- |
| 根目录`npm run test:frontend` | 通过 | 退出0，408/408全部通过；含文件管理器刷新遮罩与重复点击拦截、软件窗口独立弹窗通知、编辑器保存位置选择器loading直至保存与目录同步完成再关闭、桌面映射文件双击打开自动清除`is-selected`高亮、托盘/任务栏偏好及本地直连回归 |
| 根目录`npm run test:backend` | 通过 | 退出0，133/133全部通过 |
| 根目录`npm run type-check:frontend`、`npm run build:backend`、`npm run build:frontend` | 通过 | 均退出0；`workspace/backend/dist/desktop/app.js`已包含`/connections/:id/files/delete`与`/connections/:id/files/transfer` |
| 前后端`npm run deploy:backend`、`npm run deploy:frontend`及线上`systemctl restart chery-desktop.service` | 通过 | 后端发布`v1.0.10`（`/api/version`校验通过），前端发布`v1.0.27`，线上`chery-desktop.service`重启后状态`active/running`（`MainPID=149094`） |

## P-16 断线保留与失效实例重连（2026-11-12）

对象为本轮未提交共享工作区：backend的`desktop/config.js`、`ssh/connectionManager.js`、`ws/wsServer.js`及`core-config`/`ssh-lifecycle`/`ws-lifecycle`测试；frontend的`src/stores/desktop.ts`、`src/pages/desktop/index.vue`及`contracts`/`shell-component`测试。未更改依赖或版本，未构建、启动、重启、部署、提交或访问SSH目标；替身与假时钟不代表真实后台标签页/网络/PTY验收。长期行为见[WS恢复](../../../desktop/protocol.md#6-websocket)，人工项见[P-16操作卡](manual-final.md#p-16-后台心跳与断线重连复验)。

Linux x64、Node v22.23.2；命令中的`node`均为`/home/chery/.nvm/versions/node/v22.23.2/bin/node`，npm命令显式将该目录前置PATH。只做本项必要局部验证，不是P-15或D09最终综合测试，无持久运行产物。

| 检查 / 命令 | 结论 | 实际结果 |
| --- | --- | --- |
| 根目录`node --max-old-space-size=1024 --test-concurrency=2 --test workspace/backend/tests/desktop/core-config.test.js workspace/backend/tests/desktop/ws-lifecycle.test.js workspace/backend/tests/desktop/ssh-lifecycle.test.js` | 通过 | 退出0，26/26；原生Pong无需页面消息、旧socket隔离、心跳丢失仅释放SSH、30分钟回收/重绑取消、未绑定短期限及到期/撤销不放宽 |
| 根目录`node --max-old-space-size=1024 --test-concurrency=2 --test --test-name-pattern='desktop recovery\|passive disconnect\|store context\|connected desktop uses' workspace/frontend/tests/desktop/contracts.test.mjs workspace/frontend/tests/desktop/shell-component.test.mjs` | 通过 | 修正新增测试fixture必须返回同一闭包对象后退出0，19/19；账号/访客404/409重建、并发合并、失败保草稿且仅重建一次、网络/401/403/503/无关404不重建、迟到拒绝不借新身份、指纹核验阻止密码及短提示/禁用按钮 |
| 根目录`npm run type-check:frontend` | 通过 | 退出0，vue-tsc通过 |
| frontend子包`node --max-old-space-size=1024 --test-concurrency=2 --test --test-reporter=spec tests/desktop/contracts.test.mjs tests/desktop/shell-component.test.mjs` | 失败 | 退出1，138/143通过；本项新增及相关身份/本地通道回归通过，5项既有失败见下方，不声明整模块通过 |
| 根目录`npm run plan:lint`、三工作区`git diff --check`及本轮路径/链接检查 | 通过 | 退出0；计划3项/3目录、0阻断/0待核对；本轮22份文档/源码/测试无空白或冲突标记问题，210处本地链接/锚点有效；包含新未跟踪文件，不能用检查冒充已提交 |

模块扩查的5项失败：`desktop preferences recover malformed data`、`tray pin limits`、`desktop shortcuts and taskbar pins support`仍按旧托盘集合/容量断言；`client input rejection`替身仍使用`readyState`，与现有`ControlSocket.state`不一致；`new session uses the same desktop`仍断言主机确认前不能进入，与现有`canEnterDesktopSession`允许登录页的实现不同。这些源码/测试前置均非本轮修改；为查证，曾在Node加载钩子中仅将本轮初始化改动还原为修改前文本（不写回工作区），筛选同5项仍全部失败，退出1。该只读对照不等于仓库HEAD或其他在途任务已验收；未改动这些既有断言或相关业务，归入总计划的在途桌面交互收口。

一次性对照钩子只在`/tmp/opencode/p16-before-init.mjs`，结论写回后删除；未触碰用户文件、其他计划或运行数据。真实浏览器、后台冻结/休眠、六主题、实际鉴权续期与SSH/PTY行为仍未验证，不以此处局部结果放行发布。

## P-14 文件交互与会话缓存（2026-11-08）

用户以“开始”授权[16节完整方案](../interaction-design.md#p-14-files-interaction)。[14.1–14.4]已实现实际home预取、远端locale与七项快捷、完整目录共享内存缓存、本地排序/筛选/隐藏及200项渲染批次、固定列宽与指针/键盘调整、展示文字禁选/输入例外、类型打开、独立属性和分组单行底栏。首屏缓存、多窗口/桌面映射同步、串行单对象写入补查、迟到home不覆盖导航及旧连接图片/属性隔离均有回归。保留P-11R2/P-12/P-13共享成果；执行者自查，无独立Agent，未安装依赖、改版本、提交、启动/重启/部署或访问真实SSH目标。

环境：Linux x64、Node v22.23.2、Vite8.3.4、前端1.0.15/后端1.0.7（均非本任务递增）。首轮全量前端213项、后端86项通过；随后类型检查退出2，发现`fileSession.ts`异步IIFE内自引用请求变量触发TS2454。仅拆开局部声明/赋值，保留首个请求立即发起及旧请求不能覆写新数据的行为，并补“旧读取先返回、最新刷新仍等待”的回归；修正后重新执行前端根/子包全量和类型/构建，不沿用213项声明最终对象通过。

对象沿[同一算法](#对象与环境)采集，包含所有已跟踪及未忽略未跟踪普通文件，不以HEAD替代未提交内容。根6文件仍为`02d45ce473f7089d0ff8777c1d199fbb8d2e4c434c0416f44ce5b87942da43ba`。首次`2026-11-08T11:44:20.831Z`与构建前`11:46:00.225Z`源码一致；后端源码此后未变，覆盖根86项、后端构建及子包86项。最终前端回归/构建/子包窗口为`11:47:10.536Z`至`11:48:07.239Z`，前后根输入、前后端源码指纹均一致，产物对应如下：

| 工作区 | HEAD基准 | 最终源码文件数 / SHA-256 | 本地dist文件数 / SHA-256 |
| --- | --- | --- | --- |
| frontend | `050384990af13237112dac49d64a3760369bb069` | 165 / `db79bdba44d5f643de6638b49eb81a9f1341a53a5ae9296fba715383a07404fe` | 98 / `dea796ac06e4d80f31360b22150a15062367d59ece9ee1c434f406b5af62c0a6` |
| backend | `3dcfa7b97dca6519a1130e5ffcd0b57a79009e64` | 58 / `a288c2291c32fd405ac22b1f3332a57edb0696e5acdfcb000b3522dcce2aa7f8` | 40 / `7311f0020bbad526eb5f66887028dc8bf98a6bf7c8cdeb4f7306359b0b72764c` |

命令均以`PATH=/home/chery/.nvm/versions/node/v22.23.2/bin:$PATH`运行；所有Node测试固定1024MiB/并发2，根与同一子包全量不同时运行。两端`dist/`为忽略的本地新产物，未发布；测试无持久运行产物。

| ID | 命令 / 对象 | 结论 | 退出码与关键证据 / 产物 |
| --- | --- | --- | --- |
| 14-V1 | 根`npm run test:frontend` | 通过 | 0；最终214 pass / 0 fail / 0 cancelled/skipped/todo；覆盖连接/框架/信任、文件/缓存、公共菜单、窗口、终端、首页/身份/主题，P-13固定1x1断言通过 |
| 14-V2 | `workspace/frontend/`下`npm run test:entrance` | 通过 | 0；214/214，确认registerHooks根/子包解析一致 |
| 14-V3 | 根`npm run test:backend`；`workspace/backend/`下`npm test` | 通过 | 均0、各86/86，无取消/跳过；含远端中英locale、配置数据回退、XDG探测失败不冒充缺失、标准入口共用实际路径，以及原认证/信任/文件事务/helper替身 |
| 14-V4 | 根`npm run type-check:frontend` | 通过 | TS2454修正后退出0；不是沿用旧类型结果 |
| 14-V5 | 根`npm run build:frontend` | 通过 | 0；含再次vue-tsc、1946模块及许可通知，产物`workspace/frontend/dist/` |
| 14-V6 | 根`npm run build:backend` | 通过 | 0；产物`workspace/backend/dist/`，新增locale模块进入发布包，无服务启动 |
| 14-V7 | 目录竞争补充定向：`node --max-old-space-size=1024 --test-concurrency=2 --test workspace/frontend/tests/desktop/file-session.test.mjs` | 通过 | 0；7/7，覆盖完整多页/部分失败、两种刷新回执先后顺序、清理/预取合并、稳定排序及并发写入补查 |
| 14-V8 | `npm run plan:lint`、文档链接/锚点/可达性与三工作区差异检查 | 通过 | 均0；3计划/目录、0阻断/0待核对；25份文档514处本地链接/锚点有效且均从docs总入口可达，资料未忽略；三工作区`git diff --check`及45份相关文档/源码/测试空白与冲突标记检查通过。新增资料仍未跟踪/未提交，不以检查代替Git提交 |

真实FilesApp/PropertiesApp/ViewerApp及父页/浮层SFC参与测试；远端、浏览器测量、运行时和部分依赖仍为显式适配器。父页接线断言不冒充真实缓存集成（缓存由FileSession及FilesApp回归覆盖）；CSS禁选/列宽断言不能证明原生文字选择/拖拽，主题色值配对不能证明真实六主题布局或7:1实测。

本轮8份一次性指纹脚本/JSON、子包日志与文档检查脚本只放`/tmp/opencode/p14-*`，证据写回后已定向清理；原始工具stdout由工具管理，构建产物沿项目策略保留。浏览器环境尚缺准备授权，Ubuntu目标/账号/可丢弃目录及读写授权未提供，[K1–K5](manual-final.md#p-14-预取缓存列宽与独立属性复验)和原C/T/L/F/U等必要验收继续留在D09，未改为通过或不适用。后续源码/锁/依赖或产物再变时按影响重验。

## P-11R2 保存解耦与必填反馈（2026-11-08）

用户选择“确认，按此实施”，授权[13.10](../interaction-design.md#1310-本地及云端保存不可用反馈已确认)的本地代码/文档、测试与构建。[R2.1–R2.3]已落地：本地配置与桌面/WS/信任刷新分离，使用网站用户ID分区并保留原始非秘密输入；云端CRUD使用网站认证、不继承Guest凭证或桌面头；名称可空回退username@host，本地按钮始终可点，点击后才提示地址/用户名漏填。去登录才检查连接参数并初始化运行时，原信任/取消/页签缓存边界保留。未改后端API、引入依赖、启动/重启/部署服务、提交、递增版本或访问真实SSH目标；执行者自查，无独立Agent。

环境为Linux x64、Node v22.23.2、Vite8.3.4、前端1.0.15。首轮集中全量/类型/构建验证窗口`2026-11-08T11:11:51.203Z`至`2026-11-08T11:12:50.223Z`的前后采样中，源码及根构建输入指纹一致；下表是该轮已验证快照，不是最新共享源码，按[既有算法](#对象与环境)计算：

| 对象 | 文件数 / SHA-256 |
| --- | --- |
| 根构建输入 | 6 / `02d45ce473f7089d0ff8777c1d199fbb8d2e4c434c0416f44ce5b87942da43ba` |
| 首轮frontend全量源码（HEAD基准仍为`050384990af13237112dac49d64a3760369bb069`，不代替未提交对象） | 162 / `45a9a5f37072c1425bd5fb5f6fe0266fba80d4778c9c5d73923af30753c23c6b` |
| R2九文件：`src/api/desktop.ts`、`src/stores/desktop.ts`、`src/features/desktop/shell/localProfiles.ts`、`src/pages/desktop/connections.vue`、`src/pages/desktop/layout.vue`、`src/features/desktop/shell/DesktopConnectionPanel.vue`、`src/assets/base.css`、`tests/desktop/contracts.test.mjs`、`tests/desktop/connection-panel.test.mjs`（相对frontend） | 9 / `666e51341de171b95f473dac5e7084535c69c3802456147e3bd572ee95f36b40` |
| 首轮frontend本地`dist/`（已被第二轮本地构建替换） | 96 / `365e4c920b436150cb8f59dc79d36ed0234fc539a223c719a597ee92f784f865` |

下列命令均使用`PATH="/home/chery/.nvm/versions/node/v22.23.2/bin:$PATH"`；Node测试保留1024MiB及并发2上限，根/子包测试未同时运行。

| ID | 命令 / 对象 | 结论 | 退出码与关键证据 / 产物 |
| --- | --- | --- | --- |
| R2-V1 | 根目录`node --max-old-space-size=1024 --test-concurrency=2 --test workspace/frontend/tests/desktop/contracts.test.mjs workspace/frontend/tests/desktop/connection-panel.test.mjs` | 通过 | 0；110/110，含新增四项SFC身份失效/原始目标名称/迟到回执回归；此前106项中两处旧预期已按新规则修正，不改产品行为迎合旧断言 |
| R2-V2 | 根目录`npm run test:frontend` | 通过 | 两轮均退出0、各194/194，覆盖连接/Store/API、文件、公共菜单、终端、站点身份与主题；两轮P-13应用磁贴固定1x1回归也通过，原174/175阻塞不再适用于这些结果；第二轮对象边界见下文 |
| R2-V3 | `workspace/frontend/`下`npm run test:entrance` | 通过 | 两轮均退出0、各194/194，自定义加载器在根与子包目录均能解析；无持久测试产物；第二轮不证明最新共享源码全部受测 |
| R2-V4 | 根目录`npm run type-check:frontend` | 通过 | 两轮均退出0，分别实际执行vue-tsc，不沿用早先类型结果；共享源码后来继续变化 |
| R2-V5 | 根目录`npm run build:frontend` | 通过 | 两轮均退出0；含再次类型检查、1942模块生产构建及第三方许可通知；本地产物`workspace/frontend/dist/`，未发布，第二轮产物与最新完整源码的一一对应未建立 |
| R2-V6 | `npm run plan:lint`、本轮文档链接/可达性、根与frontend `git diff --check` | 通过 | 均退出0；3个计划登记/目录，0阻断/0待核对；13份本轮文档本地链接/锚点有效、均可从docs总入口到达且未被忽略；根与frontend差异无空白错误。新文档仍未提交，不以检查代替Git提交或业务验收 |

**第二轮复验与收口边界（时间均为UTC）：** 首轮后确认共享`DesktopOverlayHost.vue`、`DesktopTaskbar.vue`及`contextMenu.ts`继续修改；`11:18:13.729Z`全量162文件SHA-256已变为`bc01fc81ecdaf3ce3ac05c246e20b150946845aca4198d5998789146789644e2`。随后依次复跑R2-V2、V4、V3、V5，均得到上表的第二轮成功结果，但`11:19:37.706Z`全量SHA-256为`468b97bb82bad0ea6b4a8233a22ae63384e7e084661c2c63ecdc4095c7c55955`，未建立该轮完整源码稳定窗口；当时dist96文件SHA-256为`3b6bab496b8443a0bf83ed2f376f25d74bb7b0e98e415999a8931819d0e7286d`，只能确认构建命令成功，不能把该采样源码指纹当作构建的精确输入。

`2026-11-08T11:21:15.892Z`收口采样：全量162文件SHA-256继续变为`4d20c02a820bcecf76405b24375dc587a2debb43d3606f018b51b871d7189194`，第二轮后又修改了`tests/desktop/overlay-host.test.mjs`与`shell-component.test.mjs`；根构建输入、R2九文件及第二轮dist指纹仍与各自上列值一致。R2九文件在这些采样间未变，不等于公共依赖也未变。**该次收口的共享整合对象结论为待重验**；其后重验另见[P-14](#p-14-文件交互与会话缓存2026-11-08)，不改写本节历史对象，也不回退其他任务以恢复旧指纹。

关键断言覆盖：冷启动/无桌面/初始化或身份错误/WS及网络失败仍能本地增改删；本地不校验格式、超范围或空端口且回读不被旧长度/100条限制丢弃；空名称回退、自定义名称与缺失字段的ARIA/就地说明/首项焦点；云端请求在途不阻断本地，云端载入/信任失败不把已保存结果改成失败；网站账号与旧Guest桌面分离、无X-Desktop-ID、账号分区与同账号换sid/账号切换后旧响应隔离；保存不连接、秘密字段投影排除、rememberHostKey显式false及既有取消/共享冲突/导航保护。

原始stdout由工具输出管理，本轮无新增临时文件；`dist/`继续由构建管理并忽略。未修改/重测后端，旧后端结果不作为本轮新证据。真实页面原禁用原因、线上完整对象及rememberHostKey字段复测仍未核实；新对象浏览器环境未获准备授权，真实SSH/文件/设备还缺目标、账号、可丢弃目录及相应授权，人工项仍见[操作卡](manual-final.md)。后续并发源码变化应按影响重验，不能复用本节指纹冒充新对象。

## P-12 文件与公共菜单修正（2026-11-08）

用户选择“确认，开始修复”，授权[14节](../interaction-design.md#p-12-visual-fixes)的本地实施与测试构建。文件九项、公共父域主题/边界、全桌面共用右键及相关更多菜单、开始菜单定位/滚动已实现；局部窗口菜单与任务栏实例弹层补边界/焦点。正式规则和[开发映射](../../../desktop/development.md#5-测试与发布入口)已同步。未启动、重启、发布、提交、改版本、安装依赖或访问真实SSH目标；执行者自查，无独立Agent。

环境：Linux x64、Node v22.23.2、Vite8.3.4，前端1.0.14（非本任务递增）。根6份构建输入按[既有算法](#对象与环境)仍为`02d45ce473f7089d0ff8777c1d199fbb8d2e4c434c0416f44ce5b87942da43ba`；frontend HEAD基准仍为`050384990af13237112dac49d64a3760369bb069`，不是未提交工作区内容的替代标识。

首次集中验证于09:57–09:58 UTC执行，根/子包175项、类型及构建均退出0，但期间P-13修改了`desktopPreferences.ts`与`stores/desktop.ts`，全量源码指纹变化，不能把175项套用于后续共享对象。09:59–10:00 UTC收尾复跑得到下表的共享回归失败，P-12定向项全部通过。

10:00:51.953Z至10:01:16.111Z定向重验窗口内，frontend全量162文件SHA-256稳定为`b9929efe2f985ce66cf1c83b364b061e42d36af4fbe33c21bcd150525299f631`；P-12九文件集合稳定为`c33398b29ecdb74c095c9acd19b0e91d229ec73c86a8d0eb914119ed043be4ae`。九份相对frontend路径为`src/pages/desktop/layout.vue`、`index.vue`（同目录）、`src/features/desktop/shell/DesktopOverlayHost.vue`、`DesktopTaskbar.vue`、`DesktopWindowFrame.vue`（同shell目录）、`src/features/desktop/apps/FilesApp.vue`、`filePresentation.ts`（同apps目录）及`tests/desktop/files-app.test.mjs`、`overlay-host.test.mjs`（同测试目录）。此窗口dist96文件SHA-256为`3a9d844d62675400854c4e70f35383e31d9c9dbbcf6b6acb4bc8b2d8b4b7f51d`，是前一共享快照构建产物；P-13仍在实施，不能承诺与其后源码一致或可发布。

| 检查 | 结论 | 退出码与证据 / 边界 |
| --- | --- | --- |
| 定向实际文件/父域/浮层回归 | 通过 | 退出0，23 pass / 0 fail / 0 cancelled/skipped/todo；`node --max-old-space-size=1024 --test-concurrency=2 --test workspace/frontend/tests/desktop/files-app.test.mjs workspace/frontend/tests/desktop/overlay-host.test.mjs`；定向窗口源码稳定 |
| 根`npm run test:frontend` | 失败 | 最后复跑退出1，174 pass / 1 fail；`contracts.test.mjs:110`仍期待profiles磁贴可改为2x2，P-13新规则锁定1x1。未覆盖其偏好实现或断言；此前175项通过仅适用更早对象 |
| 子包`npm run test:entrance` | 待重验 | 较早175项退出0，证明当时根/子包解析一致；P-13偏好变化后不得沿用，须随其完整整合重新执行 |
| `npm run type-check:frontend`、`npm run build:frontend` | 通过 | 本轮均退出0，修正FilesApp祖先菜单重复returnFocusEl后TS1117消除；09:59复跑构建含vue-tsc也退出0，1942 modules。后续P-13变化须重新核对，不将此结果当作其完整验证 |
| 样式/主题配对 | 通过 | 编译后的共享父域/不透明表面与边框、菜单滚动、开始菜单4/2/1列、单行短底栏/无表头填色及框内箭头有断言；六主题5对颜色均达到7:1，仅色值配对，不是浏览器实测 |
| 文档/计划/差异 | 通过 | 10:06 UTC收口检查：`npm run plan:lint`退出0，3任务/目录、0错误/0待核对；20份相关文档337处本地链接/锚点及从docs/README.md可达性0错误；三工作区`git diff --check`均退出0，29份相关文档/源码/测试无尾空白或冲突标记 |

初次定向失败来自新测试替身缺getRootNode与编译选择器断言、类型检查发现祖先菜单重复字段，均已修正后重验。测试parent不可枚举、remove清空，节点存在断言先转原始值；8项新增真实浮层/样式/主题测试加原文件回归，测量/Element Plus/远端仍为适配器，不能证明原生Tab、真实布局、触屏或实际SSH。

10:06:28.334Z收口采集时，P-13已继续修改`DesktopOverlayHost.vue`（引入SlickList/SlickItem及状态圆点）与`pages/desktop/index.vue`。全量162文件SHA-256已变为`6a207648a927f436c383c4bab99a1d1da76efe6cd8f7b430238e1b00933bc283`，上列九文件集合变为`3426ffb226b9bfe5c4ad4e4952e04d24cf1f78a59d2722f2a8f635faa6e1798e`；未将10:00定向或09:59构建结果套用到这些新修改，也未覆盖其实现。此处仅登记变化边界，不是新的通过对象。

P-13应用磁贴锁定的新旧断言冲突留给该链路收敛；P-12修正与定向验证完成不代表共享分支综合通过。后端本轮未改、未重测，不借用旧80项声明新对象通过。人工U1/U2仍缺新对象浏览器及相应SSH授权，见[操作卡](manual-final.md#p-12-文件与菜单视觉反馈复验)。本轮15份一次性指纹/检查脚本、JSON与日志仅在`/tmp/opencode/p12-*`，收口时定向清理并核实，不删除其他任务文件；dist沿项目忽略策略保留。

## P-11 保存优先修正（2026-11-08）

用户选择“确认，按此实施”，授权[13.9](../interaction-design.md#139-保存优先与安全说明分层反馈已确认)的本地修改/验证。已实现新增默认本地及取消/保存图标+本地/保存图标+云端、名称必填、编辑默认原位置/跨位置另存、保存后去登录、安全标题/摘要常显及技术详情默认折叠；未新增后端协议/迁移/依赖，未启动/部署/重启服务、提交、改版本或访问真实SSH目标。当前版本前端1.0.14，非本任务递增；与其他在途工作共享源码，不替其未验收行为背书。

定向SFC/Store首轮91项中3项失败为测试仍找旧取消标签及将原生required空字符串判断为false；修正测试适配后91项通过，随后新增身份变化/取消回焦断言也已纳入完整回归。2026-11-08T09:53:02.443Z至09:53:21.690Z首次集中检查根/子包各167项通过，但类型/完整构建因P-12在途FilesApp.vue重复returnFocusEl失败；该属性已由对应任务修正，不再作为当前阻塞。首轮Vite子产物不代表完整构建成功。

最新集中复验窗口2026-11-08T09:59:08.238Z至09:59:28.830Z，Linux x64/Node v22.23.2；前后源码及根构建输入稳定。按[同一算法](#对象与环境)，frontend共162文件SHA-256=`9db578ddcc0bab9f5578077b26d79d59f4b04e23ffa4b02ca1f1e75c848c5b6a`；本轮5份共享源码/测试集合SHA-256=`a8d27a873947501014ec941c12a476f8902f3f4facba8a3bdc49f00470af2568`，根6份构建输入SHA-256=`02d45ce473f7089d0ff8777c1d199fbb8d2e4c434c0416f44ce5b87942da43ba`。5份为src/pages/desktop/connections.vue、src/stores/desktop.ts、src/features/desktop/shell/DesktopIcon.vue、tests/desktop/connection-panel.test.mjs和tests/desktop/contracts.test.mjs，路径相对frontend；Store含P-13并行改动，不以本轮集合等同独占修改。版本1.0.14非本任务递增，不以HEAD代表共享未提交工作区。

| 检查 | 结论 | 证据与边界 |
| --- | --- | --- |
| 根`npm run test:frontend` | 失败 | 退出1；174 pass / 1 fail / 0 cancelled/skipped/todo；本轮连接SFC/Store断言均通过，唯一失败为contracts.test.mjs:110仍期望profiles应用磁贴可改成2x2，而P-13新规则固定1x1 |
| 子包`npm run test:entrance` | 失败 | 退出1；同样174/175，唯一失败一致；根/子包解析一致，固定1024MiB/并发2与非枚举parent保护，不删除或跳过失败来伪造通过 |
| `npm run type-check:frontend` | 通过 | 退出0；先前重复属性阻断已解除，未由本任务修改FilesApp |
| `npm run build:frontend` | 通过 | 退出0；含类型检查，1942模块；忽略的frontend/dist共96文件，SHA-256=`3a9d844d62675400854c4e70f35383e31d9c9dbbcf6b6acb4bc8b2d8b4b7f51d`，仅本地构建、未发布 |

共享全量回归剩余1项交P-13执行者在其磁贴实现/测试收敛后重验，本任务不回退其1x1规则或修改不相关断言；本轮连接流程的保存/目的地/另存/身份快照/核验/密码/安全分层及框架回归均通过。运行stdout由工具管理，无本任务额外落盘日志或一次性脚本。未改后端/协议/依赖，无本轮后端重测或生产操作。原生键盘、焦点、实际六主题及真实SSH仍按[人工卡](manual-final.md)保留未验证，不将构建或替身测试当作人工验收。

P-13持续修改共享源码后，于10:04:34.412Z至10:04:35.833Z补做本轮定向回归，窗口内162文件SHA-256稳定为`735ee1806f4fc0ab65e86e4e025c320e82f44ebacaec6344008eef45db61406c`，上列5文件集合仍为`a8d27a873947501014ec941c12a476f8902f3f4facba8a3bdc49f00470af2568`。命令为`node --max-old-space-size=1024 --test-concurrency=2 --test-name-pattern='connection|profile|entrance|save|identity|server|attempt|remember|shutdown|trust|cancel|configuration|framework|session|navigation|tab|cards' --test workspace/frontend/tests/desktop/connection-panel.test.mjs workspace/frontend/tests/desktop/contracts.test.mjs`：退出0，75 pass / 0 fail / 0 cancelled/skipped/todo。按名称选择连接/框架/信任相关项，不是全量回归；不据此抹去上表磁贴失败。09:59构建仅适用其源码快照，不能套用于后续P-13对象。

[11.9R1d]文档收口：2026-11-08T10:06:53.534Z终检24份领域/计划/入口文档447处本地链接/锚点及从docs/README.md的可达性，0错误；29份相关文档/源码/测试无尾空白或冲突标记，三工作区`git diff --check`均退出0。`npm run plan:lint`退出0：3任务/3目录、0阻断/0待核对。人工C/T/L按保存优先与安全分层同步，计划保留执行中/D09阻塞；无需清理本轮额外临时文件，忽略的dist留作本地快照产物。

## P-11 线上独立桌面重启（2026-11-08）

授权：用户明确“不对，还是直接重启”，取代本链路先前“只修代码，暂不重启”。沿既有部署配置，仅通过生产管理SSH对`www.xcherry.top`执行`systemctl restart chery-desktop.service`及必要只读回验；未执行deploy、重启站点PM2、上传文件、递增版本、手动修改环境/数据库或访问用户SSH目标。发布自动重载仅曾提出，未实施代码；部署文档已恢复现行契约。

| 操作 | 结果与边界 |
| --- | --- |
| 重启及`systemctl is-active --quiet` | 退出0；ActiveState=active，SubState=running，MainPID=1144024，ExecMainStartTimestamp=2026-11-08 09:11:10 UTC，WorkingDirectory=/var/www/chery-backend |
| 线上部署schema回验 | 退出0；取该运行进程的Node可执行文件和工作目录，直接调用validateAttemptPayload确认rememberHostKey=true/false均接受；不创建desktop/attempt、不访问认证或SSH目标 |
| 原页面临时登录 | 待用户复测；服务running及schema接受不等于已发起真实SSH或进入密码页，不冒称阻断已由用户验收 |

原始stdout为工具输出，无本轮临时文件或运行产物。当前生产完整源码/产物指纹及前后端版本未重新采集，不将下文本地指纹套用于生产。

## P-11 本地验证（2026-11-08）

环境为Linux x64、Node v22.23.2、Vite8.3.4；执行者自查，无其他Agent。原范围后端helper测试曾因替身未区分JSON helper与环境回退exec而取消，仅修测试后80 pass / 0 fail / 0 cancelled，未改systemBridge产品逻辑。前端已修正后续resolve拒绝时提前释放与旧关闭通知清掉新身份的竞争；共享任务栏曾出现瞬时类型错误，当前对象重验不再出现，未为凑构建修改他人任务栏源码。

用户确认[13.7修正](../interaction-design.md#137-未保存入口无法登录反馈修正已确认)后，先用真实SFC复现账号/访客均无临时登录按钮，再实现输入卡默认登录/独立可选保存，新增7项SFC与4项Store回归。核对入口调用方后，未增加后端接口、账号本机保存或自动档案写入；名称仅保存必填、异步快照、身份变化中止及失败/取消/返回草稿均有断言。初次定向复验1项失败为框架中误提交页头搜索表单，测试适配器改为选业务form后全部通过，未改搜索产品逻辑。

验证前2026-11-08T07:46:36.238Z及后2026-11-08T07:47:16.004Z采集以下对象一致（[同一指纹算法](#对象与环境)）；根HEAD基准`6487e8f7c22d6f53822d589189c943aaf694ab16`，6份构建输入SHA-256仍为`02d45ce473f7089d0ff8777c1d199fbb8d2e4c434c0416f44ce5b87942da43ba`。含未提交/并行成果，不以HEAD代表工作区。

| 工作区 | HEAD基准 | 当前源码SHA-256 | dist产物SHA-256 |
| --- | --- | --- | --- |
| frontend | `050384990af13237112dac49d64a3760369bb069` | 161文件：`09a9c0e9473b80b44838eb352f18643eb9acc9072d40edd0f127a03dd7df634a` | 96文件：`90dbe3524da17983075bedc7b4f88b643bbf2656834c0a4ba670975e86919113` |
| backend | `3dcfa7b97dca6519a1130e5ffcd0b57a79009e64` | 56文件：`5e86ae8fb2f6b81c865c0020763eccf71b870188b6f6f32b4ebb70d8adb13d35` | 39文件：`d2761617a12ff87dac1f84b2657f0ad2a2fa7127e494860f9a4fc4c2d7f74d77` |

| 检查 | 结论 | 退出码与关键证据 |
| --- | --- | --- |
| 定向SFC/Store回归 | 通过 | Node22固定1024MiB/并发2：`node --max-old-space-size=1024 --test-concurrency=2 --test workspace/frontend/tests/desktop/connection-panel.test.mjs workspace/frontend/tests/desktop/contracts.test.mjs`退出0，83 pass / 0 fail / 0 cancelled；节点parent非枚举、remove清空，节点断言只用原始值 |
| 根`npm run test:frontend`、子包`npm run test:entrance` | 通过 | 均0，156 pass / 0 fail / 0 cancelled/skipped/todo；根与子包加载器解析一致，最后根测试在指纹窗口内重跑 |
| `npm run type-check:frontend`、`npm run build:frontend` | 通过 | 均0；构建含vue-tsc，1942 modules，产物在忽略的`workspace/frontend/dist/`；最后构建在指纹窗口内重跑 |
| 后端`npm run test:backend`、`npm run build:backend` | 通过 | P-11原范围均0，80 pass / 0 fail / 0 cancelled，产物在忽略的`workspace/backend/dist/`；本次修正未改后端，源码/产物与2026-11-08T07:27:41.021Z已验证快照完全相同，保留有效结果，不冒称本次重跑 |
| 文档/计划/差异与清理 | 通过 | `npm run plan:lint`退出0：3个任务/目录，0阻断/0待核对；25份相关文档409处本地链接/锚点及从docs/README.md可达性0错误。三工作区`git diff --check`均0，额外检查本次3份未跟踪源码与文档无尾空白/冲突标记；本任务23份临时文件定向清理 |

本任务23份临时日志/指纹/一次性脚本均在`/tmp/opencode/p11-*`，记录后定向清理，不删除其他任务文件；构建产物保留于两端忽略的dist。浏览器原生键盘/焦点、六主题实际表面及真实SSH仍无环境/目标/权限，不由替身测试推定通过；[人工卡](manual-final.md)已覆盖T1–T4与L1–L5，恢复和授权唯一见[总任务](../README.md#当前恢复检查点)。

## P-10 本地验证（2026-11-08）

- 环境：Linux x64、Node v22.23.2、Vite8.3.4；未安装依赖、启动/发布服务、访问真实SSH目标或执行设备动作；执行者自查，未使用其他Agent。
- 对象：2026-11-08T06:49:48.437Z采集，按下方[指纹算法](#对象与环境)计算，含原有未提交工作，不用HEAD代表当前内容。根6份构建输入仍为`02d45ce473f7089d0ff8777c1d199fbb8d2e4c434c0416f44ce5b87942da43ba`。

| 工作区 | HEAD基准 | 当前源码SHA-256 | dist产物SHA-256 |
| --- | --- | --- | --- |
| frontend | `050384990af13237112dac49d64a3760369bb069` | 160文件：`7551cd60f26eb0d26ff7c2647d1efe80734453acefd372785bfc6c1c7bcfddd3` | 96文件：`3d143dd33cc4d47d4fb5dab6cebdb08caf77ac3830cbaaadf6bb5dd7f5fbf9b2` |
| backend | `3dcfa7b97dca6519a1130e5ffcd0b57a79009e64` | 55文件：`3dd3b67c43c29aff795028e14f2d6dd280de7e03da1097572a66a722bb45a9e7` | 39文件：`122e862e552190cdbbb4f15cf2af2d5ac6cc23361d272e1bd2ac9bcd950f4013` |

| 检查 | 结论 | 退出码与关键证据 |
| --- | --- | --- |
| 根`npm run test:frontend` | 通过 | 0；128 pass / 0 fail，0 cancelled/skipped/todo，无异步警告；固定`--max-old-space-size=1024 --test-concurrency=2` |
| 前端子包`npm run test:entrance` | 通过 | 0；同样128 pass / 0 fail，确认registerHooks从根与子包解析一致 |
| 根`npm run test:backend` | 通过 | 0；72 pass / 0 fail，0 cancelled/skipped/todo，保持相同内存/并发保护 |
| `npm run type-check:frontend`、`npm run build:frontend` | 通过 | 均0；最终构建含`vue-tsc --build --force`，1941 modules / 0 error，产物在忽略的`workspace/frontend/dist/` |
| `npm run build:backend` | 通过 | 0；发布包生成于忽略的`workspace/backend/dist/`，包含desktop运行目录/生产manifest/锁与许可通知；没有启动服务 |
| 实际文件/上传面板SFC、队列与运行时 | 通过 | 延迟/乱序、失败还原查询/历史、路径草稿、尾部分页、三态排序/完整统计/特殊权限、无网络双视图；投放范围/仅入队/固定目标、显式开始/20 MiB停止、关闭窗口保留队列、抢先事件/旧seq/迟到终态、连接失效、零字节创建回调取消；新建冲突保留输入、规范路径别名选择与unknown不重发 |
| 文件服务/API替身集成 | 通过 | READDIR真实EOF/点目录批次/非EOF关闭句柄、完整分页分类统计及刷新新快照；排他空文件/单层目录、中文/同名/无权限/无父目录/幂等、外部竞争不覆盖、父目录别名变化不写入、回执/读回失败unknown且不删除/重发 |
| 文档、三工作区差异与临时文件检查 | 通过 | `npm run plan:lint`退出0：3任务/目录、0阻断/0待核对；三处`git diff --check`退出0，24份本轮触及文件无尾空白/冲突标记；25份领域/计划文档392处本地链接/锚点及从`docs/README.md`的可达性0错误。本任务4份临时日志已定向删除并核实不存在，无一次性脚本 |

补充用例先复现出“失败筛选沿用新条件与旧cursor”和“别名创建返回规范路径未选中”两项问题，修正后按上表重新集中验证；取消/迟到结果均以服务端seq终态为准。非DOM节点parent不可枚举、remove清空，断言只传原始值；测试替身不等于真实拖放、焦点、SSH或设备证据。真实文件操作与六主题检查保持[人工卡](manual-final.md#p-10-文件管理与待上传复验需ssh授权)阻塞，不把包构建当发布。

收尾复核时，P-11已继续修改前端`api/desktop.ts`、`shell/localProfiles.ts`、`pages/desktop/connections.vue`与`stores/desktop.ts`等共享源码，并新增`components/layer/tabLifecycle.ts`，前端全量源码不再等于上表快照；后端指纹在首次差异复核时仍匹配。上表测试/产物是P-10已验证快照的证据，不保证P-11在途源码可构建；该链路须按其授权重新核对当前两端对象并集中验证。临时输出仅使用`/tmp/opencode/chery-p10-{frontend-tests,backend-tests,frontend-build,frontend-subpackage-tests}.log`，已清理，不删除其他任务文件。

## P-09 本地验证（2026-11-08）

- 环境：Linux x64、Node v22.23.2（`nvm use 22`）、Vite8.3.4；未启动或发布服务、未连接真实SSH目标，未修改后端产品代码或重跑后端测试，未安装依赖或修改锁文件。
- 对象：前端HEAD基准仍为`050384990af13237112dac49d64a3760369bb069`，包含未提交修改，HEAD不代表当前内容。按下文同一逐文件聚合算法，前端全部156个已跟踪/未忽略未跟踪普通文件的SHA-256为`c9db264cc8006306053ea8a3ff3d31214fb3aecb0566372d0b61c154e3a74b14`；`dist/`95文件为`956e53d12ebb7e1c2f7f964b29994ef03a00cdae83547736e3ac831b7f8f7386`。产物保留于忽略的`workspace/frontend/dist/`，无其他本轮落盘日志或一次性脚本。

| 检查 | 结论 | 退出码与关键证据 |
| --- | --- | --- |
| 根`npm run test:frontend` | 通过 | 0；107 pass / 0 fail，固定`--max-old-space-size=1024 --test-concurrency=2` |
| 前端子包`npm run test:entrance` | 通过 | 0；同样107 pass / 0 fail，确认registerHooks解析不依赖启动目录 |
| `npm run build:frontend` | 通过 | 0；包括`vue-tsc --build --force`，1936 modules / 0 error；本地构建，不包含发布或服务启动 |
| 路由、保存与取消回归 | 通过 | 实际配置/密码/layout SFC和真实memory router：入口增改删/搜索/失败保留输入，首次核验前无密码、同一attempt跨页、直接访问回配置、密码清理、缓存及离开守卫、导航被拦后重试；store覆盖按身份保存且秘密字段投影排除、不自动上传访客入口、创建/认证在途取消与ready竞争、关闭失败保留取消意图供重试 |
| 文档与差异静态检查 | 通过 | 0；`npm run plan:lint`为3个登记任务/目录、0阻断/0待核对；26份相关文档350处本地链接/锚点及从`docs/README.md`的可达性无错误；根/前端`git diff --check`及32份本任务未跟踪文件空白检查通过；源码/产物指纹与最终测试构建对象一致 |

首次集中回归的5项失败来自测试适配器：补齐真实router所需root.getRootNode、关闭非DOM编译的静态HTML合并，并纠正访客创建mock为`/guest-session`后消除异步报错。随后补充取消时机及关闭失败重试、导航失败恢复用例，最终107项全通过。节点parent继续不可枚举、remove清空，节点断言只传原始值；未以router桩替代真实路由守卫/KeepAlive。非DOM测试与六主题令牌7:1断言不证明真实浏览器视觉、焦点、软键盘或SSH功能，人工项见[操作卡](manual-final.md)。

## P-08 本地验证（2026-11-08）

本节为已被P-09取代的历史对象，不再单独发布或按旧弹窗验收。

- 环境：Linux x64、`nvm use 22`选用Node v22.23.2，未改默认alias、依赖或锁文件；未启动/发布任何服务，未访问真实SSH目标或运行后端测试。
- 修改对象：仅前端`src/features/desktop/shell/DesktopConnectionPanel.vue`及`tests/desktop/connection-panel.test.mjs`，其余原有未提交代码不覆盖、不回退。以下SHA-256为本轮最终内容，不使用HEAD代表未提交修改：组件`efc6ed41dcfdb131fff0f587d2f8d44bb4b2c4499c158f5c2d76ed223de87244`；测试`17b55d796af42b49db6918cde2ddb7e0b2564e53142ce28998cc5a80dc69c6bf`（均相对`workspace/frontend/`）。

| 检查 | 结论 | 退出码与关键证据 |
| --- | --- | --- |
| 根`npm run test:frontend` | 通过 | 0；95 pass / 0 fail，脚本固定`--max-old-space-size=1024 --test-concurrency=2`；前端子包`npm run test:entrance`同样95项通过，确认加载器解析不依赖工作目录 |
| `npm run build:frontend` | 通过 | 0；内含`vue-tsc --build --force`，Vite8.3.4共1932模块；产物在忽略的`workspace/frontend/dist/`，未执行deploy或递增版本 |
| 组件/样式回归 | 通过 | 档案载入host/port/username但不自动连接/保存、名称/host/username过滤、清除关联保留输入、删除不影响现有SSH、连接阶段禁用选择；原显式保存/指纹/密码/取消守卫保持；透明层、三等宽居中和弹窗内下拉挂载有静态断言 |
| 文档与差异静态检查 | 通过 | `npm run plan:lint`退出0：3个登记任务/目录、0阻断/0待核对；根及前端工作区`git diff --check`均退出0；当前恢复点、人工卡与未发布边界一致 |

首次集中回归的静态断言将`DesktopIcon name="profiles"`误判为档案Tab，已将规则收窄到`ElTabPane`后重跑全量通过，不是通过删除图标规避检查。测试节点继续使用不可枚举parent，节点存在性先转Boolean；CSS及令牌断言不等于浏览器布局或模态焦点实测。原始stdout仅在工具输出保留，无本轮临时文件；人工复验见[操作卡](manual-final.md)。

## P-05 / P-06 保留证据

## 对象与环境

- 日期：2026-11-08（北京时间，UTC+08:00）；P-06源码/产物指纹采集于`2026-11-08T01:21:56.640Z`，HTTP静态复核于`2026-11-08T01:21:59.348Z`，生产逐文件核对/服务只读检查于`2026-11-08T01:22:23.792Z`。保留的P-05网络/HTTP-WSS证据分别采集于`2026-11-07T17:09:16.778Z`及`2026-11-07T17:09:31.337Z`。
- 本地：Linux x64，使用`source "$HOME/.nvm/nvm.sh"`、`nvm use 22`切到Node v22.23.2，pnpm9.15.0、Python3.12.13；未修改nvm默认alias。生产：Debian13.6/x86_64，沿用Node v22.23.2，非被控Ubuntu目标。
- 对象：根、frontend、backend当前未提交工作区，包括原有共享页面/认证改动。以下为P-06最终前端及原后端指纹；根构建输入与后端源码/产物均与P-05一致。采集后仅同步文档、复跑前端测试和只读检查，未修改产品源码或再次发布。

| 工作区 / 分支 | HEAD基准（不含未提交修改） | 当前源码/构建输入SHA-256 | 发布包SHA-256 |
| --- | --- | --- | --- |
| 根 / `monorepo` | `6487e8f7c22d6f53822d589189c943aaf694ab16` | 6文件：`02d45ce473f7089d0ff8777c1d199fbb8d2e4c434c0416f44ce5b87942da43ba` | 无根发布包 |
| `workspace/frontend` / `frontend` | `050384990af13237112dac49d64a3760369bb069` | 153文件：`e5521cd7b279c191b11ea8b685d65fe1403e0d0dafc11859e7f7f083753a79b7` | 91文件：`6e11865a7c278ac9fe3851664e9e451ad15645f65444e6f8c21c9d7218d893e9` |
| `workspace/backend` / `backend` | `3dcfa7b97dca6519a1130e5ffcd0b57a79009e64` | 55文件：`06a06cacc2cfcd33175643cc5412cbb36f7f2ef0f8a29d2481767d166d1adf12` | 39文件：`9309f72b1bda2a44f1fa3239257485014e5378d6b018e330162c5bc4db30c7e8` |

指纹计算：每文件取内容SHA-256，按相对路径的JavaScript默认`sort()`排序，将`文件hash + 两个空格 + 相对路径 + LF`连接，再取整体SHA-256；不包含mtime/权限。两工作区源码集合由各自`git ls-files -z --cached --others --exclude-standard`去重后取当前存在的普通文件；根仅取`.nvmrc`、`package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`和`tools/desktop-notices.cjs`/`.d.cts`，不将本记录自身纳入。发布包取各自`dist/`内全部普通文件、路径相对于`dist/`。权限单独核对。源码/锁/依赖或产物变化后对应结果待重验；HEAD本身不能代表本轮对象。

三工作区均保留未提交修改，新文档、桌面代码和测试尚未提交；根提交不会包含两个工作区代码。用户原有`.vscode/`、`data/`及其他任务资料未清理、覆盖或回退。发布包由构建管理并忽略，未以提交替代验证。

## 同轮执行结果

| ID | 命令 / 对象 | 结论 | 退出码与关键断言 / 产物 |
| --- | --- | --- | --- |
| A-01 | `npm run test:frontend` | 通过 | 0；最终1.0.7下89项，新增初次关闭/重开、Tab/草稿、在途取消/失败重试/不误断开已连接会话、真实页面/任务栏SFC、ready竞争/能力降级不抢桌面与安全区几何；原保存、身份/六主题7:1/桌面回归保持；非DOM适配器，不代替浏览器；本轮日志已清理 |
| A-02 | `npm run test:backend`（P-05保留） | 通过 | 原0；1.0.4下67项，LAN/CGNAT/ULA/隧道/本机允许、端点/元数据/映射/NAT64保护、全DNS/实际IP+port、迁移/UID生成器及原业务回归。后端指纹未变，P-06未重跑，不冒称本轮新后端证据 |
| A-03 | `npm run type-check:frontend`及构建内`vue-tsc --build --force` | 通过 | 0；Node22全量类型检查，deploy再次执行；缓存由工具管理 |
| A-04 | `npm run build:frontend`及deploy内构建 | 通过 | 0；类型检查+Vite8.3.4生产构建，最终1935模块、91文件；APP/语言包按需分块，44.48kB桌面许可通知；不引入新依赖 |
| A-05 | `npm run build:backend`（P-05保留） | 通过 | 原0；39文件、生产manifest/pnpm锁及28.93kB许可通知。源码/产物指纹未变，P-06未重建或重发后端 |
| A-06 | `npm run plan:lint` | 通过 | 0；P-06最终记录同步后3个登记任务/目录、0错误/0待核对，D09阻塞与台账一致 |
| A-07 | 文档链接/可达性、三工作区差异、产物与临时清理 | 通过 | 0；24份文档299处本地链接/锚点及可达性无错误；三处`git diff --check`通过，HEAD及上表源码/产物指纹均未变（复核于2026-11-08T01:30:42.297Z）；本轮3份日志已定向删除，无一次性脚本。P-05后端清单及原清理证据保留 |
| A-08 | Node22隔离真实监听检查（此前账号基线） | 通过 | 0；此前前端Vite preview、站点HTTP、真实内部核验、临时账号桌面创建、WS ready/pong、同sid刷新及退出撤销通过，临时库/进程已清理。本轮未重启本地服务；此项不替代新增访客证据 |
| A-09 | 原`npm run deploy:frontend`（P-06）；后端原发布保留 | 通过 | 本轮0，前端`1.0.6→1.0.7`，原脚本构建并rsync到`/var/www/html/`；未部署后端、重启任何服务或改生产规则。后端1.0.4仍为P-05发布，无依赖/Node升级 |
| A-10 | 生产锁安装、SQLite内存读写与模块加载（既有部署证据） | 通过 | 0；此前以`pnpm install --prod --frozen-lockfile --ignore-scripts`完成164项锁依赖，SQLite原生绑定可用，`ssh2`/`ws`/`busboy`加载通过；本轮依赖图未变，未重复安装；可选CPU模块限制见下文 |
| A-11 | P-06前端逐文件与服务只读检查；P-05隔离/迁移保留 | 通过 | 本轮0；生产前端91份逐文件SHA-256匹配，桌面PID890173仍active/running，未重启或写生产配置。P-05后端39文件匹配、3处秘密不可读、环境0600/6端点/重启后复核证据保留；当时旧访客401探针未完成，仍不声称通过 |
| A-12 | 公网访客HTTP/WSS专项检查（P-05保留） | 通过 | 原0；两访客创建/归属隔离/撤销及另一访客保持可用；云档案403、访客续期409、无效账号401且不降级、错误Origin403；WSS ready/pong、票据重放4001、撤销后4003；P-06未重跑或连接真实SSH |
| A-13 | 应用端点保护与生产UID出站（P-05保留） | 通过 | 原0；线上3个端点/元数据403；纯策略10允许/4拒绝，无目标socket。UID997认证4000/DNS可用，自身4010拒绝且计数增加；原5表保留、优先级-5、egress先于桌面启动。P-06配置/规则未改，未重跑 |
| A-14 | P-06公网静态资源只读GET复核 | 通过 | 0；首页、13处入口资源、2份桌面JS/1份CSS及许可通知共18份均200且逐字节匹配1.0.7产物，无真实SSH目标连接 |

P-06最终前端1.0.7下89项通过，P-05后端1.0.4的67项证据保留而非本轮重跑。新增页面SFC测试适配器最初缺相对TS扩展名解析，补齐后通过；模态关闭回调的类型签名也已在构建前修正，无遗留失败。此前Node22 SQLite ABI127兼容证据保留，本轮未重装依赖。

A-07采用无监听只读Node静态断言：复用Plan Viewer的`extractLinks`/`createHeadingSlugger`核对本地路径、标题/显式锚点及从`docs/README.md`的可达性；P-06按上表算法复核源码/构建输入和两端产物未变。后端发布包与`buildProductionPackageJson`、`buildProductionLockfile`和`createDesktopNotices`的一致性为P-05保留证据，非本轮重新生成。原始stdout为工具输出，无额外持久运行产物；本记录保留对象、断言和结果。

## 关键覆盖与保证边界

- 公网身份与保存：访客凭证仅内存、8小时到期/不可续期/重启失效；访客与账号隔离、无效账号不降级、同sid刷新保留而新sid关闭旧上下文；默认仅本次，非秘密档案本机/云端显式保存、旧云档案保留。自动回归不代替浏览器跨标签页和共享设备体验验收。
- 公开目标：不按地址分类拦截；LAN/CGNAT/ULA/过渡/本机/映射SSH、端点级保护、精确元数据及well-known NAT64别名、全DNS/实际IP+端口与并发均有回归。生产允许判据仅调用纯策略，未连接相应SSH端口；线上只做保护拒绝和固定认证/DNS探针，不证明真实目标可达或已压测。
- 连接/桌面：P-06已去除强制不可关闭条件、弹窗网站跳转和所有折叠，采用标准模态/Tab/真实阶段、空状态、统一SVG、任务栏/托盘、紧凑顶部、窗口与磁贴材质；取消失败保留模态、已连接配置保存不误断开、能力降级不抢走窗口均有回归。CSS编译与六主题令牌7:1通过，不证明真实布局、软键盘、读屏、原生Tab键盘或焦点体验，用户视觉仍待复验。
- Terminal：可见布局后单次创建、创建期间有界缓冲/迟到PTY关闭、严重错误停输入、累计字节ACK、拒绝输入序号语义。非DOM renderer和SSH替身不能证明TUI/中文IME/实际字体布局。
- 文件：规范路径写锁；取消不复活、rename回执不明为unknown；下载容量含票据、取消迟到handle关闭、HTTP finish才称发送结束；owner/group或mode保留失败不替换，目录别名变化不清理错路径。外部写入不受进程锁约束，SFTP不是强CAS，ACL/xattr/硬链接限制仍有效。
- 系统：NM持久checkpoint先登记后动作、确认先销毁再保存、保存失败单独报告；BlueZ取消/超时/服务失联一次收敛；音频身份变化不假报成功。这些为mock D-Bus/stdio断言，不证明真实服务权限、硬件或版本适配。
- 预检：测试用guard阻止listen、网络connect和建库；站点`.env`不加载、秘密不输出、占位/相对库路径/缺显式环境文件均拒绝。通过不证明端口、TLS、认证服务或目标可达。
- 生产锁：manifest与导出的importer匹配、解析图保持一致；Node22/Linux x64下实际锁安装、SQLite绑定和必需模块检查已通过，最终安装跳过脚本的条件与可选组件限制见下文，不能扩大为所有平台/所有原生脚本均已通过。
- 许可：收集实际安装包的完整正文和嵌套组件，当前前端38包/后端12包；这不是全站许可或第三方安全审计。

## 部署与线上检查

- 用户已确认P-06“按推荐方案修改”，沿用当前任务修正/原npm deploy发布授权；本轮只更新前端，不重复P-05网络迁移或服务重启。未创建备份、升级生产Node、提交或推送代码。164项原生产依赖的兼容/原生安装证据仍有效，依赖图未变。
- 现行后端`engines.node`为`>=22.12 <23`；仓库`.nvmrc`为`22.23.2`。最终版本为前端`1.0.7`、后端`1.0.4`；入口`https://www.xcherry.top/#/desktop`及一级“SSH 桌面”导航公开可访问，无需网站登录；个人服务仍受原登录守卫保护。
- 生产安装先在本任务临时发布目录执行普通frozen安装：SQLite安装已完成，但可选`cpu-features`原生编译超过240秒超时。确认残留安装进程已结束后，以`--ignore-scripts`再次完成锁安装并同步生产依赖；SQLite`:memory:`建表/读写、`ssh2`/`ws`/`busboy`加载通过。生产`cpu-features`仍报`MODULE_NOT_FOUND`，`ssh2`允许该可选CPU检测缺失；这不是所有原生扩展已验证，更不证明实际SSH已连通，真实协商与连接留在P-01。
- 站点保留原root PM2进程及既有账号、用户库和Pocket ID在线配置；首次创建生产环境文件并用随机JWT签名密钥替换源码默认值，原登录需重新登录。内部共享秘密单独生成且不输出；桌面环境不含JWT签名密钥。PM2 daemon保持原7.1.1，依赖CLI7.1.2有版本提示但运行正常，未执行`pm2 update`或`pm2 save`。
- 独立桌面服务已enable并运行于普通用户；状态库与站点库分离，桌面账号不能读取站点`.env`或用户库。已验证`003_auth_sessions_for_desktop`迁移存在、原用户数为1、用户库`quick_check=ok`。稳定路径与运维方法唯一见[部署指南](../../../desktop/deployment.md#12-当前生产运维入口)，不在此复制环境正文。
- P-06生产前端91文件匹配，18份HTTP均200/逐字节匹配；只读systemctl确认PID`890173`仍active/running，本轮无重启。P-05后端39文件匹配与无真实连接时重启证据保留：当时立即fetch早于监听失败，后续只读复核通过且未再次重启；旧访客401断言未完成，不扩大为实测。仍不覆盖真实PTY/传输/网络unknown事务及数据库恢复。
- `SSH_TARGET_MODE=public`现为公开访客模式，旧`SSH_DENIED_TARGETS`已移除，`SSH_PROTECTED_ENDPOINTS`已配置`127.0.0.1:4000,127.0.0.1:4010,[::1]:4000,[::1]:4010,172.96.197.91:4000,172.96.197.91:4010`，环境文件仍0600。旧`SSH_ALLOWED_TARGETS=desktop-unconfigured.invalid:22`留在环境但不作为public准入。允许服务端已有路由可达的内网、隧道和本机SSH；没有Relay、连接器或新隧道。执行者未连接被控Ubuntu、安装helper或操作设备。
- 新生成器生产nft语法预检通过，仍固定调用`/usr/sbin/nft`；`inet chery_desktop`仅作用UID997、output优先级-5，原5张其他表保留；egress oneshot结果success，且完成时间早于桌面进程启动，`Requires/After`依赖保持。规则仅拒绝端点/元数据，不再拒绝整段内网或整台主机。固定认证4000是网络层必要例外，其用户SSH输入由应用拒绝，不能声称该端点在网络层也完全不可达；自身4010拒绝计数增加，DNS可用。
- 生产纯策略断言允许10个LAN/CGNAT/ULA/链路本地/本机/原基础设施主机的22端口，保护断言拒绝4个端点/元数据目标；线上HTTP另明确拒绝`127.0.0.1:4000`、`[::1]:4010`及`169.254.169.254:22`，均403/`TARGET_NOT_ALLOWED`。允许断言未创建socket，不冒称真实SSH已连通；测试访客均已撤销，未遗留测试SSH连接。
- 一次性本地启动脚本`/tmp/opencode/chery-desktop-node22-smoke.cjs`、临时库/进程及本任务远端目录`/var/www/.chery-node22-stage-20261107`已清理；没有备份生产库或复制旧项目到备份目录。同版本Node二进制安装到低权限用户可执行位置是运行时安装，不是Node升级或项目备份。
- 前轮7份`chery-public-*`和P-05的2脚本/2日志已清理。P-06拥有的`/tmp/opencode/chery-p06-test.log`、`chery-p06-build.log`、`chery-p06-deploy.log`共3份日志已定向删除并核实不存在，未清理其他文件；采集使用无落盘只读命令，方法/断言在正式回归及本记录保留，不要求恢复时再次deploy/迁移/重启。

## 尚未执行

P-01/P-02继续留在当前任务：真实Ubuntu/SSH/helper/设备、浏览器视觉与输入、真实大流下载、进行中事务/数据库恢复。P-03部署及P-04访客实现/发布、P-05网络证据保留；P-06自动/发布修正完成，视觉待wan复验。访客HTTP/WSS不等于真实SSH或生产账号浏览器验收；取得目标、可丢弃目录和各自授权后继续采证，不默认接受未验证限制。
