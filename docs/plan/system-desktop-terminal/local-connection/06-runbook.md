# 06 后续 AI 分阶段开发操作手册

> 给接手执行者：先读[计划入口](README.md)与仓库AGENTS，再按下列阶段实施。当前授权及环境缺口以计划入口恢复检查点为准；本文命令/路径本身不构成提交、部署或真实目标操作授权。复用已确认决定，不再重复调查已证实的架构。

07随包网页已经最新要求取代，不再沿旧W1–W4开发。下列LC步骤只恢复未冲突的共享核心/扩展成果；网页专属源码待撤下而非继续补齐，不能删除共用APP/主题或用户数据。

**当前工作是[08网页SSH映射方案](08-direct-connection.md)的一致设计，尚未改产品代码。** 每映射密钥/去网页/后端优先已明确，整体细化仍待确认；LD00–LD05只见[08第12节](08-direct-connection.md#12-实施顺序与停止条件)，授权从入口恢复，不把旧LC或单项鉴权选择当作整体开工指令。

## 0. 每次接手的固定动作

1. 读`docs/plan/README.md`→`system-desktop-terminal/README.md`→本计划README当前检查点，确认自己负责LC编号与状态。阅读01–05相关章节，不能只看文件名就开工。
2. 分别查看根、frontend、backend、browser-extension、local-runtime的git status/HEAD/worktree；现有未提交文件视为用户工作，禁止reset/clean/批量覆盖。esp8266与本任务无关，不删除、不迁移、不改VS Code现有设置。
3. 核对授权：允许代码？依赖安装？Windows实验？服务启动？真实目标读写？提交/推送？缺哪个只阻塞该动作。正常项目测试按AGENTS允许入口，不能把“需要截图”当启动授权。
4. 先检查持久文档影响；本计划目标与现行云契约有差异时先同步正式文档的适用范围/实现状态，再改依赖它的代码。不要将待实现目标写成已可用。
5. 写本阶段短执行列表，定位具体符号及测试；普通命名/内部函数由执行者按现有风格处理，不能自行改变已确认用户行为。
6. 阶段结束更新唯一台账/恢复点、真实检查结果、剩余问题及工作区变化。只改自己负责的文件；不自动提交/发布。

## LC00 工作区、授权和基准

**读取：** 入口第1/5节、01第1节、04第1–2节、调研第2节；真实`package.json`、`.nvmrc`、根锁、setup、现有desktop源码和测试。

**动作：**

1. 记录各HEAD与dirty/untracked数量，核实新worktree仍对应同名分支；若未提交不要假称远程可拉取。
2. 以当前工作区而非HEAD核对`createDesktopApp`、`directIntrospect`、`releaseControlResources`、`desktopRequest`、`triggerBrowserDownload`，确认接口与文档仍匹配。源码已变则只更新受影响事实，不重写全部计划。
3. 确认Windows11 x64机器、Chrome≥148、Node22补丁基线、可执行构建工具；读取实际网站发布origin，开发origin另设。没有目标机可继续源码工作准备，但LC01实机保持阻塞。
4. 明确源码基准的收录方式：若获提交授权，在各对应分支仅收录经核对的任务文件；未获授权，只记录dirty验证快照并禁止正式发布。切勿用`git add -A`把其他用户全部工作带入。
5. 建立最终public配置所需字段清单，实值采证写入后续公开配置；未确定的origin/key不能用占位值发布。

**完成条件：** 授权/环境/源码缺口有明确记录，实施对象可追踪；开发者能解释共享核心与宿主边界。**停止条件：** 用户范围变更、源码不完整、工作区状态与计划冲突且无法安全判定。

## LC01 决定性最小实验与参数冻结

**读取：** 02第2/5/6/7节、04第4/5节、05实验卡。

**动作：**

1. 获具体实验/服务启动授权后，在任务验证目录建立最小MV3包与受控本地测试服务，不接生产云服务或真实SSH。
2. 按E-HTTP/E-WS记录浏览器来源/权限实值；按E-BINARY验证ArrayBuffer，不增加Base64兼容分支。
3. 按E-DOWNLOAD核对POST内容类型、client头、票据重放、Chrome错误下载与事件竞态；大流文件创建/磁盘资源需在授权范围。
4. 用候选systray+隐藏Node启动器完成E-TRAY/E-ABI。固定验证成功的Go依赖tag/commit、Node补丁、SQLite绑定；不能只记“最新版”。
5. 生成固定manifest公钥并核对两目录ID相同，确定根public配置实值。公钥可入库，私钥不入库/发布包。
6. 将结果写本计划待处理事项和验证记录；成功后补齐正式设计中的已验证条件，失败则说明受影响协议/打包，向用户提出有证据的修订，不擅自扩容/换产品形态。
7. 清理实验服务/大文件/无用原型；有复用价值的测试先整理成正式fixture，不能把临时目录硬编码进源码。

**完成条件：** E六项有结果与实际版本；O-02/O-04/O-05决定性缺口已关闭或明确阻塞。功能原型不算正式产品交付。**停止条件：** 下载POST/来源或Windows原生能力不成立，不能带着假设直接继续全套开发。

## LC02 backend最小切口与核心导出

**编辑范围：** backend `desktop/app.js`、`config.js`、`auth/introspectClient.js`（必要时）、`ssh/targetPolicy.js`、`ssh/connectionManager.js`、`ws/wsServer.js`、导出脚本/manifest及对应tests；根许可工具/构建入口按实际依赖。

**步骤：**

1. 先写host policy正常/拒绝/云默认fixture；明确回调如何传入，调用方为云默认/本地显式，避免两个各自实现来源逻辑。
2. 从config抽纯共享默认值与验证，原`loadDesktopConfig/assertProductionReadyConfig`导出不破坏；本地配置不需要假auth URL。
3. 增来源/route gate、targetPolicy、idempotencySecret及maxDesktopsPerSession注入；按01第1.1节在核心createDesktop同步检查并创建，不能用插件计数代替。同键回放/不同键并发/回执丢失直接从HTTP验证；每一新增选项缺省时仍走原云代码。业务路由不重写，不把认证后移到副作用后。
4. WS升级使用同一host来源策略，票据/周期introspect/terminal ACK不变；测试二次socket替换竞态与旧socket关闭不会误关新资源。
5. 若shutdown存在未等待的文件/任务清理，补可等待幂等清理切口，云入口兼容更新；DB/HTTP/进程exit仍由宿主控制。
6. 实现核心导出白名单、固定锁和manifest，测试相对require闭包/无秘密/dirty标记；不直接运行云build/deploy替代本地装配。
7. 定向测试通过后记录差异；核心触及云默认，阶段末至少相关backend回归必须通过，不能等到全部插件写完才发现云坏了。

**完成条件：** 同一核心能被替身本地policy装配；云原测试通过；导出可加载但不监听；无第二套SSH/file代码。**停点：** 想新增业务协议或改变文件事务时返回01/原规格，而非随宿主重构偷偷改变。

## LC03 本地宿主、身份和生命周期

**编辑范围：** local-runtime的01第2节目录、tests；backend仅在LC02切口确实缺失时最小补充并回归。

**步骤：**

1. 建立package和测试发现入口（获依赖安装授权后装），Node CommonJS沿既有核心模式。入口require无副作用，createLocalRuntime可注入时钟/随机源/核心/数据库替身。
2. 实现本地config、目录/实例秘密原子初始化、身份库事务迁移；禁止读云.env。损坏/权限失败明确阻断。
3. 实现配对码→长期摘要凭据→页面session→directIntrospect完整路径，覆盖响应丢失幂等、expiry/revoke；不是只返回硬编码`userId:'local'`。
4. 挂`/api/local/v1`在核心API旁，info不能泄露数据；来源/Host/client/令牌用途分别核验；本地禁guest/profiles。
5. 使用LC02的核心会话桌面限额，实现session与desktop绑定和幂等回放，HTTP/WS/download共用resolver；续期更新核心expiry；配对撤销清理所有关联会话和host trust。
6. 实现Node状态机、stdio白名单和有界退出；启动部分失败逆序释放；业务核心shutdown、HTTP/WS、DB都被覆盖。
7. 以真实核心+隔离身份/SSH替身做集成，验证不能跨sid/配对借用桌面/任务；运行V01/V03/V05相关断言。

**完成条件：** 无网站认证服务也可用本地配对会话驱动核心；持久信任归local owner；撤销/过期/退出可观察且资源有界。**不得省略：** local authMode、幂等secret、download introspect及控制面保护。

## LC04 browser-extension实现

**编辑范围：** 02扩展文件、options页面、manifest构建、tests；根public配置按04登记。

**步骤：**

1. 最小MV3/TS构建与固定key，权限严格02；安装/配置页面使用原生可访问控件，避免引入整套UI库。
2. 实现external Port sender验证/context代号、hello/能力、同document替换；内部设置消息与外部协议分开。
3. localClient固定URL、注入本地token、route矩阵、响应headers/真实status、redirect拒绝、AbortController；不可接受网页自报Authorization。
4. session协调器按01创建/续期/关闭，storage.local只存长期pairToken，storage.session只存非秘密下载映射；重载不恢复旧session。
5. WS包装、业务ready、bridgeSeq/credit、原terminal ACK、输入拒绝/resize合并；租约及ping按02，内存/队列都有限额。
6. 上传FormData重建、预览/JSON响应边读上限、请求与响应全局字节预算、http.response.ack归还额度；取消map超时清理；写动作同幂等键透传，不自行重试。
7. downloads模块固定URL/POST/票据、事件竞态、映射归属、cancel联动及两侧完成状态；不做全文件fetch Blob。
8. 设置页端口验证、配对输入清空、实例变化/撤销反馈、解除配对失败语义；不向网站暴露秘密。
9. 用共享fixtures和fake Chrome覆盖V02/V03/V04/V05；错误输入与跨Port请求必须验证实际没有fetch/WS/下载副作用。

**完成条件：** 薄插件完成全部允许路由/体类型和生命周期，不只有ping/终端demo。**停点：** 需要新增高权限/离屏页面/原生host，先说明证据和成本再更新设计。

## LC05 frontend接入及全功能保持

**编辑范围：** 03文件表；普通APP若不需改不重写，但逐项验证原调用经新transport正确工作。

**步骤：**

1. 定义窄transport接口，先包装现cloud路径验证行为不变，再实现extension路径；别用全局替换fetch/WebSocket。
2. desktopRequest按accountRequest优先分派，保留headers/status/blob/error/AbortSignal/幂等；扩展错误不触发网站refresh。
3. Runtime WS成员改接口，保留inputSeq/output ACK/event seq与generation；local ping/续期交扩展；替换下载发起器而非FilesApp逐处另实现。
4. Store支持local身份，prepare→session→desktop→WS→attempt顺序；云profileId剥离、remember快照、信任域和网站身份变化按03处理。
5. 配置页连接方式/接入状态/安全说明，默认云、显式本地，保持档案保存独立；有资源切换先guards，失败不改选择。
6. 更新文件缓存/偏好key必要scope，旧transport回执清理；草稿/上传队列/任务/下载旁注仅属于原context。
7. 完成03第5节逐行核对表，覆盖原文件、终端、系统和窗口行为；每个未通过项登记，不以“沿用就不用测”收口。
8. 运行定向组件/API/runtime测试、类型检查；后续集中回归见LC07。

**完成条件：** 业务APP只消费原DTO/runtime；云CRUD与本地运行分离；切换/退出/重载不泄漏或误发送。**停点：** 网站账号隔离/本地共享信任与现有文案冲突时先改适用范围，不以代码当前行为否定用户选择。

## LC06 Windows托盘与发布工程

**编辑范围：** local-runtime launcher/scripts/release，browser-extension构建，backend核心导出按需、根workspace/setup/package/public配置/许可及README。

**步骤：**

1. 按LC01验证版本锁launcher库，Go原生菜单/GUI subsystem/隐藏子Node/Job/mutex/stdio。菜单每项有真实动作，不能只放不可用占位。
2. 从固定backendRevision导出核心，准备Windows生产依赖、固定Node及Go补丁版本；核对封闭清单与已安装锁闭包，生成04产物布局/build-info/hash/许可，正式包拒绝任何源码owner为dirty。
3. staging解析路径全部限制在包内；不打包.env/数据/云管理脚本，检查可执行路径含中文/空格。
4. 新项目加入pnpm workspace与根命令；setup登记前确认分支已可取得，否则清楚报未发布分支，不复制当前目录作为隐藏替代。
5. public配置单owner与生成来源先登记AGENTS；生成manifest/前端注入/本地defaults，三方ID/origin/version一致性测试。
6. 真正无系统Node目标机按V12验证；无法取得机器就报告Windows验证阻塞，不写“已可用”。
7. 依据实际产物完成04第7节操作说明，将版本/ID/路径/失败表现填实，不能发给用户带占位符的安装手册。

**完成条件：** 自包含两包、可追溯核心、用户无依赖安装步骤、正常/失败/键鼠退出均验证。**禁止：** 自动开机服务、未批准自动更新器、在用户机首次启动下载运行时、在生产主机运行deploy。

## 旧 Desktop 网页退出与映射实施路由

旧07只供依赖撤下核对，不能再创建静态首页/本地账号入口、装配web/combined或沿V13追求交付。当前设计/执行顺序以08为唯一来源：整体确认→正式契约→LD02映射/密钥/固定目标/逐条资源→LD05原生管理及去网页→网站LD03/04→获授权后LC07/08。每步保留原功能/共享修正，网页源码实际移除时同步根命令、AGENTS及发布说明，不能只隐藏菜单。

**停止条件：** 放宽任意Host/Origin、无鉴权LAN、跨映射凭据/目标、复制核心/APP、读网站JWT秘密、为一条失败杀共享核心、清空旧数据或删除无关能力时返回08/用户。当前不启动、部署或最终综合测试，不以路线图当实验授权。

## LC07 集中回归与AI交接

1. 先核对当前01–04适用的云/扩展/核心边界及08整体确认后的LD交付/V14；07网页/V13已退出。源码/文档/测试入口同步，且用户解除不最终综合测试限制后再集中验证。
2. 运行现有前/后端测试、前端类型/两端构建、新插件类型/测试/构建、本地测试/构建、核心导出/Windows装配检查及plan lint。首次新测试入口从根与子包分别运行，确认模块解析一致；不得裸node --test。
3. 比较云功能回归、本地功能用例、协议fixture、产物manifest与真实代码；仅静态字符串断言不足以证明路由/队列生效。
4. 失败记录实际错误与对象，修复后按影响重验；无变化不要重复跑全部耗时测试。
5. 更新长期模块文档：云/本地适用范围、源码owner与稳定入口、认证/WS/下载差异、运行与验证入口。计划仅保留剩余任务与证据，不继续把已落地契约维护成第二份。
6. 做文档理解自查：能否只凭交付说明独立解释身份、配对、云profileId、ACK、下载完成、Windows依赖、异常恢复及停止条件？不能就补具体说明。自查不是另一个AI独立评审。
7. 输出待人工卡、已通过/阻塞项和产物hash，申请进入LC08，不自行认定用户已验收。

## LC08 真实环境与用户验收

先由wan提供目标/账号、可丢弃目录/大小资源、允许读写/系统操作及独立救援条件；执行者确认产品/产物版本后按05逐组验证。网络动作可能断开当前SSH，必须按checkpoint与救援要求执行，不能只凭“测试”授权任意改网络。

顺序：Windows管理/映射密钥准入（含扩展对象再单验插件配对）→真实SSH指纹/PTY→文件读取→可丢弃文件新建/编辑/上传下载→失败/取消/多映射/逐条启停与修改→helper只读→经单独授权的系统动作→六主题/原生键鼠/更新退出→路径与性能采证。失败按实际对象登记，不能用旧同源网页证据代替跨站接口。

全部目标达成后交wan最终审批；缺失项只能经用户明确缩范围或转交后收口，不能因“后续便宜AI来做”标完成。总桌面D09其他历史验收事项继续独立，不借P-15完成自动关闭它们。

## 7. 可直接交给下一位 AI 的任务模板

```text
你负责 P-15 的 LCxx，仅执行此阶段。
先读 AGENTS.md、docs/plan/README.md、system-desktop-terminal/README.md，
再读 local-connection/README.md 的当前检查点及 06-runbook.md 对应章节。
逐个读取该阶段引用的01–05专题和真实源码；已有业务功能必须按03保持清单核对。
backend 是唯一 SSH/SFTP/文件/任务核心 owner，local-runtime 只做宿主与打包。
不得复制第二份业务实现；不得猜测未提供的origin/key/Windows验证结果。
本次允许动作：[由用户填写代码/安装/实验/服务/目标访问范围]。
本次不包含的外部动作不从旧部署授权推定。
执行后报告：改动文件、复用与新增切口、实际命令/断言结果、未验证项、
更新后的计划检查点、下一阶段前置条件。不自动提交/推送/部署。
```

此模板不替代详细契约。边界清晰的接入/打包任务可交经济模型逐阶段执行；LC01/身份隔离/流控竞态若执行者无法解释证据，应返回当前设计者核对，不用重复生成整套代码“碰碰运气”。
