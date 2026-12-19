# 设备互传

登录后从导航进入 `transfer`（`/main/transfer`），手机从更多应用进入。[页面](../../workspace/frontend/src/pages/main/transfer/index.vue)使用 [useTransfer](../../workspace/frontend/src/pages/main/transfer/useTransfer.ts) 管理会话和订阅，[useDirect](../../workspace/frontend/src/pages/main/transfer/useDirect.ts) 管理直连，[fileChannel](../../workspace/frontend/src/pages/main/transfer/channel.ts) 负责分块和回执。接口见 [transferApi](../../workspace/frontend/src/api/transfer.ts)、[createTransfer](../../workspace/backend/routes/transfer.js)，SQLite 迁移见 [initSchema](../../workspace/backend/db/sqlite.js) 的 `011_transfer_messages`。

## 文本与在线状态

沿用[本站会话](../auth/README.md)，服务端从有效 sid 取得账号。`/api/transfer` 下普通响应为 `{status,msg,data}`；无效会话 401，非法输入 400，目标不可见 404。单进程按账号推送，退出关闭该会话订阅。页面离开或后台空闲 30 秒释放订阅与直连，回来重新获取快照；切换账号清空本地状态。

- `GET /events?name=手机`：带 Authorization 的 SSE，首帧 `ready` 含临时端点 id 和最近 50 条文本，后续 `peers` 为在线列表，`message`、`remove` 同步增删；断线重订阅覆盖快照。`GET /messages?before=51` 按 id 向前取 50 条。
- `POST /messages` 如 `{from:"端点id",key:"请求键",text:"链接"}`，SQLite 按账号和键去重，返回 `{status:true,msg:"",data:{id:1}}` 表示已保存。手动粘贴、复制，正文上限 16000 个 UTF-16 单元。`DELETE /messages/:id` 删除一条，`DELETE /messages` 清空本人记录。文本保留 7 天，到期不可读，定期清理。
- `POST /signal` 如 `{from:"a",to:"b",call:"协商id",type:"offer",sdp:"…"}`，只向同账号在线端点转发 `offer/answer/close`，发送方绑定当前会话。目标离线返回 404，界面提示重试。

## 文件与状态

选定一个在线端点发起 WebRTC DataChannel 直连。状态图标配文字：等待设备、建立中、已直连（内网未确认）、疑似内网直连、断开。仅通道双向探测成功且当前选中候选对两端均为私网 host 才推断内网；地址缺失、路径切换时撤销推断。区分服务器同步与直连。

单文件 ≤100 MiB，分块发送，收到对端完整长度回执后才显示送达。中断不保存残片。发送端随后以 `{from,key,filename}` 代替文本写入同一时间线，失败单独提示。图片和文件的内容字段仅保留文件名，不存二进制、缩略图、路径、大小或下载地址；沿用文本的保留和删除规则。接收端在当前页面下载或预览图片，退出或刷新前需自行保存。

## 验证

`npm run test:backend` 验证登录、账号隔离、历史与信令；`npm run test:frontend` 验证模式推断和文件收发。wan 用同账号手机和电脑核对同步、删除、重连、后台释放、切网图标、深浅主题和文件完整性；检查网络请求无文件上传，另一账号不可发现设备或读取历史。
