# Ubuntu 无图形系统能力与 helper 规格

## 1. 平台与依赖（M-08 / R-HELPER）

实现安全边界：设备连接/断开采用 NM 自有 checkpoint；确认先成功销毁同一身份的 checkpoint，再保存本次 UUID 对应的配置，避免自动回滚竞争导致错误配置落盘。确认成功而保存失败必须分开报告，不宣称已记住网络。全局 WirelessEnabled 不受单设备 checkpoint 保护，未提供独立于 SSH/helper 的可靠恢复器时保持禁用并说明原因。

检查点失效后的收口：仅对同一站点会话、同一目标身份的未知任务，先只读核对 boot/service/path/Created；确认原检查点身份已不存在后，允许用户明确声明“已通过独立通道核对现状”解除本任务互斥。任务仍为 unknown，记录人工收口与当时观察值，绝不推断自动回滚成功或重发原动作。原检查点仍存在时禁止此出口。

首期目标为用户确认的无图形Ubuntu 24。Ubuntu Server通过Netplan组织网络配置，实际renderer可能为networkd或NetworkManager；不能推断安装Ubuntu就已经有NetworkManager。无图形不等于没有音频，但也不保证存在用户级PipeWire服务。

设备控制适配为NetworkManager、BlueZ、PipeWire/WirePlumber。基础网络信息优先通过固定SSH只读采集，不依赖专用helper、NM或Python D-Bus；额外服务/工具只影响对应增强能力。缺失条件及人工准备在诊断中说明，不自动安装、启动服务或切换renderer。基础SSH/SFTP仍可用。

| 能力 | 目标包/服务参考 | 运行条件 |
| --- | --- | --- |
| 基础登录与文件 | openssh-server、对应SFTP subsystem | 账号允许password、PTY/SFTP按实际策略开放 |
| helper协议 | python3；专用root-owned安装目录 | 无Web监听；以当前SSH用户执行固定入口 |
| D-Bus适配 | Ubuntu发行版python3-dbus、python3-gi、GLib | 主循环持续运行，接收异步回调；不依赖图形桌面 |
| Wi-Fi | network-manager、system D-Bus、驱动/固件 | 指定Wi-Fi设备由NM管理；对应polkit动作获准 |
| 蓝牙 | bluez、system D-Bus、适配器/固件 | 服务和设备存在，当前用户有实际操作权限 |
| 音频 | pipewire、wireplumber、相应工具/设备访问 | SSH用户对应的runtime/socket可达；需要蓝牙音频时另有音频蓝牙支持包 |

Ubuntu 24.04包资料确认python3-dbus依赖Python3.12并推荐python3-gi；选择发行版管理的绑定与GLib主循环，避免pip覆盖系统Python。这里是包族清单，不是未经目标核验即可执行的apt安装命令。

## 2. helper生命周期与协议

拟固定安装入口 `/usr/lib/chery-desktop/helper/desktop-helper stdio`，安装文件及父目录由管理员拥有，普通账号不可替换。SSH exec命令为固定常量，无PTY；参数和秘密通过stdin JSON Lines传递，stdout仅协议，stderr脱敏诊断。

每个SSH连接一个按需helper进程，版本握手后驻留到连接关闭；它不是开机daemon。GLib管理stdin、D-Bus callbacks、子进程输出与超时，禁止在主循环里同步等待用户回答。一个请求异常不能打乱其他消息；协议行大小受限，未知action拒绝。

动作ID、请求/事件字段唯一见[接口契约](protocol.md#7-helper-stdio)。握手返回protocolVersion、helperVersion、os、uid、providerVersions、capabilities。主版本不兼容禁用系统动作；不自动下载升级helper，不回退自由exec。

能力状态统一：available、missing-dependency、service-unavailable、permission-denied、unsupported-version、no-hardware、wrong-user-session、unsupported-provider。每能力分别声明read/write与原因、observedAt；false是实际关闭，null是未知，两者不得混用。

前端系统面板与任务/诊断窗口的轮询、重新检测、动作与风险确认固定发起时的`DesktopRequestContext`及桌面/连接身份；账号、实例或连接变化立即清除旧设备状态、网络密码及选择。迟到读取/任务回执不写入替换身份，旧网络确认、回滚/人工收口确认及配对回答不借当前身份提交或清除新挑战；挑战对象或身份更换时清空配对输入、错误和等待状态，旧请求的报错/结束不能写入新挑战，即使challengeId相同。同一身份下的后续轮询可读取新连接，但不自动重放任何写动作。

探测只读：读取os-release、进程身份、已存在服务/设备属性、版本和授权。显式避免D-Bus代理隐式自动启动未运行服务；不power-on蓝牙、不创建网络checkpoint、不启用linger、不创建测试文件。

## 3. 网络信息与Wi-Fi（M-09 / R-WIFI）

### 基础网络查看

用户已确认基础能力优先、分项降级及按需详情方向，并选择“本地实施”；本节为目标契约，实现及验证状态见[P-18计划](../plan/system-desktop-terminal/README.md)。设置入口为“网络”，Wi-Fi连接是其中的独立功能，不以其可用性门控整个页面。

- 查看当前SSH网络命名空间可见的全部接口，包括停用、无IP、回环及软件虚拟接口。优先读取`ip -j`的link/address/IPv4与IPv6路由，结合sysfs接口/设备/统计及解析配置；无ip时仍可由sysfs列接口，地址/路由单独不可用。不进入其他命名空间，不需要root或安装专用采集器。
- 接口列表显示名称、硬件关联/软件虚拟/未知、有线/无线/其他、行政状态、链路状态及全部地址入口。IPv4展示地址/前缀/掩码及广播/对端，IPv6展示前缀、作用域与有效期。只有来源明确才标DHCP/静态/SLAAC；有IP或默认路由不能证明互联网可达。
- 设置专属分为“常用接口”和默认折叠的“虚拟与系统接口（数量）”；承载默认路由的接口（包括虚拟桥接/隧道及多路径出接口）保留在常用组，其余回环及非有线/Wi-Fi的明确软件虚拟接口进入折叠组。有线、Wi-Fi、硬件关联及类型未知对象不因停用、无地址或无法分类而隐藏；分类依据已有元数据，不按名称猜测，不删数据或将正常虚拟接口搬到诊断。此分组不改变磁贴/托盘的共享筛选规则。
- 设置的每张接口卡以名称及分类/链路Tag为标题，正文直接列IPv4、IPv6、DNS和MAC摘要；初始不自动选中，卡头提供展开箭头及明确详情入口，点击卡片在本卡内部展开，再次点击收起，同时只展开一张。详情先列关键字段完整值，再分组展示全部地址参数、默认网关与DNS范围、已有设备/链路信息；“更多信息”入口位于详情顶部，不藏于长内容末尾。Tag分别表达介质、硬件关联/软件虚拟/未知、链路状态和默认路由，不用“有IP”或“默认路由”冒充互联网已连接；沿[设计语言](DESIGN.md#设置任务与诊断)使用中性/状态表面和文字，不靠颜色独立传意。
- DNS摘要优先每链路已知服务器，没有时明确标“系统 DNS”，仅有stub时标“本地 DNS stub”；不能将系统DNS归属给某接口或将stub当作上游。默认网关保留metric/路由表，完整解析配置、路由、设备ID/上下层及累计统计仍经“更多信息”查看；已随基础快照取得的驱动、总线、MTU和链路速率/双工在卡内详情直接可见，无需读取增强信息。虚拟机设备的硬件关联不宣称为裸机物理网卡。
- 设备详情优先sysfs与ip提供的永久MAC；额外驱动/固件及永久MAC补充仅在用户展开更多信息时按需用已有ethtool读取。缺少工具/驱动支持/权限只降级对应部分，原因及准备步骤归诊断。未知、不适用、确认无数据及读取失败不得混用；采集失败不显示“无网卡”。
- 详情缓存只补充增强字段，不覆盖较新基础快照的状态、MAC/MTU及链路信息；按接口索引、名称、MAC与设备路径核对，刷新、连接/身份变化或设备替换后不混用迟到详情。诊断的基础网络和主机概览独立读取、分别反馈，不因helper/概览失败丢弃网络分项结果。
- 设置、开始菜单与诊断不做周期网络读取：首次进入、手动刷新及网络动作后可读取，资源概览5秒采样不夹带网络请求。托盘按R2反馈独立处理：仅菜单打开且连接有效时每30秒更新已知网卡/无线列表，关闭、卸载或身份变化停止；忙碌/风险确认/扫描时跳过，不自动扫描。顶部手动刷新在无线可读且设备启用时显式请求扫描并更新网络，否则只更新基础快照；扫描后的列表补读有界，关闭或换身份取消。
- 共享排序按默认路由（IPv4优先、metric升序）、已连接有线/无线、其他活动接口、未连接硬件、其余虚拟接口、回环排列；同级按接口名稳定排序，设置在各组内复用。磁贴/托盘继续收起回环与闲置虚拟接口；设置通过上述折叠分组访问所有接口。摘要收起127/8、::1、IPv4/IPv6链路本地地址，卡内详情恢复全部地址；不隐藏普通内网IPv4或IPv6 ULA，底层快照不裁剪，DNS stub不参与地址过滤。不再用“全部接口”同时控制接口分组与地址可见性。
- 开始磁贴与托盘摘要以当前有线/无线网卡及IP为主，保留承载默认路由的桥接/隧道等活动接口；没有可用地址明确说明，不以接口数量或有IP推断互联网可达。网卡详情使用标题在上、内容在下的小块，复用现有表面/边框/间距与可选择文本，不新增视觉令牌。
- 采集只允许服务端固定命令与固定文件范围，不能由浏览器传命令、路径或接口名拼shell。输出上限1MiB、最多256个sysfs接口及1024条路由，超限标明不完整；连接级并发读取合并，超时/结束关闭专用exec通道，迟到回执不能更新替换连接。详情不随主页面轮询重复调用增强工具。
- 不新增IP/DNS修改、网卡启停、自动扫描、外网探测或依赖安装。Wi-Fi读写继续使用下方既有安全流程；基础读取与其capability分别返回，具体DTO见[协议](protocol.md#网络只读快照)。

### 3.1 界面与读取

显示无线适配器选择、硬件/软件开关、接口名、当前SSID、信号、IP、连接状态、管理provider和更新时间。SSID按原始字节身份区分，展示为可读字符串或转义；不能仅以显示名作为网络ID。同名多BSSID可合并显示，但连接请求绑定选择的设备与网络标识。

用户显式扫描才调用RequestScan；正在扫描时不重复创建，设置超时并停止loading。列表含安全类型、信号、当前连接；设置及诊断保留各自的完整状态语义。托盘上方为有线接口/IP，下方为Wi-Fi实际开关状态及无线列表；点击网络后输入密码/记住网络并执行受保护连接，设置复用相同表单。托盘不可用仅写“暂不可用，请前往环境诊断”等短文案，不渲染reasonCode、依赖/权限原因或准备步骤；设置和诊断跳转为顶部icon，底部无三个导航/关闭按钮，外点、触发器和Escape关闭。

Wi-Fi全局开关仅在实际enabled已知、可写能力及checkpointTransactionVersion/networkSwitchTransactionVersion均为1时可操作，提交沿既有风险确认与checkpoint事务，不伪造开关状态；当前真实helper不提供无线开关事务时禁用并提示去诊断，不将“开关无线列表显示”伪装为设备开关。缺写权限仍保留可读列表，原因归环境诊断；离开面板取消扫描补读，不强行关闭其他客户端使用的无线设备。

首期连接开放、WPA2-Personal及目标支持的WPA3-Personal网络；不支持EAP/证书/隐藏SSID高级配置时明确原因，不尝试降级到开放网络。密码验证按安全类型，校验错误留在表单；同一身份/设备/所选网络及安全类型下补读列表保留未提交密码和记住偏好，真实变化、所选网络消失、关闭或提交后清前端引用，不回显既有PSK。

### 3.2 变更事务

1. 用户选网络/无线开关操作，显示当前管理链路可能中断；选择“记住此网络”时明确凭据由目标NM保存，默认不记住。
2. 后端核能力/权限/互斥锁，读取原状态，在NM创建只涉及目标设备的checkpoint，绑定operationId和回滚期限。
3. 激活网络；helper持续监听NM设备/连接变化。新profile默认内存，秘密只供当前动作；要求持久保存时在确认保留阶段再提交目标profile。
4. 设备连接成功且取得地址后进入awaiting-user，显示“网络已连接，待确认保留”；通过同一目标身份的新/原SSH路径读回状态后允许确认。
5. 用户确认保留，服务端核同一用户、目标身份、operationId、checkpoint未过期及当前状态，销毁checkpoint并完成所选保存策略。完成后再次读回。
6. 用户取消/超时：调用rollback或由NM自己的定时器回滚；读取原连接恢复情况。回滚失败如实报告，不承诺恢复所有外部网络改变。

SSH丢失时任务unknown，前端显示剩余回滚时间，不自动重发connect。helper进程退出不应成为回滚定时器owner；NM checkpoint承担超时恢复。任务记录保存checkpoint标识、目标身份与截止时间，重连同一目标、同一站点会话后可查询并确认/回滚；不会把旧connectionId直接改成新ID。此为有限的网络事务核对，不是通用任务跨刷新恢复。

若目标不支持checkpoint或不能授权创建，本期中断性网络变更禁用并说明；不静默降级为无恢复保护的切网。已有networkd管理接口需先由管理员单独准备，网页不接管全部Netplan配置。

### 3.3 权限与关闭

只对所需NM动作授权；不启动网页sudo密码框。无头环境polkit返回需交互认证而没有可用agent时返回permission-denied及管理员准备说明。对开关关闭/断开同样使用受保护变更流程；事务未结束禁止同一设备第二次修改。

## 4. 蓝牙（M-10 / R-BT）

显示适配器选择、powered/rfkill、设备名称/地址、paired、connected和可用服务线索。地址是身份，名称只展示。已配对与本次发现设备分区，搜索仅过滤当前结果；不把paired等同connected。

- 扫描由用户开始，可停止；首次默认持续30秒。helper只结束自己发起的发现会话，不要求全局停止其他用户扫描。
- 开关写入后重读Powered；硬件阻断不能用软件按钮假装解除。
- 选择未配对设备 → 创建pair operation → 注册本连接自己的Agent1对象，capability为KeyboardDisplay → 调用Pair → 保持GLib事件循环直到结束。
- RequestPinCode/RequestPasskey：在浏览器输入，按BlueZ字段约束验证；DisplayPinCode/DisplayPasskey：只显示，不要求无意义回填；RequestConfirmation：显示相同数字供接受/拒绝；RequestAuthorization/AuthorizeService：显示设备/服务并显式决定。
- 每个challenge包含challengeId、operationId、设备、类型和expiresAt；只接受原owner的单次回答。用户拒绝、超时、断线或关闭配对流程时回复Rejected/Cancelled并结束本次操作。
- Pair成功后读Paired；连接是独立Connect动作并读Connected。允许连接/断开已有配对设备；不默认设置Trusted，不注册全局默认Agent，不提供忘记配对首期入口。
- 同设备配对互斥；其他客户端正在配对返回busy。服务重启/设备消失使pending挑战失败，不能把迟到确认发给新设备。
- 完成后注销本Agent、移除自己订阅；终端关闭不影响helper，桌面断开则取消本连接挑战。

配对成功但蓝牙音频输出未出现时明确“已配对/未发现音频输出”，不能显示音量已可用。PIN/数字可短时显示，任务历史不保存秘密回答。

## 5. 音量（M-11 / R-AUDIO）

首期控制**当前SSH用户音频会话的默认播放sink**；不提供跨用户控制、麦克风、应用单独音量或默认输出切换。显示默认设备名称、音量百分比、静音和更新时间。

1. 只检查真实uid和其已有runtime dir；PipeWire使用原生Unix socket，不能把设置DBUS_SESSION_BUS_ADDRESS当成音频连接已经成功。
2. 使用`pw-dump`的结构化对象识别默认输出和node稳定属性；音量读写使用固定`wpctl get-volume/set-volume/set-mute`参数数组，固定locale并按已验证工具版本解析。解析不符返回unsupported-version，不猜测数值。
3. node numeric ID可能重用；动作携带本次读到的node identity/serial，执行前复核默认sink和身份。变更则返回DEVICE_CHANGED并刷新，不把旧滑块值发到新设备。
4. 滑块范围0–100%；拖动本地预览，松手/键盘提交合并为一个set-volume动作；非静音操作不自动取消静音。静音按钮单独set-mute。
5. 服务端成功后读取同sink实际值，UI以读回值为准；设置中显示pending，失败回显真实值和原因，保留可重试入口。
6. 若现有音量超过100%，展示实际值及超范围提示；不因打开面板自动降音量。用户提交时按首期0–100范围写入。

无音频服务、无sink、错误用户会话、权限不足分别显示；不自动sudo、不伪造runtime目录，不为调音量安装完整桌面。需要无登录常驻播放时，管理员须单独配置用户级服务/必要linger/设备权限并验证；网页仅提供诊断。

## 6. 安装、升级与目标准备

首期交付管理员CLI安装材料和网页诊断，不提供网页一键apt/sudo。准备顺序：

用户确认的交互为：SSH、Terminal 和文件能力不依赖系统 helper；功能不可用时在对应位置显示实际原因、适用的依赖和人工准备步骤，允许用户在 Terminal 中自行执行或交由管理员处理，完成后提供显式“重新检测”。说明必须区分缺依赖、服务未运行、无设备、无权限和产品功能尚未实现；未知原因不得提示安装包就一定能解决。命令仅供用户审阅，不自动输入或执行，也不要求提交 sudo 密码。涉及网络管理器或网络配置变更时先说明 SSH 可能中断并要求准备独立救援通道。

1. 授权只读盘点：os-release、架构、sshd/SFTP、实际账号、NM/networkd、BlueZ、音频socket/用户、硬件及权限；记录脱敏证据。
2. 生成按能力的dry-run清单：helper、network、bluetooth、audio分别列包、服务、配置和权限，不要求全部齐备才能登录。
3. 管理员批准后安装来自Ubuntu受信源的包和版本化helper；系统Python使用apt管理，禁止`pip --break-system-packages`。
4. NM/Netplan、polkit、音频用户服务各自单独配置；网络准备要求现成救援通道，不把SSH密码自动当sudo密码。
5. 校验安装文件owner/mode、helper协议握手和只读能力；再经具体授权逐项真实动作验收。
6. 升级前确认活动任务已处理；新协议不兼容则拒绝扩展动作并保留SSH/SFTP；安装失败报告未完成，不自动重装整个系统。
7. 卸载只移除本产品安装且确认无共享用途的helper/规则；不删除网络profile、配对记录、音频配置或用户文件，不批量purge通用包。

服务启动、目标安装、网络改动由用户明确授权后执行，开发批准不替代这些权限。所有目标缺口在实施计划登记执行人、下一步和验证条件。

## 7. 证据与验收

查阅日期2026-11-07：

- [Ubuntu Server网络配置](https://documentation.ubuntu.com/server/explanation/networking/configuring-networks/)：Netplan及底层renderer配置。
- [Ubuntu 24.04 python3-dbus](https://packages.ubuntu.com/noble/python3-dbus)、[dbus-python GLib与异步回调](https://dbus.freedesktop.org/doc/dbus-python/tutorial.html)：包可用性与事件循环依据；旧教程示例不作为当前NM接口名依据。
- [NetworkManager D-Bus](https://networkmanager.dev/docs/api/latest/gdbus-org.freedesktop.NetworkManager.html)：checkpoint、权限与动作；最终以目标实际版本为准。
- [BlueZ Agent API](https://bluez.readthedocs.io/en/latest/agent-api/)、[Device API](https://bluez.readthedocs.io/en/latest/device-api/)：配对挑战和设备状态。
- [WirePlumber wpctl](https://pipewire.pages.freedesktop.org/wireplumber/tools/wpctl.html)、[PipeWire daemon/socket](https://docs.pipewire.org/page_daemon.html)：用户会话与音量工具。

V-SYS必须覆盖无helper仍能登录、networkd接口不被自动接管、切网断SSH后回滚、配对超时/拒绝、无图形用户音频及sink热拔插。mock证明协议逻辑，真实设备证明OS接口；缺硬件的项目保持未验证并由用户决定范围，不能自动标通过。
