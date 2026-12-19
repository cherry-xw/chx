# 站内 Chat 准入与历史

站内 Chat 向所有有效登录账号开放，侧栏入口仅在登录后显示。历史归账号且保留至主动删除；管理员在站内也只能访问自己的会话和请求。退出或切换账号时清空浏览器中的 Chat 私有状态并断开当前订阅，已受理的生成继续在服务端执行。上游模型配置、预设及工具权限由 cheryNyxus 管理。

此页维护共享历史、图片附件与流式生成契约。

## 本站历史接口

HTTP 使用本站 `{data,status,msg}`。Chat 接口复用 [账号与 Token](../auth/README.md) 校验，要求有效 `sid`。Express SQLite 仅持久保存账号与 cheryNyxus 会话 ID 的映射；历史内容和请求状态由 cheryNyxus 提供。Express 从认证会话取得账号 ID，用于校验会话归属和限定上游请求；浏览器不能指定账号或登记工作台已有会话。非本人记录与不存在同为 404。响应不允许缓存；退出登录后的新请求使用失效 Token 得到 401。

| 方法 | 路径 | 结果 |
| --- | --- | --- |
| GET | `/api/chat/conversations?cursor=…` | 仅列当前账号登记的会话；按本站最近发送或改名顺序分页，返回 `{items,nextCursor}`；非法游标返回 400。 |
| GET | `/api/chat/conversations/:id` | 返回会话摘要、轮次和各轮最新尝试；父轮次指出分支关系。工作台已彻底删除的条目仍返回 `cleared: true`，标题为「历史数据已被清除」，正文为空；服务超时或离线返回读取失败。 |
| PATCH | `/api/chat/conversations/:id` | `{title}` 重命名，活动回答期间返回 409。 |
| DELETE | `/api/chat/conversations/:id` | 仅解除本站关联，工作台记录保留；已清除条目也可移除。活动回答期间返回 409，旧发送键不会重新登记。 |

## 生成与恢复

`GET /api/chat/capabilities` 返回公开模型选项、能力版本和 `maxLength`。`POST /api/chat/turns` 接收 `{requestId,conversationId,parentId,text,modelId,thinkingId,search,capabilityVersion}`；新会话的两个 ID 均为 `null`。已有会话的 `parentId` 指向同一会话的父轮次；为 `null` 时在该会话创建并列根节点。撤回后重发沿用原轮次的 `parentId`，不修改已有记录。`POST /api/chat/turns/:turnId/retry` 复用已停止、失败或中断节点的原问题，提交同一套选项及新请求键。两个写入口均返回 202 及 `{conversationId,turnId,attemptId,state}`。相同键和载荷返回原回执；键冲突或同会话存在生成返回 409。

### 图片附件

图片功能向所有有效登录账号开放。启用图片能力时，能力查询返回 `images` 限制和各模型的 `image` 标记。`POST /api/chat/images` 以 `application/octet-stream` 预上传单张静态 PNG／JPEG，`X-Image-Name` 为 URL 编码的文件名；返回 cheryNyxus 的图片 `{id,name}`。`DELETE /api/chat/images/:id` 撤销本人尚未绑定的图片。未使用的预上传按 cheryNyxus 文件清理规则回收。

发送请求可附上有序 `imageIds`。仅附一张图片时 `text` 可为空字符串；无图片或附多张时须有非空文字。纯图片消息保存为空正文和原图附件，默认描述提示仅用于模型请求。上游在原请求受理事务中绑定附件，未绑定图片不出现在历史与工作台。历史详情中的 `turn.images` 只含图片 ID 和名称；通过 `GET /api/chat/conversations/:conversationId/images/:id` 鉴权读取原图，响应不缓存。Express 校验会话关联并转发，cheryNyxus 保存与核对附件归属。重试复用本轮已绑定的原图；撤回编辑可保留、增删附件；追问仅沿当前分支加载图片，超过图片上下文上限时按完整问答裁剪。本站移除会话只解除关联；工作台彻底清除后图片不可读取，无引用文件由上游回收。

`GET /api/chat/requests/:requestId` 通过原键对账，返回受理回执及版本，或已记录的拒绝／停止状态。未查到返回 404，原会话已删除返回 410。`POST /api/chat/requests/:requestId/stop` 幂等停止对应尝试；如果先于受理，记录停止并阻止该键启动。明确拒绝的机器码置于 `data.code`。

浏览器提交时立即在当前对话展示问题，并在服务端确认前标记为发送中。受理后用服务端轮次替换临时消息；明确拒绝或受理前停止时恢复草稿。请求结果未知时继续按原键对账。

`GET /api/chat/attempts/:attemptId/stream?conversationId=…` 使用带 Authorization 的 fetch SSE；首帧为 `{type:'snapshot',snapshot}`，后续帧以 `version` 标识持久化后的 `text`、`thinking`、`step`、`start`、`terminal` 更新。终态后关闭；版本缺口或断开重订阅读取完整快照。cheryNyxus 持有生成和取消句柄，worker 重启将遗留运行记录标为中断。浏览器或登录会话断开只关闭订阅。

`thinking` 增量的 `text` 是模型实际返回的思考文本，同正文分开保存在尝试中，并从本人会话历史及快照的 `thinking` 字段恢复。没有思考的旧轮次为空，无需补录。思考不计入答复复制和后续模型上下文；删除对话时随尝试删除。

会话轮次的 `sentAt` 是首次受理的 Unix 毫秒时间，重试不会修改。成功终态及尝试快照的 `contextEstimate` 为 `{tokens,limit}`，表示最后一次模型调用的输入与最终回复正文的近似 token 数及当时的上下文上限。它不累计多次调用，也不加入最终调用的思考输出。旧记录或未完成尝试缺失的估算显示为未记录，进行中显示待完成；旧轮次不回填时间。

配置 `SITE_CHAT_UPSTREAM_URL`（私网 HTTPS origin）及 `SITE_CHAT_UPSTREAM_TOKEN_FILE`（服务凭据文件）。除空列表外，读取历史与生成均依赖私网连接；代理只放行带专用鉴权的内部路径。

站内 GPT 的公开模型 ID 由 cheryNyxus 站内配置绑定到专用 Chat Completions 模型条目。工作台为相同模型配置 Responses 时，维护独立的站内绑定，避免工作台协议变化使模型从站内列表消失。

## 代码与验证

- 在[站内 Chat](https://www.xcherry.top/#/main/services/chat) 用同一账号跨端核对单图、图文搜索、停止与刷新恢复、撤回后分支及工作台历史。换另一账号确认会话和原图均不可访问。
- [`createApp`](../../workspace/backend/app.js) 挂载 [`createSharedChat`](../../workspace/backend/routes/sharedChat.js)，校验本站登录会话及归属，再调用私网历史和生成接口。新会话受理回执丢失时，用原请求键对账，无需重发问题。
- cheryNyxus `apps/backend/src/service/siteChat/` 维护站内分支、尝试和请求键，并复用工作台会话与消息存储。工作台可查看、归档和彻底删除站内会话；发送和编辑仅通过本站专用预设。模型上下文只使用选定路径上的完整祖先问答及当前问题。
- 浏览器由 [`useChat`](../../workspace/frontend/src/features/chat/useChat.ts) 管理生成、订阅及切换账号；[`auth.test.js`](../../workspace/backend/tests/auth.test.js) 随 `npm run test:backend` 验证准入、隔离、停止、注销、恢复及解除关联。
