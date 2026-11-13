# 技术决定与选型证据

> 决定日期2026-11-07。用户已接受推荐组合并选择自由窗口；本文件替代初期开放式UI比较。版本资料为当日调查，实际安装须固定lockfile并验证。

## 1. 本期技术决定

| 层 | 采用 | 理由/代价 | 改选条件 |
| --- | --- | --- | --- |
| 基础前端 | Vue、TypeScript、Pinia、Router | 沿用项目，组件script setup/typed props/emits，store actions | 不因桌面新增第二套框架 |
| 业务控件 | 按需Element Plus，CSS语义变量和薄封装 | 已有中文、主题、加载规范；仍需自有桌面组件 | 大量深层结构覆盖确有必要时再评Reka，不默默双库并行 |
| 桌面外壳 | 自有应用首页、任务栏、窗口、快捷设置 | 外观自由，维护应用实例/焦点/关闭流程 | 产品要求变化时回到需求，不把窗口库内部行为当业务事实 |
| 拖动/缩放 | Interact.js | 几何交互与Vue资源状态分离；最大化/最小化/键盘需自有实现 | D00发现触屏/边界/生命周期不能薄适配时回到选型 |
| Terminal | xterm.js + addon-fit | 负责仿真和输入输出，SSH仍在服务端 | 不自行重写终端仿真 |
| 编辑器 | CodeMirror 6 | 模块化，有移动编辑路径，适合配置文件 | 只有新增桌面IDE诉求且接受移动另一路径时再评Monaco |
| 桌面后端 | Node/Express CommonJS + ssh2 + ws + SQLite，独立进程 | 与现有backend代码组织一致，分离长连接资源和部署进程 | 新服务边界/协议变化需同步架构 |
| 目标helper | Ubuntu发行版Python3 + dbus-python + PyGObject/GLib | 无GUI、可处理BlueZ异步Agent；需要按能力安装包 | 精确目标版本不支持时先核验，不回退拼接自由命令 |

## 2. 当前项目证据

核对[前端manifest](../../workspace/frontend/package.json)、[后端manifest](../../workspace/backend/package.json)、[lockfile](../../pnpm-lock.yaml)、[main.ts](../../workspace/frontend/src/main.ts)、[App.vue](../../workspace/frontend/src/App.vue)、[主题令牌](../../workspace/frontend/src/assets/base.css)：Vue3.5.43、Element Plus2.14.7、Pinia4.0.3、Tailwind4.3.3、Vite8.3.4、TypeScript5.9.3。Terminal、CodeMirror、Interact.js及后端SSH/WS/multipart依赖已接入；当前验证状态见实施计划，不将安装存在等同于实机验收。

Element Plus没有在main.ts全量app.use；中文由ElConfigProvider提供。按需组件/样式和深浅主题规则由[页面布局](../frontend/README.md)维护，桌面依赖不得静态进入公开首页。

chery-fetch1.0.13已在目标项目使用；发布实现的core对FormData直接发送，普通其他载荷走JSON.stringify。故上传采用有界FormData块，不假定Blob可直接作为raw body；`useLocalCache`与`useMergeIdenticalRequest`显式关闭。库源码是本轮兼容性证据，不作为项目源码修改入口。

### 2.1 实际采用依赖与许可

2026-11-07核对本地锁与实际安装包的完整LICENSE正文、manifest引擎和peer字段；不是只看npm标签。以下新增前端包均无声明peer/Node引擎要求。用户已要求沿用Node22并先本地nvm切换验证，运行范围与安装边界见[架构](architecture.md#1-部署与模块边界)和[部署指南](deployment.md)。版本升级须重核锁、正文和适配测试。

| 依赖 | 当前锁定版本 | 发布包许可 / 兼容约束 |
| --- | --- | --- |
| `@xterm/xterm` / `@xterm/addon-fit` | 6.0.0 / 0.11.0 | MIT，分别保留xterm作者及历史版权声明；未采用search addon |
| `interactjs` | 1.10.28 | MIT，Taye Adeyemi；含依赖`@interactjs/types` |
| `codemirror` / `@codemirror/commands` / `language` / `search` / `state` / `view` | 6.0.2 / 6.11.1 / 6.13.1 / 6.7.2 / 6.7.6 / 6.43.15 | MIT，Marijn Haverbeke及其他作者 |
| `@codemirror/lang-css` / `html` / `javascript` / `json` / `markdown` | 6.3.1 / 6.4.12 / 6.2.5 / 6.0.2 / 6.5.2 | MIT；parser等传递依赖随包核对 |
| `@codemirror/lang-python` / `sql` / `xml` / `yaml` | 6.2.1 / 6.10.0 / 6.1.0 / 6.1.3 | MIT；yaml版权年份与其他包不同，分别保留正文 |
| `ssh2` / `busboy` | 1.17.0 / 1.6.0 | MIT，Brian White；manifest为旧式`licenses`，正文均在`LICENSE`；Node>=10.16.0 |
| `ws` | 8.22.1 | MIT，Node>=10；可选peer `bufferutil ^4.0.1`、`utf-8-validate >=5.0.2`，本期不要求安装 |
| 复用 `crypto-js` | 4.2.0 | MIT，Jeff Mott/Evan Vosberg；上传复用增量SHA-256，不新增全文件hash包 |

构建入口调用[许可通知收集器](../../tools/desktop-notices.cjs)：只读实际安装图，递归收集本表依赖及其传递依赖的LICENSE/COPYING/NOTICE全文（包括包内嵌套组件），在两端`dist/desktop-third-party-notices.txt`保留名称、精确版本、路径及正文，不联网。ssh2传递依赖还包含BSD-3-Clause的bcrypt-pbkdf、Unlicense的tweetnacl，以及可选cpu-features内嵌cpu_features的Apache-2.0；不能一概标MIT。缺正文或必需依赖无法解析时构建失败，可选未安装项明确注明。该通知仅覆盖桌面新增/直接复用依赖，不冒称完成整个站点的许可证审计。部署须一并保留通知及后端安装包原有许可；依赖升级后重新构建，不手改通知。

P-15旧独立Desktop构建曾由`createDesktopModuleNotices`按实际模块图收集Vue/控件/请求库许可；该随包网页已退出交付，构建源码尚待撤下，不再把其独立产物或许可缺口作为API-only映射包的前提。映射包仍须逐项核验**实际入包依赖**的精确版本/许可正文，不能以package的ISC/MIT字段替代正文、猜版权或改node_modules绕过；适用输入见[P-15事项](../plan/system-desktop-terminal/local-connection/README.md#5-待处理事项与返回条件)。主站既有通知收集规则不因此放宽。

参考cheryClaw只迁移交互目标，由本项目按新身份/协议重新实现；未复制其源码或测试正文，不依赖其package中的ISC字段获得额外授权。

## 3. 保留的替代方案及排除依据

| 候选/当日版本 | 核实事实 | 当前结论 |
| --- | --- | --- |
| Reka UI2.11.0 | MIT、Vue peer>=3.4；无样式原语，Context Menu有子菜单/勾选/键盘/长按/非模态选项 | 高定制候选，本期不引入；简单右键菜单Element Plus已有 |
| shadcn-vue | 组件源码分发，项目自己维护及跟进修复 | Reka路线起点，本期不批量生成 |
| Naive UI2.45.3 | MIT、Vue peer^3.0.0，TypeScript与主题覆盖 | 不解决桌面生命周期，当前无换库充分收益 |
| PrimeVue5.0.4 | 当前包为Community/Commercial许可；4.5.5仍MIT | 不引入，不能用旧版MIT评价最新版 |
| Fluent Web Components3.1.4 | MIT、FAST；官方并非只有React | Vue事件/主题/Shadow DOM增加适配；本期只借鉴设计原则 |
| WinBox0.2.82 | Apache-2.0；npm发布2023-07-13，仓库查询最后push2024-08-15且未归档 | 维护时间不是唯一理由；同步关闭钩子、全局栈和内置最小化增加适配，退为备选 |
| Dockview Vue8.8.3 | MIT、Vue peer^3.4；停靠/分栏/浮动/布局序列化；enterprise另有商业许可 | 停靠路线合理，但用户已选自由窗口，本期不并行引入 |
| OS.js | 完整Web Desktop平台及服务/构建体系 | 当前只需桌面层，不增加第二个平台 |
| @kiwiproject/vue-desktop1.0.1 | 发布peer精确Vue3.5.26，与项目不符；main修改不等于已发布修复 | 观察候选 |
| @vizejs/ui0.702.0 | MIT、Vue peer^3.5.0或^3.6.0-rc.11；官网描述非模态受控窗口/键盘操作 | main和发布版本不同，未完成发布版接入验证，不作为本期底座 |

PrimeUI Community官方要求组织同时满足开发者少于5、员工少于10、年收入/预算低于100万美元、外部融资不超过300万美元及类别限制，12个月续期。个人项目另有资格说明；开源项目没有独立豁免计划。此为查阅日许可事实，不判断本项目必然符合资格。

## 4. 影响实现的源码发现

- Element Plus2.14.7 Dropdown已有contextmenu、虚拟定位、append-to；没有必要仅为简单右键菜单再加整套库。
- 同版Dialog模板固定`aria-modal="true"`，焦点锁绑定visible；移除遮罩不等于普通非模态窗口。应用窗口自有实现，Dialog只用于真正确认流程。
- WinBox0.2.82 `onclose`同步判断返回值，不await Promise；异步保存要先阻止关闭再触发最终关闭。`focus()`主要管理类/层级，不替代xterm焦点恢复。
- WinBox发布版有全局窗口栈、依赖documentElement尺寸、内置底部最小化排列及iOS viewport/resize TODO；这些比“演示看起来像桌面”更影响本项目。
- Interact.js1.10.28为MIT、内置类型，当日记录发布2026-08-01；支持allowFrom/ignoreFrom、边界和unset。其负责几何，不负责整个窗口状态机。
- Monaco官方FAQ不支持移动浏览器；CodeMirror官方有模块化、移动端和可访问性设计。两者不等于完整IDE。

## 5. 交互参考及验证边界

应用首页可参考Switch/3DS的带名称图标；工作内容参考Linux/macOS的窗口与文件导航；快捷设置参考PS5控制中心。KDE强调重要操作可见、减少导航负担、小屏重排；PS5控制中心和Switcher、Switch HOME有官方原文依据。3DS仅为用户给出的视觉参照，Apple HIG本轮未取得正文，不宣称符合未核验规范。

技术选型已收束，实际UI/焦点/输入法/性能仍由D00与后续验证证明。不得把发布包能力、许可证摘要或示例成功写成本项目已通过构建/实机验收。

## 6. 来源

查阅日2026-11-07；latest链接会变化，安装时重新固定精确版本及包内LICENSE。

- [Element Plus主题](https://element-plus.org/en-US/guide/theming.html)、[2.14.7 Dropdown](https://raw.githubusercontent.com/element-plus/element-plus/2.14.7/packages/components/dropdown/src/dropdown.ts)、[2.14.7 Dialog](https://raw.githubusercontent.com/element-plus/element-plus/2.14.7/packages/components/dialog/src/dialog.vue)。
- [Reka介绍](https://reka-ui.com/docs/overview/introduction)、[Context Menu](https://reka-ui.com/docs/components/context-menu)、[shadcn-vue](https://www.shadcn-vue.com/docs/introduction)、[Naive](https://github.com/tusen-ai/naive-ui)。
- [PrimeVue5许可](https://unpkg.com/primevue@5.0.4/LICENSE.md)、[PrimeVue4许可](https://unpkg.com/primevue@4.5.5/LICENSE.md)、[Community条款](https://primeui.dev/licenses/community)。
- [Fluent](https://github.com/microsoft/fluentui)、[材料原则](https://fluent2.microsoft.design/material)。
- [WinBox发布源码](https://unpkg.com/winbox@0.2.82/src/js/winbox.js)、[许可](https://raw.githubusercontent.com/nextapps-de/winbox/master/LICENSE)、[仓库元数据](https://api.github.com/repos/nextapps-de/winbox)、[npm时间](https://registry.npmjs.org/winbox)。
- [Interact.js resize](https://interactjs.io/docs/resizable/)、[action options](https://interactjs.io/docs/action-options/)、[FAQ/清理](https://interactjs.io/docs/faq/)、[npm元数据](https://registry.npmjs.org/interactjs)。
- [Dockview](https://dockview.dev)、[包许可边界](https://raw.githubusercontent.com/dockview/dockview/master/README.md)、[OS.js](https://github.com/os-js/OS.js)。
- [Kiwi](https://kiwiproject.github.io/vue-desktop/)、[Vize](https://vizejs.dev/guide/ui/window-manager/index.html)。
- [CodeMirror](https://codemirror.net/)、[Monaco FAQ](https://github.com/microsoft/monaco-editor)、[xterm安全指南](https://xtermjs.org/docs/guides/security/)。
- [KDE简单默认](https://develop.kde.org/hig/simple_by_default/)、[布局导航](https://develop.kde.org/hig/layout_and_nav/)、[Switch HOME](https://en-americas-support.nintendo.com/app/answers/detail/a_id/22308)、[PS5控制中心](https://www.playstation.com/en-gb/support/games/customize-ps5-control-center/)。
- npm精确元数据入口：[Reka](https://registry.npmjs.org/reka-ui/2.11.0)、[Naive](https://registry.npmjs.org/naive-ui/2.45.3)、[PrimeVue](https://registry.npmjs.org/primevue/5.0.4)、[Fluent WC](https://registry.npmjs.org/@fluentui%2Fweb-components/3.1.4)、[Dockview Vue](https://registry.npmjs.org/dockview-vue/8.8.3)、[Kiwi](https://registry.npmjs.org/@kiwiproject%2Fvue-desktop/1.0.1)、[Vize](https://registry.npmjs.org/@vizejs%2Fui/0.702.0)、[chery-fetch](https://registry.npmjs.org/chery-fetch/1.0.13)。
