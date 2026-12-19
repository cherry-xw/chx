# 文档导航

项目配置、执行规则和验证边界以 [AGENTS.md](../AGENTS.md) 为准。

| 修改意图 | 领域入口 |
| --- | --- |
| 拉取、初始化、日常开发与前后端构建部署命令 | [Monorepo 使用指南](guides/monorepo.md) |
| 调整首页、个人服务、站内 Chat、MQTT 工作台的布局、应用页签与首屏依赖加载 | [页面布局](frontend/README.md) |
| 对接 ESP-01S、维护 MQTT Broker、设备权限及实时控制 | [继电器控制](iot/README.md) |
| 调整站内 Chat 账号隔离、共享历史、图片附件及流式回复 | [站内 Chat 准入与历史](frontend/chat-history.md) |
| 调整本地密码与 Pocket ID OIDC 登录、SQLite 多用户与双 Token 自动刷新 | [多用户认证](auth/README.md) |
| 开发 SSH 应用桌面、Terminal、文件管理及 Ubuntu 系统控制 | [SSH 桌面需求开发规格](desktop/README.md) |
| 规划浏览器插件、本地运行项目及后续AI逐阶段开发 | [本地连接详细开发计划](plan/system-desktop-terminal/local-connection/README.md)（仅文档，架构已确认）、[项目登记](guides/monorepo.md#1-仓库结构) |
| 跟踪当前实施与恢复 | [实施计划](plan/README.md) |
| 需求调查、技术选择、设计与实施交接 | [需求设计规范](standards/documentation/requirements-design.md) |
| 维护文档结构与内容、升级规则包 | [文档管理方案](standards/documentation/README.md) |
| 运行与维护计划检查器和查看器 | [Plan Viewer](../tools/plan-viewer/README.md) |

其他业务领域尚未建立模块文档，从 [项目配置](../AGENTS.md) 的领域路由定位。`superpowers/` 是历史设计资料，不作为现行布局规则来源。
