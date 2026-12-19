# 全站 Web 移动端适配开发设计稿

**文档创建时间：** 2026-12-19T09:29:18+08:00

**状态：** 待综合验证

**计划形式：** 单页

## 目标与边界

用户已授权继续至所有阶段结束后直接部署前端。公共 UI 和每个子页面均需适配，验收覆盖进入、操作、等待、反馈、异常恢复和返回。外部站点只检查本站入口与跳转。发布前隔离未上线的设备互传并行工作。

按上线反馈改为顶部两行、站内页签下拉，保留两处独立搜索、聊天触屏手动聚焦。现行行为以[页面布局](../../frontend/README.md)、[认证](../../auth/README.md)、[设备控制](../../iot/README.md)和 [SSH 桌面](../../desktop/README.md)为准。

## 现状与技术选择

2026-12-19 静态核对[主路由](../../../workspace/frontend/src/router/main/index.ts)、[练习路由](../../../workspace/frontend/src/router/practice/index.ts)及[登录入口](../../../workspace/frontend/src/router/index.ts)。首页与服务已有容器查询，聊天已有窄屏抽屉和可视视口处理。[应用框架](../../../workspace/frontend/src/components/layer/container.vue)初始化时按 760px 折叠侧栏，开关为 26×26px；[页签](../../../workspace/frontend/src/components/layer/TabManage.vue)支持横向拖拽；[确认弹窗](../../../workspace/frontend/src/components/layer/SecondConfirmation.vue)指定宽度 480。误触、手势冲突和溢出是待真机验证的风险。

**推荐同一套路由、业务状态和页面主体，按组件选择适配方式。** 独立移动站会重复维护页面和权限流程；纯 CSS 能重排布局，但无法为依赖拖放的工作流提供点击添加操作。按以下顺序选择最简单的可行方案：

| 场景 | 实现建议 | 示例 |
| --- | --- | --- |
| 内容相同，仅空间变化 | 页面内用 `@container` 调整列数、换行和详情位置，公共框架用 `@media` | 首页卡片、服务列表、表单 |
| 操作入口或信息顺序不同 | 局部替换 Vue 展示组件，共享数据、权限、提交和错误处理 | 邀请码表格与卡片、导航、页签面板 |
| 多面板或长期运行的任务 | 上层持有业务状态，切换周边面板，保持核心实例挂载 | 聊天生成、MQTT 连接、终端、画布 |

用 `matchMedia` 监听框架布局变化并在卸载时清理。页面按实际可用宽度决定布局，窄窗口仍可用鼠标键盘。

## 公共交互设计

- **导航与站内页签**：实现边界见[页面布局](../../frontend/README.md#布局边界)。外观和动效保留在顶栏；[更多应用](../../../workspace/frontend/src/components/layer/MobileNavigation.vue)只展示可见的其余应用。各页仍需分别核对滚动、筛选和草稿恢复。
- **触控与返回**：主要热区至少 44×44 CSS px，输入字号 16px，另计安全区。长按、悬停、右键、双击和拖拽均提供可见的点击替代入口。避免全局横滑切页。
- **弹层与输入**：短确认框限制在可用宽度内，长表单或详情可全屏。打开时隔离背景滚动和焦点，关闭后焦点返回触发处。建议返回先关闭最上层，再按原导航返回；未保存内容遵循原确认流程。结合 `dvh`、安全区和已有 `visualViewport` 处理键盘遮挡，保留浏览器缩放。

## 小任务台账与逐页验收

每项从链接进入实现位置。复杂度 1–5，依据列说明主要风险。P03–P09 可在公共框架稳定后分别推进。

| 小任务 | 状态 | 复杂度与依据 | 依赖 | 范围与建议 | 可观察的验收结果 |
| --- | --- | --- | --- | --- | --- |
| P01 | 已完成 | 3：跨设备输入 | 无 | [基础样式](../../../workspace/frontend/src/assets/base.css)：公共尺寸、安全区、动态视口 | 窄屏鼠标、平板触控均可操作，放大文字后主要控件仍可达 |
| P02 | 已完成 | 4：页签生命周期 | P01 | [框架组件](../../../workspace/frontend/src/components/layer/)：导航、Header、站内页签、确认框 | 登录前后入口正确；切换、取消关闭、旋转屏幕均不丢现场 |
| P03 | 已完成 | 3：搜索与排序 | P02 | [首页](../../../workspace/frontend/src/pages/main/entrance/)：常用网格、横向专题、独立站内搜索；预设收纳，编辑时提供手柄及移动按钮 | 拼音查找、访问、返回位置、详情关闭、排序刷新恢复均正确；滚动不误排 |
| P04 | 已完成 | 2：可见性边界 | P02 | [个人服务](../../../workspace/frontend/src/pages/main/services/index.vue)：单列卡片、分类筛选、网络入口换行 | 公网、隧道、局域网入口可区分；退出后私有内容和内网链接收起 |
| P05 | 已完成 | 3：权限与提交 | P02 | [登录注册](../../../workspace/frontend/src/pages/login/index.vue)单列表单；[后台](../../../workspace/frontend/src/pages/main/admin/index.vue)邀请码卡片、Pocket ID 分组配置 | 键盘展开可提交；验证失败能修正，登录回跳正确；管理员可复制邀请码、识别保存结果，非管理员不可操作 |
| P06 | 已完成 | 4：流式状态与键盘 | P02 | [聊天](../../../workspace/frontend/src/features/chat/ChatWorkspace.vue)：复用历史和分支抽屉，增加触控预览，优化附件、模型选择及消息操作 | 键盘不挡发送和停止；上传失败可重试；切换分支定位正确；旋转不重复发送或丢草稿 |
| P07 | 已完成 | 4：长连接与设备反馈 | P02 | [MQTT](../../../workspace/frontend/src/pages/main/mqtt/)：保留控制、管理、外部调试边界；调试内切换连接、订阅、消息，详情单独查看 | 切换分区不重连、不丢订阅或表单；设备编辑可取消；控制区分等待、已生效、失败和结果未知，不自动重复下发 |
| P08 | 已完成 | 4：画布手势 | P02 | [工作流与绘图](../../frontend/README.md#工作流与绘图) | 触屏可添加、连线、配置、撤销和保存；横竖屏后静态画布重绘；[博客](../../../workspace/frontend/src/pages/main/blog/index.vue)现为空容器，仅核对导航及布局 |
| P09 | 已完成 | 3：身份与会话切换 | P02 | [SSH 连接管理](../../../workspace/frontend/src/pages/desktop/connections.vue)：连接列表、编辑表单、核验反馈 | 访客和账号模式隔离，连接失败可修正，返回配置恢复原页签 |
| P10 | 已完成 | 5：多应用状态 | P09 | [SSH 工作区](../../../workspace/frontend/src/pages/desktop/index.vue)：单窗口、任务切换、终端辅助键、多文件上传与操作菜单 | 切换不重建会话；终端输入、文件传输与编辑、系统操作均有触控路径；关闭仍执行原确认 |
| P11-R1 | 已完成 | 3：跨屏切换与文字重排 | P02–P09 | 按用户实测修正导航、站内页签与小字 | 横竖屏无左栏和页签行；顶部页名下拉可切换、排序及关闭；内容可读可点 |
| P11 | 进行中 | 4：跨页真机回归 | P03–P10、P11-R1 | 联合验证及文档同步 | 各页正常和失败路径均有结果，桌面端与移动端分别验收 |

## 综合验证与交接

1. 实施后按[项目验证入口](../../../AGENTS.md)执行前端类型检查、ESLint、`npm run test:frontend` 和 `npm run build:frontend`。重点回归权限过滤、页签关闭失败、断点往返时实例数量与副作用。自动检查不能替代触控验收。
2. 由 wan 在 iOS Safari、Android Chrome 真机检查横竖屏、键盘、浏览器返回、底部安全区和长内容滚动。建议覆盖 320、360、390、430、768、1024px，补测断点两侧；桌面按[现有验收矩阵](../../frontend/README.md#验证)回归侧栏、键盘、主题及 7:1 文字对比度。
3. 逐页记录设备、身份、操作、期望、实测与阻塞原因。覆盖加载、空数据、无权限、网络失败及恢复；除画布、代码、报文等局部区域外，页面不应横向溢出。没有对应账号、设备或真实环境的项目标为未验证。

## 待处理事项

- P11 人工项（wan，已批准先上线再真机验收）：iOS Safari、Android Chrome 与桌面端按台账逐页核对。从[首页](https://www.xcherry.top/#/main/entrance)进入更多，另直达[工作流](https://www.xcherry.top/#/main/workflow)、[绘图 1](https://www.xcherry.top/#/practice/draw)、[绘图 2](https://www.xcherry.top/#/practice/navigation)（沿原导航隐藏），切换站内页签、横竖屏及浏览器返回；核对六主题文字对比度、滚动、软键盘与安全区。
- 用授权账号测试密码与 Pocket ID 回跳、邀请码、[聊天](../site-chat/README.md)上传和横屏发送/停止；[设备](../esp01-control/README.md)断开负载后核对控制及回执；用测试 SSH 目标验证[桌面](../system-desktop-terminal/README.md)身份确认、任务切换、辅助键、文件编辑/多选上传及取消关闭。缺账号和实机时保持未验证。并行[设备互传](../device-transfer/README.md)仅本地核对权限入口，双端验收归原任务。
- 进入验收和最终删除计划前由 wan 审批。

## 当前恢复检查点

**收尾：** P01–P10 和 P11-R1 已提交至前端 `4746a0c`。**验收：** P11 真机与桌面人工项待执行，见[待处理事项](#待处理事项)。以下公网检查仅对应各自发布版本。

P11-R1：用户反馈移动端仍见侧栏、页签行且文字偏小。1.0.91 在 760px 以上恢复桌面框架，首页和服务有 10–12px 正文。2026-12-19 已按[布局边界](../../frontend/README.md#布局边界)修正，前端 `80e69da` 工作区 `pnpm type-check`、`pnpm lint`（0 错误、8 警告）、`npm run test:frontend`（500/500）、`npm run build:frontend` 均退出 0。Chrome 离线加载 `workspace/frontend/dist`，模拟触屏 320、390、844、980、1100px 核对首页、服务、聊天访客页、SSH 配置、MQTT 访客页、工作流、登录；首页和服务除站点图标外可见文字至少 14px，页名下拉切回首页成功，1366px 鼠标布局保留侧栏和页签行。

2026-12-19 15:22（UTC+8）按用户要求发布 1.0.92 至 `https://www.xcherry.top/`，已隔离设备互传，`npm run build`、`npm run test:entrance`（498/498）通过。1.0.91 备份 `/var/backups/chery-web-1.0.91-ScEmFJUX.tar.gz`。公网 108/108 文件 HTTP 200 且 SHA-256 匹配，Chrome 模拟触屏验证 390px 和 844px 顶部导航、无侧栏和页签行、页名下拉切回首页、站点名称 16px。下一步 wan 在手机横竖屏复核上述交互、文字及[待处理事项](#待处理事项)。

### 前版发布依据（不含 P11-R1）

2026-12-19，前端 `80e69da` 工作区 P01–P10 实现完成，用户要求继续所有阶段并部署。P11：`pnpm type-check`、`pnpm lint`（0 错误、8 警告）、`npm run test:frontend`（500/500）和 `npm run build:frontend` 退出 0，产物 `workspace/frontend/dist` 含并行设备互传，不能直接发布。覆盖[页签和视口](../../../workspace/frontend/tests/desktop/connection-panel.test.mjs)、[聊天](../../../workspace/frontend/tests/chat-conversation.test.mjs)、[指令防重发](../../../workspace/frontend/tests/mqtt.test.mjs)、[工作流历史](../../../workspace/frontend/tests/entrance.test.mjs)和[终端输入隔离](../../../workspace/frontend/tests/desktop/terminal-component.test.mjs)。

隔离包 1.0.91：从前端工作区排除互传源码和测试，路由、导航、图标、测试脚本取 `80e69da`，沿前端发布脚本递增版本。`npm run build` 与 `npm run test:entrance`（498/498）退出 0。Chrome 拦截加载本地产物，10 个访客路由 × 10 种宽度（320–1440px）所检外框未横向溢出；聊天、MQTT 只覆盖访客提示。模拟触屏核对添加、配置、连线、撤销重做、IndexedDB 写入及旋转后节点居中，2D 尺寸匹配；WebGPU 在默认环境有不支持提示，SwiftShader 横竖屏均显示居中正方形。

用户选择“先上线，随后真机验收”。2026-12-19 前端 1.0.91 已发布到 `https://www.xcherry.top/`。1.0.90 备份 `/var/backups/chery-web-1.0.90-lxVEYNRg.tar.gz`，保留旧哈希资源，校验后原子替换首页。公网 108/108 文件 HTTP 200 且 SHA-256 匹配；Chrome 390px 经更多打开博客，直达工作流添加触发器、打开绘图 2，返回首页切换 1366px，未捕获页面异常。发布临时目录已清理。下一步 wan 按[待处理事项](#待处理事项)反馈设备、身份、操作和实际结果，保留计划至最终审批。
