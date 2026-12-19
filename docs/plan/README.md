# 当前实施计划

维护未完成任务与恢复入口；长期布局约定见[页面布局](../frontend/README.md)，多用户认证契约见[多用户认证](../auth/README.md)。

下列任务均未最终收尾。人工验收由 wan 执行，操作与反馈入口见对应任务。

| 任务 | 状态 | 范围与收尾事项 | 人工验收 |
| --- | --- | --- | --- |
| [全站 Web 移动端适配](web-mobile/README.md) | 待综合验证 | 1.0.92 已发布修正，待完成 P11 | 待执行：真机导航、页签、字号及各页交互 |
| [设备互传](device-transfer/README.md) | 待综合验证 | 前端 1.0.94、后端 1.0.25 已上线，待双端验证 | 待执行：文本同步、文件直传、断网与账号隔离 |
| [Web 后端迁移](web-backend-migration/README.md) | 执行中 | 已切换，待核对 Pocket ID DNS、续证和回退资料清理时间 | 待执行：登录、Chat、SSH、MQTT 和旧入口 |
| [站内 Chat](site-chat/README.md) | 待综合验证 | 共享历史和图文提问已上线，待批准实机验收 | 待执行：多端交互、图文与账号隔离 |
| [iot-mqtt](iot-mqtt/README.md) | 规划中 | 固件仅有骨架，待接板确认硬件、TLS 与恢复契约 | 尚未进入：缺目标板及实验确认 |
| [ESP-01S 控制](esp01-control/README.md) | 执行中 | Web 绑定已上线，待生产账号、TLS 固件及工测 | 阻塞：工位未开放，待真机和二次验证 |
| [robot-speech](robot-speech/README.md) | 规划中 | 调研结束，暂缓网页实验和设备实现 | 尚未进入：未实施 |
| [SSH 应用桌面开发](system-desktop-terminal/README.md) | 执行中 | P-15 网站直连前端已实现，待映射后端及 Windows 原生管理 | D09 阻塞：浏览器、SSH 与设备实测未完成 |
| [终端目录与 Git 侧栏](terminal-directory-git/README.md) | 执行中 | 目录、暂存及提交文件查询已提交，待核对迁移后运行版本 | 待执行：浏览器和真实 SSH 的 V-TERM-GIT |
