export interface SystemGuidance {
  title: string
  steps: string[]
  commands: string[]
}

export function systemGuidance(section: 'network' | 'bluetooth' | 'audio', code: string | null | undefined): SystemGuidance {
  if (code === 'DNS_UPSTREAM_UNKNOWN') return {
    title: '仅取得本地解析器配置',
    steps: ['本地 DNS stub 不是已确认的上游 DNS。可用配置仍会展示，不影响接口、地址和路由查看。', '每链路和上游信息需要目标已在使用的解析服务提供；不要为查看信息切换网络管理器或强行启动服务。'],
    commands: ['cat /etc/resolv.conf', 'systemctl status systemd-resolved --no-pager']
  }
  if (code?.startsWith('NETWORK_')) return {
    title: ({ NETWORK_TOOL_MISSING: '对应网络取数工具不可用', NETWORK_READ_TIMEOUT: '该部分网络读取超时', NETWORK_OUTPUT_LIMIT: '网络信息超过读取上限', NETWORK_PERMISSION_DENIED: '当前账号无权读取该部分信息', NETWORK_OUTPUT_INVALID: '该部分系统输出无法识别', NETWORK_READ_FAILED: '该部分网络信息读取失败' } as Record<string, string>)[code] || '该部分网络读取受限',
    steps: ['仅影响此诊断项；其他可用网络信息仍正常显示。具体依赖与影响范围见该项说明。', '优先使用系统已有能力。确实需要额外工具或权限时由管理员按实际需要准备，不自动安装、不提交 sudo 密码、不改动网络配置。完成后重新检测。'],
    commands: ['command -v ip resolvectl ethtool timeout', 'ls /sys/class/net']
  }
  if (code === 'PROVIDER_NOT_IMPLEMENTED') return {
    title: '该系统功能尚未实现',
    steps: ['这是产品实现缺口，不是安装依赖即可解决的问题。终端和文件功能不依赖此功能。'], commands: []
  }
  if (code === 'HELPER_NOT_INSTALLED' || code === 'HELPER_EXEC_FAILED' || code === 'HELPER_UNAVAILABLE' || code === 'HELPER_EXITED') return {
    title: '目标机 helper 不可用',
    steps: ['请管理员从可信发布包取得 Ubuntu 24 helper 安装材料，先检查安装脚本及路径，再执行默认 dry-run；确认后由管理员安装。', 'SSH 账号需可执行已安装的 helper。完成后点击重新检测。'],
    commands: ['ls -l /usr/lib/chery-desktop/helper/desktop-helper', 'python3 --version']
  }
  if (code === 'PYTHON3_DBUS_MISSING' || code === 'PYTHON3_GI_MISSING') return {
    title: '缺少 Python D-Bus 依赖',
    steps: ['请管理员确认 Ubuntu 24 软件源与目标环境后安装发行版 Python D-Bus/GLib 包；不要用 pip 覆盖系统 Python。'],
    commands: ['sudo apt-get install python3-dbus python3-gi gir1.2-glib-2.0']
  }
  if (code === 'UNSUPPORTED_OS_VERSION') return {
    title: '目标系统版本不受支持', steps: ['首期仅支持 Ubuntu 24。请先核对目标版本，不要通过安装依赖绕过版本限制。'], commands: ['cat /etc/os-release', 'uname -m']
  }
  if (code === 'NM_NOT_RUNNING') return {
    title: 'NetworkManager 未运行或未安装',
    steps: ['请管理员先确认网络由哪个服务管理以及 Wi-Fi 设备状态。切换网络管理方式可能中断 SSH，操作前务必准备独立救援通道。', '确认适用后，再按管理员的系统配置方案安装和启用 NetworkManager。'],
    commands: ['systemctl status NetworkManager --no-pager', 'networkctl list']
  }
  if (code === 'CHECKPOINT_UNAVAILABLE') return {
    title: 'Wi-Fi 缺少安全回滚保护',
    steps: ['可用无线网络仍可查看；当前 NetworkManager/helper 未提供受支持的 checkpoint 事务，连接与断开暂不可安全执行。', '请管理员核对 NetworkManager 版本、checkpoint API、helper版本及授权；准备独立救援通道后重新检测，不改为无保护切网。'],
    commands: ['nmcli --version', 'systemctl status NetworkManager --no-pager']
  }
  if (code === 'WIFI_SWITCH_UNAVAILABLE') return {
    title: 'Wi-Fi 开关暂不可用',
    steps: ['当前 helper 未提供可回滚的全局无线开关事务（networkSwitchTransactionVersion=1），开关保持禁用；这不代表无线列表或受保护连接不可用。', '不要绕过保护直接切换全局无线状态；硬件/服务/权限与连接能力分别核对。'],
    commands: []
  }
  if (code === 'NM_DBUS_ERROR') return {
    title: 'Wi-Fi 无法访问 NetworkManager D-Bus',
    steps: ['请管理员核对系统 D-Bus、NetworkManager 服务状态及 SSH 用户访问权限。仅影响 Wi-Fi 读取/连接，基础网卡与 IP 仍可查看。', '不在网页输入 sudo 密码，不自动安装或切换网络服务。'],
    commands: ['systemctl status dbus NetworkManager --no-pager', 'id']
  }
  if (code === 'BLUEZ_NOT_RUNNING') return {
    title: '蓝牙服务未运行或未安装',
    steps: ['请管理员检查 BlueZ 服务、蓝牙适配器和 SSH 用户权限；根据实际缺口安装或启动服务。'],
    commands: ['systemctl status bluetooth --no-pager', 'bluetoothctl list']
  }
  if (code === 'PIPEWIRE_SOCKET_MISSING' || code === 'WPCTL_NOT_INSTALLED' || code === 'WPCTL_UNAVAILABLE') return {
    title: '当前 SSH 用户的音频会话不可用',
    steps: ['请检查当前用户的 PipeWire/WirePlumber 用户服务、播放设备及 wpctl；无图形环境不保证已有用户音频会话。'],
    commands: ['id', 'systemctl --user status pipewire wireplumber --no-pager', 'wpctl status']
  }
  if (code === 'PERMISSION_DENIED' || code === 'ACCESS_DENIED') return {
    title: '当前账号没有所需权限', steps: [section === 'network' ? 'Wi-Fi 连接需要 NetworkManager 的 network-control、settings.modify.system 与 checkpoint-rollback 授权；无头 SSH 无法依赖交互式 polkit agent。可读无线列表仍保留。' : '请管理员核对设备访问权限和对应系统服务授权。', '不要在网页输入 sudo 密码；管理员准备后重新检测。'], commands: section === 'network' ? ['id', 'nmcli general permissions'] : ['id']
  }
  return {
    title: code ? `能力不可用：${code}` : '尚未确认系统能力',
    steps: [section === 'network' ? '请检查无线硬件、驱动、NetworkManager 管理状态与权限；网络配置变更前准备独立救援通道。' : section === 'bluetooth' ? '请检查蓝牙硬件、BlueZ 服务及账号权限。' : '请检查当前账号的音频服务、输出设备及权限。', '完成检查后点击重新检测；未知原因不应通过盲目安装软件解决。'],
    commands: []
  }
}
