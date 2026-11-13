# 03 网页接入、交互与原功能保持清单

> 开发中的执行规格。状态/授权见[入口](README.md)。原业务契约不在此复制维护，以下每项是本地模式的明确交付义务，不得因“原来已有”省略接入和验收。新增消息/限额引用[02](02-bridge-protocol.md)，本地身份引用[01](01-core-host.md)。

原网站云/扩展、网站账号规则保持，“网页不持有本地token”只适用于扩展transport。07独立Desktop网页退出交付，待撤下专属入口/构建；新公网网页SSH映射/密钥及内存页面token见[08](08-direct-connection.md)。第5节功能保持表仍约束新链路，不复制APP或把只连通终端当作全功能完成。

公网网页直接访问本地HTTP/WS的新增方向见[08](08-direct-connection.md)，推荐细化待整体确认，尚未实施。本页“网页不持有本地token”约束原扩展通道；不能据此将08跨站认证强行设计成扩展依赖，也不能用08提案放宽原扩展安全边界。第5节保持表同样作为direct全功能验收基线。

## 1. 文件级改造地图

| 现有/拟新增位置 | 必须处理的符号/职责 | 完成判据 |
| --- | --- | --- |
| `workspace/frontend/src/api/desktop.ts` L297–417 | DesktopRequestOptions、desktopRequest、requestDesktopJson/Binary、DesktopClientError | 增加运行transport分派；accountRequest始终网站tServe；错误/headers/blob/abort一致 |
| 同文件 L309–314 | get/set/clearDesktopIdentity | 支持local，不能将local伪装account/guest；网页不保存本地token |
| 同文件 uploadSingleChunk / createUploadSession / completeUploadSession | 现有分块和幂等键生成 | 一次用户意图固定幂等键，桥接复制它；FormData只在适配层解构/重建 |
| `src/features/desktop/runtime/DesktopRuntime.ts` L127起 | ws成员、ensureWebSocketConnected、connectWebSocket、sendTerminalInput/resize/ack、closeWebSocket | 使用窄transport socket接口；cloud沿原WebSocket，local沿扩展Port；保留generation、inputSeq、事件seq和重同步 |
| 同文件 L428–463 | triggerBrowserDownload | cloud沿同源POST表单；local用download.start；保留OperationDto返回与任务关联，不在APP另造下载器 |
| 同文件 L234–250 | ping/网站auth.expiring处理 | ping所有权按transport区分；local续期由扩展，禁止调用网站refreshSessionToken |
| `src/stores/desktop.ts` L160/521起 | authMode、initializeDesktop、ensureDesktopInitialized | local先完成扩展session再createDesktop；account/guest云路径原行为；清理失败/迟到创建防泄漏 |
| 同文件 L572起/796起 | loadConnectionProfiles、createConnectionAttempt | 云CRUD照旧；本地连接剥离所有profileId且保留展开参数/rememberHostKey，不仅剥local_ |
| 同文件 resetHostTrust / shutdownDesktopInstance / onTokenCleared / onTokenSessionChanged | 信任范围、退出、账号轮换 | local关闭对应Port/sid；同网站sid轮换不关；换账号/登录/退出不认领旧资源 |
| `src/stores/desktopUploads.ts` | 目标快照/队列/operation关联 | 原队列仍owner；transport切换后旧File/回执不得进入新桌面 |
| `src/pages/desktop/connections.vue` | 配置页、去登录前检查、安全说明 | 增最小通道选择与本地接入状态；不增加第二套连接表单 |
| `src/pages/desktop/layout.vue` / `index.vue` | 共享runtime/guards/缓存、内联密码与workspace | 配置→密码仍同一个attempt；内部切页不关闭Port；真正离开才释放 |
| `src/features/desktop/apps/fileSession.ts` / ViewerApp/EditorDocument | 缓存key、Blob、草稿 | 本地owner/desktop/connection/generation隔离；图片URL释放、文本编码/版本不变 |
| 拟新增`src/features/desktop/transport/{types,cloud,extension,index}.ts` | 最小传输接口/实现 | 只处理通道/身份事件，不实现SSH/SFTP/任务状态机 |
| 拟新增`src/api/desktopBridge.ts` | 本地桥接API类型及错误 | 禁any；结构化消息unknown先验证；普通APP不import chrome |

修改前读真实源文件，不凭行号替换。所有已有路由保留name与懒加载，Pinia只通过action变更，Vue使用typed script setup/scoped样式；新增依赖必须说明必要性，不给每个APP装扩展SDK。

## 2. transport抽象契约

接口采用“能覆盖现有用法的窄接口”，不克隆整个DOM WebSocket。建议：

- `kind: 'cloud' | 'local-extension'`。
- `prepare(context,signal)`：检测/建立所需运行身份，返回非秘密上下文；不得创建SSH。
- `request(path,options,responseKind)`：返回`{status,headers,body}`；headers在网页还原为Headers，错误统一DesktopClientError。
- `openControl({desktopId,ticket,onFrame,onClose,onError})`：返回`send(frame)/close()/state`；ready由核心事件判定，不以物理Port连上判业务就绪。
- `startDownload({desktopId,operationId,ticket,expiresAt})`：cloud原表单、本地原生download。
- `release()`：停止新动作、取消本页面在途请求、释放WS/会话，幂等，保留调用方可观察失败。
- `onIdentityExpiring`策略由transport处理；网页APP不判断Chrome版本或Pair token。

**路由优先级必须固定：** accountRequest→网站tServe；否则按desktop当前冻结的transport。一个已创建desktop的transport不可原地更改；切换必须关闭旧资源并新建上下文。API模块目前有全局desktopIdentity；本次一个浏览器页面仍一个桌面runtime，不扩成多连接产品，但异步请求必须捕获旧transport/generation，不能到回执时才读全局当前值。

连续异步流程通过API的`captureDesktopRequestContext`捕获身份/transport/代号，并传给后续请求；Runtime分块、完成与尽力取消不得重新选择通道。旧本地/guest清理只用原凭据；旧account上下文已失效时拒绝请求，不借新网站账号执行清理。每个await后仍须核对Runtime代号和上传取消状态，迟到ACK/完成不更新新页面。该切口不向网页暴露任何本地token。

连接创建/认证/取消/断开、关闭确认及显式重连同样捕获生命周期：旧回执不重新缓存密码，不解除新操作的guard，也不把已缓存密码提交给替换后的attempt。严格关闭在原上下文已被替换时返回未完成，调用方不得继续切换连接方式或重新初始化；旧资源通知仍用原凭据发出。

`AbortSignal`已aborted时不发消息；发送后cancel只终止等待/HTTP，业务取消由原流程处理。监听器finally移除，port销毁reject所有pending，map清空。响应在关闭后到达，若包含已创建资源必须按旧context尽力清理，不能污染新store。

## 3. 可见交互与状态

### 3.1 通道选择与默认

配置页安全说明下增加紧凑“连接方式”控件：`服务器中转` / `本机直连（需扩展）`，初次缺省服务器中转，保留原用户习惯；选择记为非秘密浏览器偏好，不写云档案。没有检测到扩展不能自动切回云，避免用户以为SSH正文仍留在本机。

此控件与档案“本地/云端保存”必须分开：**连接方式决定谁发起SSH，保存目的地决定参数存在哪里。** 档案卡仍显示原保存来源；不将“本地保存”误标为“本机直连”。同一档案可由两种通道连接，不复制卡片。

有活跃attempt/SSH/草稿/上传时切换：先运行原统一关闭守卫→取消/关闭旧上下文→成功后保存新选择；取消或关闭失败保留旧选择，不先改radio再后台偷偷关闭。未连接仅配置草稿时切换不丢字段、不触发网络保存。

### 3.2 本地接入状态表

| 状态 | 页面文案/动作 | 原业务可用性 |
| --- | --- | --- |
| 未检测 | “使用本机直连前，请确认扩展和本地程序已准备好”＋检测 | 配置本地保存始终可用；不预先建立session |
| 扩展缺失 | “未检测到浏览器扩展”＋安装说明/重新检测 | 去登录点击时就地阻断；云档案请求仍按网站身份 |
| 版本不支持 | “当前扩展/本地程序版本不兼容”＋实际版本 | 不降级JSON/Base64或换云 |
| 本地未运行 | “本地程序未运行或端口不一致”＋端口/重试 | 不猜是SSH目标错误；页面不能直接启动exe |
| 未配对 | “请在本地托盘复制配对码，并在扩展设置中完成配对” | 网页不接收配对码或长期凭据 |
| 可用 | “本机直连已就绪” | 只证明接入就绪，不是SSH成功；去登录才创建session/desktop |
| 实例变化/被撤销 | “本地配对已失效，请重新配对” | 保留配置/草稿，禁止旧资源操作 |
| 运行中断 | “本地连接通道已中断，SSH会话已结束”＋重新连接 | 窗口/内存草稿可读复制，保存与终端输入禁用 |

检测触发为用户选择本地/点击检测/去登录；只读info可重试，不在普通档案保存时依赖扩展。消息区域用aria-live polite，不抢焦点；可操作控件语义button/radio、键盘可达，错误不只靠颜色。沿原设计4/8/12/16间距与28/32/44控件标尺、六主题7:1文字对比度，不增加装饰动画/新全局顶栏。

### 3.3 安全说明随通道变化

- 服务器中转：保留现行说明，运营服务运行时可接触认证/终端/文件内容。
- 本机直连摘要：“SSH由本机程序连接，终端与文件数据不经本站中转。SSH密码不持久保存；云端连接配置仍按你的保存选择同步。”
- 详情明确网页/扩展/本地程序运行时可接触秘密；本地信任按配对浏览器保存；网站仍提供网页代码；本机网络可达范围不同于云服务器。不能写成浏览器原生TCP、零知识或云永远无法影响页面。
- 数据路径切换不删除现有信任；第一次本地登录可能重新核指纹，这是独立信任域，不是指纹异常。

## 4. 连接与身份的完整时序

### 4.1 本地去登录

点击已保存卡仅记录当前登录目标并转入原session登录页；在登录页提交连接参数与一次性密码后→捕获网站配置身份、当前目标参数（未改沿用profileId，已改按一次性目标处理）、rememberHostKey和transport→执行原连接字段校验→确认旧资源关闭守卫→扩展hello/版本/配对检查→session.open→createDesktop（同session幂等）→WS ticket/open/核心ready→读取本地host-trust/任务→剥云及本地profileId后创建attempt→若首次出现主机密钥则打开身份确认弹窗，用户信任后推进至awaiting-password并自动继续提交密码完成authenticate→核心connection.changed connected→清密码并展示原桌面。

每个await后核generation及取消标记；已取消而ready先到，按原流程关闭新connection；导航失败显式取消attempt，不能留后台SSH。密码不进入URL、Pinia持久化、扩展storage或日志；桥接request完成后清内存引用，不承诺JS物理擦除。

### 4.2 网站身份、配置与偏好

| 场景 | 本地模式行为 |
| --- | --- |
| 未登录网站 | 可本地保存/连接；不生成云Guest会话；本地主体为配对身份 |
| 登录网站 | 可云档案CRUD；本地runtime不拿网站Access/Refresh Token |
| 同一网站sid刷新 | 只更新云请求认证，不关闭本地SSH |
| guest→登录 / A→B / 退出 | 现页面旧本地sid关闭，配置分区/迟到请求隔离；持久pairing和主机信任不删除 |
| 网站请求503/离线 | 云档案显示不可达，浏览器本地档案与本地运行继续；不自行clearToken伪造退出 |
| 明确网站token撤销事件 | 清旧页面运行资源并要求重新连接；不声称网站服务器可直接强制撤销离线本地进程 |
| 切换浏览器配置文件 | 新插件存储/配对ID，信任独立；不会因同网站账号自动继承 |
| 网站短期不可达但APP未加载 | 已加载功能可继续；懒加载失败明确提示，不假装支持完整离线网页 |

主机信任scope按pairing；档案分区仍按现行网站userId/guest。窗口几何/界面偏好可以继续原网站身份规则，不能把ownerUserId变化后混写云用户偏好；若当前geometryKey用运行owner，local加transport前缀保持独立，其他主题继续站点owner。文件缓存至少以transport+ownerScope+desktopId+connectionId隔离，旧缓存不复用到另一服务端相同字符串ID。

## 5. 原功能逐项保持与验收追踪

下表不是“以后有时间再补”的清单，每一项本地通道均须保留。细节权威链接在首列，自动/实机用例见[05](05-verification.md)。已有功能本身缺陷如被发现，登记并按影响修正，不通过换传输隐藏错误。

| 功能与原规格 | 本地接入必须强调的细节 | 检查组 |
| --- | --- | --- |
| [档案](../../../desktop/connection-terminal.md#1-档案及连接表单m-02--r-conn) | 名称空回退；本地只查地址/用户名漏填；端口原样保存、连接时严格检查；云CRUD不携旧desktop头；另存不删原；迟到旧账号响应隔离 | V06/V11 |
| [指纹](../../../desktop/connection-terminal.md#2-指纹与连接状态机) | 首次接受才auth；changed阻断；remember=false仍核已有记录；成功后写local owner信任；重置影响同pair所有桌面并展示确认 | V03/V06 |
| [连接生命周期](../../../desktop/connection-terminal.md#3-已连接生命周期) | 单desktop单活跃、预认证取消、ready竞争、独立账号权限、SSH断开草稿留存、无自动密码重放 | V05/V06 |
| [终端](../../../desktop/connection-terminal.md#4-terminal-界面与交互m-04--r-term) | PTY创建就绪后输入；中文/TUI不损坏；inputSeq不乱；base64输出原字节；ACK在xterm回调；resize不发0；最小化仍消费；关闭单PTY不关其他 | V04/V07 |
| [终端操作](../../../desktop/DESIGN.md#终端) | 选区Ctrl+C复制/无选区中断，Ctrl+V多行确认、Ctrl+F搜索、清屏只本地、OSC不自动剪贴板；不因扩展权限扩大行为 | V07/V11 |
| [目录](../../../desktop/files-tasks.md#1-文件目录m-05--r-files) | 实际home/locale/XDG/七项快捷，未知与缺失区分；中文/POSIX路径；完整分页/EOF/分类统计；权限失败不装空目录 | V08 |
| [会话缓存](../../../desktop/files-tasks.md#会话目录缓存) | 同会话共享、无持久正文；排序/筛选/隐藏不重读；并发刷新代号；写后stat更新；切transport失效 | V08/V11 |
| [新建](../../../desktop/files-tasks.md#11-新建空文件与文件夹) | 排他创建、同名冲突不覆盖；成功读回；unknown不重发/不删除；幂等键穿透 | V08 |
| [删除与复制/移动](../../../desktop/files-tasks.md) | 原files/delete、files/transfer任务、剪贴板目标快照和确认保持；unknown不重发，成功后失效目录缓存 | V08 |
| [查看器](../../../desktop/files-tasks.md#2-查看器映射m-06--r-edit) | 无扩展名有界判定；HTML/SVG纯文本不执行；图片类型/像素/字节限制；不支持格式不自动打开/下载；属性独立窗口 | V04/V08/V11 |
| [编辑](../../../desktop/files-tasks.md#3-文本编辑与保存) | UTF-8/BOM/LF/CRLF/末尾换行；mixed需确认；baseVersion冲突；原子替换不退原地覆盖；保存中继续输入保持dirty；unknown草稿保留；本地导出不算远端保存 | V08 |
| [上传](../../../desktop/files-tasks.md#4-上传m-07--r-transfer) | 原目录入队、20MiB软提醒、显式开始、File仅内存；顺序块/hash/ACK/complete；重复块幂等；1GiB硬上限；committing不能取消；清理台账只本任务 | V04/V09 |
| [下载](../../../desktop/files-tasks.md#5-下载) | 短票据POST、流不Blob；stat版本/普通文件；取消句柄；源变化；sent-to-browser不等落盘。新增Chrome状态为旁注，不改核心operation状态枚举 | V02/V09 |
| [任务](../../../desktop/files-tasks.md#6-统一任务状态与反馈) | operation.seq去旧；事件缺号补快照；queued/committing/unknown区分；cancel能力来自核心；断网查询而非重发 | V05/V09/V10 |
| [远端系统](../../../desktop/system-helper.md) | helper通过远端exec、无helper仅降级系统能力；network checkpoint两阶段/期限/回滚；蓝牙挑战单次/配对读回；音频sink identity校验；缺硬件/权限不伪造 | V10 |
| [窗口/菜单](../../../desktop/shell-ui.md) | 原拖拽/最大化/最小化/任务栏/右键/磁贴及主题不重做；关闭统一guards；新通道状态不覆盖成空桌面 | V11 |

## 6. 断线、取消与浏览器重启

- 物理WS close触发现有`releaseControlResources`，原SSH/PTY/SFTP/helper已经关闭。即使desktop尚可重新绑定，也只能再次SSH登录；不要保留旧“connected=true”。
- 内部站内页签切换/最小化沿原KeepAlive，不等于网页document关闭；Port仍属于layout。真正关闭SSH页签才执行release；beforeunload只尽力通知，不等待其成功。
- 新WS ready后可补任务快照；终端输出缺失无法通过任务快照重建，不显示“恢复原会话”。输入序号按新terminal重置，旧未发送输入丢弃并提示，禁止补发。
- session续期失效/配对撤销属于运行身份变化；网站云档案仍可显示，不能清除新网站账号token。
- 下载结果旁注映射当前operation，旧context事件不得更改新任务；服务端与Chrome状态矛盾显示需核对。若Chromecomplete后核心状态仍无法确认，5秒内补查一次，仍未知则保留“浏览器已保存，服务端结果待核对”，不可无限轮询或标正常成功。
- 页面中未保存草稿、上传队列及未知系统任务依原关闭守卫提示；托盘强制退出/崩溃不能保证保存草稿，用户文件已提交不自动回滚。

## 7. 前端完成条件

API调用者不需要知道本地token/Chrome对象；Files/Terminal/Editor/System APP无第二套业务实现。切换后云档案仍走网站、本地业务全走loopback；开发工具网络日志不出现SSH正文发往云桌面接口。正常/失败/取消/退出/多标签/同sid轮换都被测试覆盖，六主题与键盘/真实下载另由人工记录。只有transport桩测试通过不算完成本页要求。
