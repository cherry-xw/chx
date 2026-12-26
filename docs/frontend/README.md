# 页面布局

设备控制：1×1 左上状态、右上电源，下方整行名称。长名称溢出时往返滚动，暂停动效时可手动滚动。尺寸菜单使用 Element Plus；详情窗口分组展示设备信息，记录区独立滚动。2×2 与各档详情共享[在线指示灯](../iot/README.md#接口与状态)设置，仅支持该能力的设备展示。

本领域维护首页、个人服务、站内 Chat 与 MQTT 工作台的布局和响应式行为，以及应用页签边界、主题外观设置与首屏依赖加载，不定义 MQTT 协议或设备接口。

MQTT 工作台的设备控制、设备管理及平台反馈见[继电器控制](../iot/README.md)；原连接、订阅及监控面板位于 MQTT 调试视图。

## 任务定位

| 修改意图 | 代码入口与关键符号 | 验证入口 |
| --- | --- | --- |
| 优化首屏或增加 UI 依赖 | [应用入口](../../workspace/frontend/src/main.ts)；[应用配置](../../workspace/frontend/src/App.vue)：`ElConfigProvider`；[导航图标](../../workspace/frontend/src/components/layer/nav-icons.ts)：`navIcons`；[构建配置](../../workspace/frontend/vite.config.ts)：`resolve.alias` | `npm run build:frontend -- --manifest`；按 manifest 的静态依赖递归统计首页、Header 与入口的 JS/CSS，人工检查中文、深浅主题与页签拖拽 |
| 扩充专题、站点和区块 | [目录数据](../../workspace/frontend/src/data/directory.ts)：`directoryTopics`、`DirectoryCategory.topic`、`directory`；[首页](../../workspace/frontend/src/pages/main/entrance/index.vue)：`visibleCategories`；[弹窗检索](../../workspace/frontend/src/utils/site-search.ts)：`buildSiteSearchItems`、`rankSiteSearchItems`；[检索弹窗](../../workspace/frontend/src/pages/main/entrance/SiteSearchDialog.vue) | `npm run test:frontend`；专题覆盖、URL 唯一性与弹窗检索人工检查 |
| 调整区块排序与本机恢复 | [布局状态](../../workspace/frontend/src/stores/directory-layout.ts)：`useDirectoryLayoutStore`；[排序工具](../../workspace/frontend/src/utils/directory-order.ts)：`mergeVisibleOrder`；[场景预设工具](../../workspace/frontend/src/utils/directory-presets.ts)：`layoutPresets`、`presetOrder` | `npm run test:frontend`；拖拽、键盘移动、刷新恢复和新增区块人工检查 |
| 调整首页空间利用率、分类密度 | [首页](../../workspace/frontend/src/pages/main/entrance/index.vue)：`.entrance-overview`、`.category-grid`、`.site-grid` | `npm run build:frontend`；宽屏与侧栏切换人工检查 |
| 调整「常用入口」与弹窗检索的本地热度排序 | [首页](../../workspace/frontend/src/pages/main/entrance/index.vue)：`computeFeaturedSites`、`recordVisit`、`rankedSearchResults`；[个人服务页](../../workspace/frontend/src/pages/main/services/index.vue)：`recordServiceVisit`；[弹窗检索](../../workspace/frontend/src/utils/site-search.ts)：`rankSiteSearchItems`；[热度工具](../../workspace/frontend/src/utils/usage-heat.ts)：`SITE_HEAT_KEY`、`readHeat`、`recordHeat` | `npm run test:frontend`；使用一段时间后刷新、切回页签或打开搜索弹窗人工检查排序 |
| 调整外部站点与搜索打开方式 | [打开方式状态](../../workspace/frontend/src/stores/link-opening.ts)：`useLinkOpeningStore`；[首页](../../workspace/frontend/src/pages/main/entrance/index.vue)：`.opening-mode`；[站点条目](../../workspace/frontend/src/pages/main/entrance/SiteCard.vue)；[顶部搜索](../../workspace/frontend/src/pages/main/entrance/search.vue)：`search` | `npm run test:frontend`；两种打开方式、刷新恢复、跨标签同步与键盘操作人工检查 |
| 调整工作台分栏、报文详情位置 | [工作台样式](../../workspace/frontend/src/pages/main/mqtt/workspace.css)：`.workspace-grid`、`.data-column`、`.monitor-panel.has-selection`；[消息视图](../../workspace/frontend/src/pages/main/mqtt/MessageMonitor.vue) | `npm run build:frontend`；连接区、主题列表、消息详情人工检查 |
| 调整应用可用内容区 | [应用容器](../../workspace/frontend/src/components/layer/container.vue)：`.main-column`；[标签容器](../../workspace/frontend/src/components/layer/TabManage.vue)：`.fill-content` | 展开/收起侧栏，检查横向溢出与键盘顺序 |
| 调整站内 Chat 正文、分支与输入区 | `chat` 命名路由；[站内 Chat 工作区](../../workspace/frontend/src/features/chat/ChatWorkspace.vue)：`ChatWorkspace`；[对话展示模型](../../workspace/frontend/src/features/chat/conversation.ts)：`getConversationPath`。Markdown 禁用原始 HTML 和远程媒体，仅启用无凭据 HTTP(S) 链接。 | [Chat 定向回归](../../workspace/frontend/tests/chat-conversation.test.mjs)、`npm run test:frontend`；[实机核对](chat-history.md#代码与验证) |
| 调整站内 Chat 准入、历史或删除 | [站内 Chat 历史](chat-history.md) | `npm run test:backend` |
| 同账号文本同步与图片文件直传 | [设备互传](device-transfer.md) | `npm run test:frontend`、`npm run test:backend` |
| 维护首页备案号与版本号 | [首页](../../workspace/frontend/src/pages/main/entrance/index.vue)：`.entrance-footer`；[构建配置](../../workspace/frontend/vite.config.ts) | `npm run test:frontend`、`npm run build:frontend`；检查备案号、版本号与页脚提示同行及键盘访问 |
| 调整首页面板与分类聚焦定位 | [首页](../../workspace/frontend/src/pages/main/entrance/index.vue)：`showCategoryDetails`；[条目](../../workspace/frontend/src/pages/main/entrance/SiteCard.vue)：`.site-copy` | `npm run test:frontend`；区块详情打开、关闭与焦点恢复人工检查 |
| 调整固定首页页签 | [标签容器](../../workspace/frontend/src/components/layer/TabManage.vue)：`sortableTabs` | `npm run build:frontend`；直接进入其他页面、拖动与关闭页签人工检查 |
| 调整两套主题的层次、文字对比度与交互动效 | [主题令牌](../../workspace/frontend/src/assets/base.css)：`--color-panel-header`、`--color-item-surface`、`--color-state-danger-fg/bg`、`--ease-out`；[面板动效](../../workspace/frontend/src/composables/usePanelMotion.ts)：`usePanelMotion`；[条目](../../workspace/frontend/src/pages/main/entrance/SiteCard.vue)；[个人服务页](../../workspace/frontend/src/pages/main/services/index.vue) | `npm run test:frontend`；深浅主题、键盘与减少动态效果人工检查。选中态按钮（如 `.layout-toggle.selected`、`.setting-control button.is-selected`）hover 必须保持选中背景与文字色，不得只覆盖背景导致文字不可见 |
| 调整终端面板、像素颗粒与 CRT 视觉 | [终端遮罩](../../workspace/frontend/src/components/motion/CrtOverlay.vue)：`CrtOverlay`、`crt-tear-filter`；[页签容器](../../workspace/frontend/src/components/layer/TabManage.vue)：`crtPage`；[个人服务页](../../workspace/frontend/src/pages/main/services/index.vue)：`.service-group`、`.group-heading` | `npm run test:frontend`；首页与个人服务页、动效开关、减少动态效果、随机撕裂和深浅主题人工检查 |
| 扩展配色、外观偏好与本机恢复 | [外观状态](../../workspace/frontend/src/stores/counter.ts)：`colorPalettes`、`useModeStore`、`setPalette`；[顶部外观弹层](../../workspace/frontend/src/components/layer/Header.vue)：`appearance-panel`；[首屏恢复](../../workspace/frontend/index.html)；[主题令牌](../../workspace/frontend/src/assets/base.css)：`data-palette` | `npm run test:frontend`；刷新、跨标签同步、六组合与窄屏选择人工检查 |
| 调整服务检索与业务分类筛选 | [个人服务页](../../workspace/frontend/src/pages/main/services/index.vue)：`filteredServices`、`groupedServices`、`categoryFilter`、`masonryColumns`、`serviceIcons` | `npm run build:frontend`；关键词与业务分类组合、空结果、服务图标和原始地址人工检查 |
| noVNC 启动页入口 | [服务数据](../../workspace/frontend/src/data/personal-services.ts)：`personalServices`、`serviceLinks`；[服务入口测试](../../workspace/frontend/tests/entrance.test.mjs) | `npm run test:frontend`；人工核对 LAN、EasyTier、FRP 均进入 `/steam/`，控制器部署后的启动/就绪/认证流程另行验收 |
| 调整个人服务公开/私有分层、登录校验与内网入口边界 | [用户状态](../../workspace/frontend/src/stores/counter.ts)：`isLoggedIn`；[导航状态](../../workspace/frontend/src/stores/nav.ts)：`nav`；[服务数据](../../workspace/frontend/src/data/personal-services.ts)：`visiblePersonalServices`、`serviceLinks`；[个人服务页](../../workspace/frontend/src/pages/main/services/index.vue)：`visibleServices`、`goLogin`；[认证准入说明](../auth/README.md#前端会话与个人服务准入) | `npm run test:frontend`、`npm run build:frontend`；人工核对未登录公开服务/外网链接、登录解锁私有服务与内网链接、登出留在公开视图 |
| 调整“SSH 桌面”站内页签、独立工作区及访客/账号边界 | [导航状态](../../workspace/frontend/src/stores/nav.ts)：`navOrigin`；[框架](../../workspace/frontend/src/components/layer/container.vue)、[页签](../../workspace/frontend/src/components/layer/TabManage.vue)、[页签生命周期](../../workspace/frontend/src/components/layer/tabLifecycle.ts)：`registerTabLifecycle`；[桌面开发映射](../desktop/development.md)及[身份契约](../auth/desktop-sessions.md) | `npm run test:frontend`；站内页签/返回/关闭、公开路由、模式固定与显式保存人工检查 |
| 撤下随包Desktop网页、接入公网网页SSH映射 | [桌面开发映射](../desktop/development.md)、[架构边界](../desktop/architecture.md#1-部署与模块边界)及[P-15当前计划](../plan/system-desktop-terminal/local-connection/README.md)；旧`src/desktop-local/`/独立Vite构建退出交付、源码尚在，新映射transport后做 | P-15 V14待执行；旧local-web/独立构建结果不是direct证据，不为此启动服务 |
| 调整重点编排、流光与文字反馈 | [重点编排](../../workspace/frontend/src/composables/useAmbientFocus.ts)：`useAmbientFocus`；[边框光效](../../workspace/frontend/src/components/motion/MotionGlow.vue)；[文字反馈](../../workspace/frontend/src/components/motion/MotionText.vue)；[分类图形](../../workspace/frontend/src/components/motion/TopicPulse.vue) | `npm run test:frontend`；静置主次、快速悬浮、长名称与深浅主题人工检查 |
| 调整动效启停与不可见暂停 | [可见性门控](../../workspace/frontend/src/composables/useMotionPresence.ts)：`useMotionPresence`；[动效状态](../../workspace/frontend/src/stores/activity-motion.ts)：`useActivityMotionStore`；[公共页头](../../workspace/frontend/src/components/layer/Header.vue) | `npm run test:frontend`；统一开关、减少动态效果、滚动与页签切换人工检查 |

## 布局边界

[站点框架](../../workspace/frontend/src/components/layer/container.vue)在视口不超过 1024px 或主指针为粗指针且不支持悬停时采用顶部两行，业务页面保持挂载。首行显示当前页名与站内页签下拉按钮、站外搜索和账户等工具；次行从可见导航提取首页、服务、聊天，其余可见应用在更多中。隐藏侧栏、横向页签行，不设底栏。独立 SSH 会话隐藏站点框架控件。首页保留独立站内检索。触控尺寸使用[公共样式](../../workspace/frontend/src/assets/base.css)的 `--touch-target`，内容区按自身宽度重排，移动端正文及输入以 16px 为基准，辅助说明至少 14px。

窄屏页签数量与列表只取自 [TabManage](../../workspace/frontend/src/components/layer/TabManage.vue) 的站内页面集合。首页固定，编辑模式可移动其余页签；选择、关闭、确认、缓存释放与宽屏共用逻辑。浏览器标签页及外链不参与计数或管理。

各页填满应用内容区，只保留有上限的页边距。响应式依据页面内容宽度进行容器查询，不能只依据屏幕宽度推断页面可用空间。

站内页签切换时，`TabManage` 按页签保存共享内容区的纵向滚动位置，切回后恢复；关闭页签即丢弃该位置，不跨刷新持久化。页面内部独立滚动区由各页面维护。

首页窄容器将布局预设按钮组替换为原生选择器，复用同一布局状态和排序动作；常用入口采用图标网格，专题横向滚动，区块与站点编辑保留前后移按钮。站内搜索打开期间按可视视口约束结果区，清空和关闭是独立操作。个人服务窄容器使用单列卡片、横向分类栏和可换行网络入口，主地址完整换行；可见性仍按[登录边界](#个人服务登录边界)计算。

布局顺序为：应用侧栏确定剩余空间 → 页面建立 inline-size 查询容器 → 首页分类网格与个人服务分类瀑布自动分列、工作台按宽度重排 → 单个卡片约束长文本并允许换行。

首页采用“专题 → 区块 → 站点”三级结构：顶部专题页签组织开发、设计、文档、工具、博客、媒体、ACG 与游戏；每个专题保留多个细分区块；媒体专题包含视频、直播、音乐与新闻阅读，默认将直播紧接视频。全部与专题视图每区块默认最多显示 6 条站点，完整列表由区块“更多”打开详情查看（搜索结果不足 6 条时按实际数量显示）。全部视图采用透明分类外框与有底色站点卡片的紧凑网格；专题视图采用纵向排列的横向分区，标题与贯穿剩余宽度的分割线构成区块边界，区块内站点按从左到右、从上到下自适应多列平铺，并展示完整说明及域名；窄屏降为单列，少量站点保留正常列宽。专题按钮在顶部横向排列，不占用第二条侧栏。个人服务按业务分类分区，分类区块以带外框、内边距与标题栏底色的透明终端容器组成，容器本身不铺底色，服务卡片保留表面底色与边框，按瀑布流多列排布（按 285px 最小列宽与分类数量计算，最多 5 列），每区以分类名称、说明与数量开头，区内采用紧凑面板网格；每个面板集中展示名称、端口、用途与全部访问入口，网络入口仅作为卡片内的访问链接，不再单独组织或筛选。两页使用细边框、低圆角、紧凑行距与有限强调色，以内容密度和清晰分区为首要约束，不使用宣传式大标题、装饰口号或大面积空白。首页与个人服务页的内容视口额外覆盖低透明度像素颗粒、静态扫描线与偶发、随机间隔的水平撕裂带；撕裂带通过 SVG 位移滤镜实际扭曲带内文字和卡片，位置、高度与强度随机，仅在动效开启时短暂出现；关闭动效或减少动态效果时只保留静态纹理。网络入口表示已配置对应地址，不代表服务在线或当前网络可达。

AI 专题追加在开发专题之后，包含 AI 服务、AI 测评、AI 对比与 AI 工具四个区块，复用目录的搜索、详情与本机排序能力。服务优先收录国内对话助手及官方模型/API 平台，工具涵盖国内编程代理、工作智能体以及国内外生成式与发现类工具，国内产品优先排列，同时保留常用海外和开源入口；测评收录基准测试与能力榜单，对比收录竞技场及性能、价格对比入口。

新增面板或断点时在各页现有查询容器内扩展，不重新引入页面级固定最大宽度。`min-width: 0` 和网格最小宽度负责防止长主题、地址或报文撑破布局。

专题分区的分割线在鼠标悬停时以 200ms transform/opacity 过渡展开强调色，移出时收回，复用 `--ease-out`；键盘焦点进入区块时即时显示强调线，减少动态效果时仅显示静态强调线。

动效按信息层次分工，而非为每个面板复制同一装饰：常用入口是主要焦点；分类区块使用播放光环、音乐波形、节点、扫描、光标等与内容对应的图形；个人服务使用边框光效与图标反馈。静置时由轻量定时器编排同一页面最多一个可见目标的底光、文字高光和分类图形，不使用常驻 GSAP 时间线；首页以两次常用入口、一次分类区块的节奏轮换，不改变站点热度、排序或服务状态。鼠标进入内容区块或键盘聚焦时停止自动轮换，让主动交互优先。边框流光仅在悬浮当前数据条目时播放，限定到该条目直接拥有的光效层，父区块不联动、不扩散到其他条目；移开即隐藏并暂停，自动轮换不播放边框流光。悬浮文字逐字轻抬、字重叠层及高光只播放一次；静置文字高光仅作用于目标自身的标题或名称。逐字动效在首次拆字时以同一分段布局预留宽高，避免字距与连字差异裁掉末尾字符，不靠字号、布局位移或移除内容突出重点；用途与域名保持静止，正文始终可读。

页头“动效”按钮统一开关本次应用会话的重点编排、持续装饰和文字反馈，不改变原有筛选、主题等交互动效，也不保存到本地。浏览器页面隐藏、应用页签停用或元素离开视口时暂停；首页调整布局、搜索及详情聚焦期间停止自动轮换。系统启用减少动态效果或缺少 IntersectionObserver 时使用静态反馈。所有光效均为装饰，不表示 CPU/内存实测值或服务在线状态。键盘始终保留即时、稳定的焦点轮廓与文字强调，不播放逐字弹跳。

全部站点保留 20px 文字标识及名称、用途同行的紧凑布局，常用入口保留 24px 标识；仅专题与详情条目使用 36px 方形文字标识，配合右侧上下排列的名称与用途，形成两行高度的视觉锚点。专题与详情中的域名占受限列宽，避免挤压标题。标识优先采用可识别的字母或完整常用缩写，三至四字符使用较小字号。鼠标悬停时底色淡入、标识以 160ms transform 过渡放大至 1.06 倍、名称使用强调色；按下时标识复位，移出时平滑恢复。键盘焦点即时显示底色和强调文字，减少动态效果时关闭缩放并保留颜色反馈。

顶部站外搜索使用 Ctrl/⌘ K 聚焦并选中关键词，Enter 提交；首次加载时，桌面端页头搜索自动聚焦关键词输入，触屏设备不主动弹出软键盘。首页站点与个人服务检索使用 Ctrl/⌘ Shift K 或点击“查找站点、拼音或服务…”触发按钮打开模态搜索弹窗（`SiteSearchDialog`），仅在首页激活且未拖拽时生效；搜索弹窗与首页目录、个人服务页共用本地使用热度键 `SITE_HEAT_KEY`（`chery-usage-sites`）记录访问习惯。未输入关键词时，弹窗优先将有使用热度记录的入口按热度降序置顶，其余入口保持原分类与目录顺序；输入关键词后通过 `rankSiteSearchItems` 对全部目录站点及当前登录态可见的个人服务执行多信号加权检索与使用习惯融合排序（支持名称、缩写标识 `mark`、主域名/URL、全拼与拼音首字母及子序列匹配，如 `bb` 同时匹配 `bilibili` 与 `BBC`，`bl` 匹配 `bilibili`，并结合该站点或服务全部关联入口的最大本地热度显著提升常用项排位，使同一模糊或缩写匹配下用户高频使用的入口优先排在首位），结果在弹窗下拉区以 `icon + name` 的桌面图标网格呈现，支持方向键移动、Enter 按当前打开方式访问并更新热度；弹窗内首次按 Esc 清空当前搜索词，搜索词为空时按 Esc 关闭弹窗，详情弹窗中的 Esc 使用原生关闭行为。对应控件直接显示按键提示并声明 `aria-keyshortcuts`，搜索聚焦提示持续可见。快捷键忽略输入法组合输入及其他弹层已处理的事件，原生模态弹窗打开时不把焦点移出弹窗。

“站点导航”顶部的打开方式提供“替换本页 / 新页打开”，默认新页打开。常用入口、全部站点、专题、详情与顶部站外搜索共用 `useLinkOpeningStore`，分别采用 `_self` / `_blank`；搜索替换本页使用当前浏览器标签页导航。选项通过 action 保存到本地键 `chery-link-opening`，同源标签页同步；未知值、清除存储时回退新页打开，存储不可用时本次页面仍可切换。入口、搜索辅助文本与页脚提示同步当前方式。原生链接保留 Ctrl/⌘ 点击、中键及右键菜单的浏览器行为。

## 个人服务登录边界

个人服务页作为一级公开路由对所有访问者开放，侧栏与首页快捷入口常驻显示并按需预取该路由分块；具体服务与网络入口按[认证领域的登录状态](../auth/README.md#前端会话与个人服务准入)分为公开与私有两级：
- **未登录（公开视图）**：仅展示[服务目录](../../workspace/frontend/src/data/personal-services.ts)中标记为公开（`publicAccess: true`）的服务，且每个公开服务卡片仅保留公网入口（外网直达 `domainUrl` 与 FRP 专用 `frpUrl`），隐藏局域网（`lan`）与隧道（`vpn`）内网 IP 链接；页面顶栏展示已隐藏的私有服务数量与“登录解锁完整服务”入口。
- **已登录（完整视图）**：展示全部公开与私有个人服务，同时恢复所有服务的局域网与隧道内网打开链接。
- **退出或认证失效**：保留个人服务页签与当前所在页面，不强制跳转登录页，界面响应式回退为公开视图并收起私有服务与内网链接。路由核验与错误行为由认证领域唯一维护。

“SSH 桌面”为一级公开入口，不归个人服务，不受其登录守卫限制；首页与侧栏先在原框架内打开可关闭的连接管理页签，明确选择连接并完成核验后才切换为独立桌面模式，返回配置恢复原框架/页签，完整契约由[桌面规格](../desktop/shell-ui.md#1-路由与页面结构m-03--r-shell)维护。应用页签的`tabName`元信息同时作为同域路由的页签与缓存身份；`desktopMode`仅控制框架呈现，不卸载导航/页签状态。具有异步关闭需求的页面通过`registerTabLifecycle`登记准备与释放动作，页签容器在准备及导航成功前不得删除该页签或缓存；现有普通页签沿用原关闭确认。访客/账号模式及到期/退出行为由[桌面身份契约](../auth/desktop-sessions.md)维护。

noVNC 的个人服务入口目标是统一打开小主机控制页，而非直接打开 8083；局域网、EasyTier 与 FRP（经 38081 转发至小主机 HTTPS 443）的链接都指向 `/steam/`。FRP 的旧 38083→8083 直达不再作为 noVNC 卡片入口。**前端入口、小主机控制器及 Nginx 路由已部署；LAN、EasyTier、FRP 三类入口的启动页、状态 API 与 noVNC 均已验证匿名请求返回 Basic 401。** 控制器位于 `/home/chery/docker/webtop-temp/steam_control.py`，路由接入为同目录 `temp_backend.py`，部署入口为 `deploy_steam_nginx.sh`；控制页与 API 使用 Steam 既有认证哈希，不复用 KDE 密码。`/steam/?manage=1` 保持管理页不自动进入桌面，noVNC 反代页提供返回管理入口。固定容器真实停止、启动及 noVNC 就绪检查已通过；受认证的 HTTP/API、WebSocket 与 FRP 完整链路仍待部署后验收。 目标控制页由小主机本地控制器检查固定容器 `steam-headless` 的状态：容器运行且 noVNC 已就绪时提供进入桌面操作；否则由用户主动启动，控制器轮询服务就绪后再进入。HTTP 401 且带 `WWW-Authenticate: Basic` 是 noVNC 已就绪并保留认证挑战的有效信号；就绪不能只以 Docker `running` 判定。用户可在控制页主动停止容器，停止会结束当前桌面现场但保留容器和持久化数据；重启沿用容器现有 `unless-stopped` 策略。控制、Docker 操作及状态检查均属于小主机本机控制器，公网 workspace backend 不参与；控制 API 只允许固定容器的 start/stop/status，不开放任意 Docker 命令。FRP/Nginx 与控制器配置部署需要单独操作授权；本地代码/自动测试不代表服务已部署或容器已控制。Sunshine 管理页仍是另一入口，串流通过 Moonlight 客户端（可在局域网使用）；具体服务地址只在 `personalServices` 维护。

## 首屏依赖边界

业务页面保持路由动态导入；首页在空闲或悬停、聚焦个人服务入口时预取该路由分块，不把个人服务加入首屏静态依赖。Element Plus 组件与对应 `element-plus/es/components/<组件>/style/css` 在使用方显式导入，消息和通知服务同样在调用模块导入样式；不在应用入口全量安装组件库或导入完整样式。中文配置由 `App.vue` 的 `ElConfigProvider` 统一提供，基础样式与暗色变量由应用入口加载。

图标由使用方显式导入；导航元数据中的字符串图标通过 `navIcons` 有限映射解析，新增导航图标需同步映射。Slicksort 固定使用 ESM 入口，避免 UMD 的 CommonJS Vue 依赖引入浏览器不需要的模板编译器。首屏体积以入口、Header、首页及其全部静态依赖的去重总量为准，不能只比较入口文件大小。

### 工作流与绘图

[工作流](../../workspace/frontend/src/pages/main/workflow/index.vue)点击添加与拖放共用画布坐标变换；节点配置提供目标节点选择，和画布连线共用校验。撤销、重做和本机 IndexedDB 保存只记录业务图，不含视口和选择状态。[WebGPU](../../workspace/frontend/src/pages/practice/draw/) 与 [2D](../../workspace/frontend/src/pages/main/navigation/) 均为静态示例，随可用尺寸和像素比重绘，无笔迹输入。

桌面[左侧导航](../../workspace/frontend/src/components/layer/nav.vue)初始化时展开有子项的一级目录，显示二级入口。手动折叠仅在当前导航实例生效。

### 站内 MQTT

[设备控制](../../workspace/frontend/src/pages/main/mqtt/DevicePanel.vue)按内容宽度划分偶数列正方形基础格，最少两列。100% 缩放下 1920、2560、3840 像素屏宽分别以每行 6、8、12 张默认 2×2 [设备磁贴](../../workspace/frontend/src/pages/main/mqtt/RelayTile.vue)为基准。四档都有名称、状态、操作、左下详情和右下尺寸选择；2×1 增加信号图标、输出来源和最近一次指令结果，1×2 再显示运行时间，2×2 增加设备图标、型号与最近上报。详情展示完整名称、ID、精确信号、固件、查询和历史。离线仍可查看上次上报和调整尺寸。逐卡恢复、整页重置和开关语义见[账号偏好与设备指令](../iot/README.md#接口与状态)。

宽屏并排展示连接和数据区，1480px 起展示连接、订阅、消息三栏；2000px 起选中消息后列表与详情并排。

[工作台](../../workspace/frontend/src/pages/main/mqtt/index.vue)保留设备控制、设备管理、MQTT 调试三个入口。调试中的平台反馈独立于外部连接。外部调试容器宽度不超过 1000px 时按连接、订阅、消息分区显示，切换仅改变可见性；退出账号或更换会话重置调试状态。窄屏[消息监视器](../../workspace/frontend/src/pages/main/mqtt/MessageMonitor.vue)选中报文后单独显示详情，返回列表沿用筛选和暂停状态。设备指令回执与输出状态分开呈现，判定依据见[继电器控制](../iot/README.md)。

### 站内 Chat

站内 Chat 填满应用内容区，正常尺寸一屏显示，长内容在各自栏内滚动。默认优先给中央对话留宽，宽屏可拖动分隔线或用方向键调整历史栏和分支树栏宽度；窄屏将两栏收进独立抽屉。聊天路由下，[站点框架](../../workspace/frontend/src/components/layer/container.vue)在未缩放时跟随可视视口，保留顶部导航。左栏按本地日期分组显示会话标题与更新时间。

窄屏输入框与发送或停止按钮同排，生成选项独立横滑；触屏回车换行，点发送提交。分支抽屉点节点先预览问题、发送时间和上下文估算，再点「定位消息」按下述规则定位；关闭抽屉取消预览。

首次读取模型或恢复会话时，对话区居中显示加载指示；历史栏首次读取也显示同类指示。模型加载期间可以输入草稿，完成后立即撤去指示；减少动态效果或关闭站点动效时显示静态图标。

侧栏和页签入口显示「聊天」。模型、历史列表或当前会话读取失败时，对话区居中提示，历史栏仅显示自身的读取错误。对话区的「重试」一次刷新模型、历史列表和当前会话；读取失败或重试期间保留草稿并禁用发送。单条回答的重试入口放在该回答内。

上游开放图片能力时，登录用户可在输入框选择、粘贴或拖入本地图片。一张图片上传完成后可留空发送；附多张图时发送区提示填写文字。缩略图上显示圆形上传进度，待发送图片可从右上角移除，上传失败可重试。附图随提问受理后才进入历史。点击草稿或消息中的图片可放大预览，同组图片可左右切换；文件名和序号显示在预览底部。历史缩略图和放大图读取时在图片区域内显示居中加载指示，失败可重试；动效遵循站点开关和减少动态效果偏好。[图片附件契约](chat-history.md#图片附件)维护读取、历史和清理边界。

右侧圆点和连线展示父子关系，大树可在栏内横纵滚动。当前分支从根到叶的节点与连线全部高亮。悬停或键盘聚焦圆点，在节点旁的浮层显示对应用户消息。点击叶节点打开它所在的完整分支并定位该消息；点击父节点时，若它在当前路径上则只定位，否则打开它最左侧叶节点所在的完整分支，并定位所点父节点。定位时在目标消息上方留白，确保消息及其操作按钮完整可见。树导航始终显示到叶节点。

助手回答在生成时和终态都以 Markdown 排版。长文限制行长，标题、重点、列表和引用使用站点主题色区分层次；宽表格与代码块在各自区域横向滚动。生成时链接和复制控件保持锁定；复制原文保留 Markdown，复制显示保留渲染结构。

消息框右上角同排显示复制图标，用户消息额外显示返回箭头「撤回并编辑」，图标悬停显示操作名称；同一操作栏左侧显示本地发送时间。分支节点浮层也显示发送时间及上下文估算（数值、上限和百分比）。撤回回填原问题，重发在原轮次同一层创建分支，保留旧问答与后代。进入 Chat 时触屏用户点按输入框开始输入，鼠标设备自动聚焦；撤回仍聚焦输入框。模型、思考档和联网搜索同排，统一字号和控件高度；前两项使用组件库下拉框。可用时联网搜索以可高亮标签开启，按本站账号记住本机选择；实际发送仍受模型和档位能力约束。生成时发送原位切换为停止，生成锁同时约束树、撤回、复制、步骤详情、来源链接和输入区，新建仍可使用。只有新到达的活动步骤和首次点开的详情可逐字呈现，遵循站点动效偏好；历史恢复可静态显示。服务契约见[站内 Chat 历史](chat-history.md)。

GSAP 核心通过 [动效加载器](../../workspace/frontend/src/utils/motion-engine.ts) 的 `loadMotionEngine` 动态加载，仅用于文字反馈等交互动效，并在动效允许且有可见目标时请求；静置重点编排使用原生定时器，不启动常驻 GSAP 时间线。不全量引入插件，也不让首页静态依赖携带动画引擎。加载失败保留内容与原生交互。GSAP context 限定组件作用域，卸载时 revert；文字仅在首次鼠标交互时拆字，避免对整个目录预先扩张 DOM。边框与图形优先动画 transform/opacity；文字高光仅对当前重点或悬浮名称执行小范围 background-position 绘制，不对正文或全列表持续重绘。

## 验证

外观有两个独立维度：配色（EL 荧光黄、磷光绿、霓虹紫，默认 EL 荧光黄）与模式（浅色、深色、跟随系统，默认跟随系统）。[共享主题](../../workspace/frontend/src/stores/theme.ts)的`useModeStore` actions 修改设置，原`stores/counter.ts`继续重导出兼容，分别保存到当前站点的 `localStorage` 键 `chery-palette` 与 `chery-theme`；同源标签页通过 `storage` 事件同步。配色通过根元素 `data-palette` 应用，深色通过 `dark` 类应用；网站`index.html`与独立版外置`desktop-local/theme-init.js`在首次绘制前恢复两者（外置脚本遵守宿主CSP）。无效或清除后的配色回退 EL 荧光黄，存储不可用时仍可在当前页面切换。新增配色需同时更新状态注册、CSS 深浅令牌、两入口首屏恢复及六组合对比度测试。

首页页签始终打开、固定首位且不可关闭，其他页签在其后排序。首页默认专题及区块按 ACG、游戏、媒体、博客、设计、文档、工具、开发排序，ACG 中动画优先；已有用户排序保留，恢复默认采用此顺序。专题内保留全部匹配区块，各区块统一显示前 6 条，“更多”在原生模态详情中显示该区块全部匹配站点，关闭后焦点返回入口。个人服务由项目内路由渲染，服务按业务分类组织，服务地址独立维护在服务数据中，不依赖原 80 端口导航页或外部导航站；域名、隧道、局域网入口保留各自网络边界，但不再作为页面筛选维度。

区块右上角提供“更多”详情入口，数量展示完整匹配数量。专题内显示区块说明、站点完整用途与域名，全部视图保持紧凑行；长名称通过完整文本提示补充。首页站点目录网格条目默认展示表面底色与细边框，常用入口与详情条目保持无边框、无底色；各站点条目悬停时显现强调色底，键盘焦点保留可见轮廓。两套主题均采用“低饱和底色层次 + 鲜明强调点”的一致设计逻辑：浅色模式使用微染色清透白灰表面与收敛的面板表头/柔和底色，深色模式使用近黑微染色表面与荧光强调色（其中深色 EL 荧光黄使用近黑底与纯黄强调色以提高与磷光绿、霓虹紫的区分度）；`--color-highlight` 用于亮色实心操作，`--color-on-highlight` 为对应可读前景，正文、链接及导航选中态统一使用 `--color-accent` / `--color-accent-soft`。历史持久键 `cobalt`、`terracotta`、`wine` 分别对应 EL 荧光黄、磷光绿、霓虹紫，以兼容已保存偏好；标题、正文、辅助文字和强调色在全部六种深浅组合的实际表面上均需达到 7:1 对比度，实心按钮单独校验前景色。交互动效复用共享 `--ease-out`：鼠标筛选通过 [面板动效](../../workspace/frontend/src/composables/usePanelMotion.ts) 的 `usePanelMotion` 测量前后位置，以 200ms transform/opacity 过渡重排；连续操作从当前可见位置衔接，悬停与按压反馈为 100–160ms；键盘分类操作即时响应，减少动态效果时去掉位移并保留轻量透明度反馈。顶部模式按钮通过 `setTheme` 在支持 View Transition 的浏览器中提供 200ms 透明度过渡；键盘、减少动态效果或不支持该 API 时即时切换。

区块顺序由 `useDirectoryLayoutStore` 的 actions 维护，按稳定区块 ID 存储于 `chery-directory-order`。站点目录标题右侧提供场景预设分段按钮组（`layoutPresets`：AI 优先、开发优先、设计优先、阅读资讯优先、娱乐优先、默认顺序）与“调整布局”入口；点击预设按偏向主题前置（组内保持默认相对顺序）重排区块，当前预设标识存于 `chery-directory-preset`，手动拖动或前后移后转为“自定义”并不再高亮任何预设。开启“调整布局”后区块可拖动或使用前移/后移按钮；区块内站点也可拖动或使用前移/后移按钮，且会展开该区块全部匹配站点。站点顺序按区块 ID 独立保存于 `chery-directory-site-order`；搜索时仅替换可见站点位置，隐藏站点相对次序不变。退出调整后每块仅预览前 6 条，完整列表仍可通过“更多”查看。恢复默认同时重置区块和站点顺序。区块和站点排序立即保存，关闭调整模式不撤销。专题与搜索视图排序仅替换当前可见区块在全局顺序中的位置，隐藏区块相对位置保持不变。未知与重复 ID 被忽略，新增加的区块按默认次序追加；无效存储回退默认。存储不可用时继续本页调整并提示不能持久保存，同源标签页同步布局。恢复默认顺序作用于全部区块。拖拽副本保留在目录容器内，只平移、不旋转；禁用原生文字拖动及选择，松手立即结束拖拽。

自动检查入口遵循 [项目配置](../../AGENTS.md)。页面交互、深浅主题和最终视觉验收边界也由该配置定义。人工检查至少覆盖 390、1440、1920、2560、3440 像素视口及侧栏两种状态，确认：两侧仅有页边距、列数变化合理、筛选后少量卡片不被拉成超宽按钮、详情可滚动、页面无横向溢出。

独立专题：无；首页和工作台的业务说明以 [项目配置](../../AGENTS.md) 的领域路由为准。
