# 当前实施计划

维护未完成任务与恢复入口；长期布局约定见[页面布局](../frontend/README.md)，多用户认证契约见[多用户认证](../auth/README.md)。

| 任务 | 状态 | 范围 |
| --- | --- | --- |
| [Web 后端迁移](web-backend-migration/README.md) | 执行中 | www 保留前端，service 承载后端、HTTPS 与长连接；已切换，待实际业务验收 |
| [站内 Chat](site-chat/README.md) | 待综合验证 | 共享历史与登录账号图文提问已上线，待实机验收 |
| [iot-mqtt](iot-mqtt/README.md) | 规划中 | 已选 AP+STA 先登记、Web 后认领的实施方向；正在补齐硬件、身份、TLS 与恢复契约 |
| [ESP-01S 控制](esp01-control/README.md) | 执行中 | 旧版已上线；Web 出厂预注册、绑定与转让已本地实现，待实机接入和切换 |
| [robot-speech](robot-speech/README.md) | 规划中 | 前期调研结论：当前单片机自研机械语音收益不足，暂不做方案细化、网页实验或设备实现 |
| [SSH 应用桌面开发](system-desktop-terminal/README.md) | 执行中 | P-15网页SSH接口映射/去本地网页，网站`local-direct`前端已先行实现；本地映射后端与原生管理待衔接。其他在途成果/未验收边界见总任务 |
| [终端目录与 Git 侧栏](terminal-directory-git/README.md) | 执行中 | 终端内按需读取目录、管理文件、暂存／取消暂存和查看提交历史 |
