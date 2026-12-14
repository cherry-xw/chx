# SSH 桌面需求开发规格

> 版本：v1，2026-11-07。本文档集维护实现契约和部署测试入口，不是功能已上线或实机已验收说明；当前状态以实施计划为准。
> 用户已确认技术方向与首期边界，并要求先完成详细规格再进入开发；实现进度、授权和环境缺口唯一维护在[实施计划](../plan/system-desktop-terminal/README.md)。

UI工作先读[DESIGN.md设计语言](DESIGN.md)，再读业务专题。设计语言记录已确认的方向、共享主题与标尺令牌；组件标尺、右键菜单矩阵和完整交互细化见[P-07设计稿](../plan/system-desktop-terminal/interaction-design.md)。

## 阅读顺序与事实归属

| 开发意图 | 唯一规格入口 | 主要实现范围 | 验证入口 |
| --- | --- | --- | --- |
| 确认首期范围、模块编号和完成定义 | [需求基线](requirements.md) | 全链路 | [需求验收矩阵](verification.md) |
| 统一桌面视觉、状态与组件语法 | [设计语言](DESIGN.md)、[P-07设计稿](../plan/system-desktop-terminal/interaction-design.md) | 共享主题、shell、各桌面APP | V-UI；设计稿的符合性检查 |
| 确认依赖、许可、选型理由与替代条件 | [技术决定及证据](technology.md) | 前端依赖、窗口引擎、编辑器、许可通知收集器 | 两端构建、依赖通知测试 |
| 定义部署进程、资源所有权、存储与配置 | [架构与数据](architecture.md) | 前端 desktop、后端独立 desktop 进程 | V-ARCH、V-OWNER |
| 准备部署、配置预检、反代与 helper 安装/恢复 | [部署测试指南](deployment.md) | `desktop/bin/`、`desktop/deploy/` | V-ARCH、V-INSTALL |
| 接入站点登录、刷新、退出及服务器撤销 | [桌面关联登录会话](../auth/desktop-sessions.md) | 现有认证模块及 desktop auth adapter | V-AUTH |
| 开发连接页、档案、主机信任与 SSH 生命周期 | [连接与 Terminal](connection-terminal.md) | desktop connection/SSH、连接页、xterm | V-CONN、V-TERM |
| 开发终端内的目录、暂存、提交历史与提交文件列表 | [终端侧栏](connection-terminal.md#6-终端目录与-git-侧栏)、[Git API](protocol.md#终端-git-api) | TerminalApp、TerminalSidebar、远端 Git 固定操作 | [V-TERM-GIT](verification.md#v-term-git) |
| 开发应用首页、窗口、任务入口与响应式 | [桌面与交互](shell-ui.md) | desktop shell/windows、主题、路由 | V-SHELL、V-UI |
| 开发目录、创建、查看编辑与待上传队列 | [文件与任务](files-tasks.md) | SFTP、文件 APP、共享上传面板、CodeMirror、任务中心 | V-FILES、V-EDIT、V-TRANSFER |
| 开发基础网络查看、Wi-Fi、蓝牙、音量和 helper | [Ubuntu 系统能力](system-helper.md) | 固定SSH网络采集、网络面板/诊断、helper bridge与目标Python helper | V-SYS、V-INSTALL |
| 实现 HTTP、WebSocket、helper 消息与错误处理 | [接口与事件契约](protocol.md) | `api/desktop.ts`、服务端 routes/ws、helper stdio | V-API |
| 对照参考 Terminal、定位现有代码与安排施工 | [开发映射与迁移](development.md) | 三个工作区的具体入口与新增边界 | D00–D09、V-REG |
| 定位本地宿主/扩展既有成果与待撤下网页入口 | [P-15计划](../plan/system-desktop-terminal/local-connection/README.md)、[开发映射](development.md) | 唯一backend核心、宿主/扩展；独立网页退出交付但源码尚在 | V01–V12适用子集；V13退出，旧局部结果不当新链路证据 |
| 设计网页SSH接口映射、密钥与本机管理/托盘 | [08完整方案](../plan/system-desktop-terminal/local-connection/08-direct-connection.md)（方向/密钥已选，后端整体细化待确认） | 拟增固定SSH目标→HTTP/WS映射、逐条资源管理/原生设置；移除网页托管/构建装配依赖，网站接入后做 | P-15 V14-01–33，全部待执行 |
| 执行自动化与人工验收 | [验证规格](verification.md) | 项目测试、目标设备与浏览器 | 计划中的综合验收任务 |

## 使用约定

- 需求编号 `R-*` 标识业务与质量目标；模块 `M-*` 用于分工；任务 `D*` 和验证 `V-*` 用于实施、追踪。编号不是重复定义同一事实。
- “已确认”只用于用户明确决定；协议字段、初始限额、默认交互是本轮工程细化。发现它们会改变已确认范围时回到计划登记，不暗中删功能。
- 源码和验证入口见开发映射；规格要求、自动回归和真实验收分别说明。库支持某能力不等于本项目已通过实机测试。
- 真实目标的精确 Ubuntu 点版本、硬件和权限仍需采证。软件可正确展示缺失能力，但不能用“降级成功”冒充 Wi-Fi、蓝牙、音量的真实动作已验收。
- 认证字段由认证专题维护，协议消息由接口专题维护，各 APP 只定义业务行为；计划只保留进度，不复制契约正文。
