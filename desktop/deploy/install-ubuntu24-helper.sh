#!/usr/bin/env bash
# Ubuntu 24.04 LTS 无图形界面目标机 helper 管理员安装脚本（默认 dry-run）
set -euo pipefail

MODE="${1:---dry-run}"
if [[ "$#" -gt 1 || ( "${MODE}" != "--dry-run" && "${MODE}" != "--apply" ) ]]; then
  echo "Usage: $0 [--dry-run|--apply]" >&2
  exit 2
fi
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HELPER_SRC="${SCRIPT_DIR}/../helper/desktop_helper.py"
INSTALL_DIR="/usr/lib/chery-desktop/helper"
INSTALL_BIN="${INSTALL_DIR}/desktop-helper"

echo "=== Chery SSH Desktop Helper Installer (Ubuntu 24 Headless) ==="
if [[ -f /etc/os-release ]]; then
  # shellcheck disable=SC1091
  source /etc/os-release
  echo "Detected OS: ${ID:-unknown} ${VERSION_ID:-unknown} ($(uname -m))"
  if [[ "${ID:-}" != "ubuntu" || "${VERSION_ID:-}" != 24.* ]]; then
    echo "ERROR: 首期仅支持无图形界面的 Ubuntu 24 (当前: ${ID:-} ${VERSION_ID:-})" >&2
    exit 1
  fi
else
  echo "ERROR: 无法读取 /etc/os-release" >&2
  exit 1
fi

echo ""
echo "[1/3] 推荐 APT 依赖包清单（按需启用对应系统能力，禁止使用 pip 覆盖系统 Python）："
echo "  基础与 D-Bus: sudo apt-get install -y python3 python3-dbus python3-gi gir1.2-glib-2.0"
echo "  Wi-Fi 管理:   sudo apt-get install -y network-manager"
echo "  蓝牙管理:     sudo apt-get install -y bluez"
echo "  音频音量:     sudo apt-get install -y pipewire wireplumber"
echo ""
echo "[2/3] Helper 安装位置："
echo "  源文件: ${HELPER_SRC}"
echo "  目标:   ${INSTALL_BIN} (owner root:root, mode 0755)"
sha256sum "${HELPER_SRC}"

if [[ "${MODE}" != "--apply" ]]; then
  echo ""
  echo "[Dry-Run] 未修改系统。核对无误后由管理员执行: sudo $0 --apply"
  exit 0
fi

if [[ "${EUID}" -ne 0 ]]; then
  echo "ERROR: --apply 需要 root 权限执行" >&2
  exit 1
fi

for entry in /usr /usr/lib /usr/lib/chery-desktop "${INSTALL_DIR}" "${INSTALL_BIN}"; do
  if [[ -L "$entry" ]]; then echo "ERROR: 拒绝符号链接安装路径: $entry" >&2; exit 1; fi
  if [[ -e "$entry" ]]; then
    owner="$(stat -c '%u' "$entry")"
    permissions="$(stat -c '%a' "$entry")"
    if [[ "$owner" != 0 ]] || (( (8#$permissions & 0022) != 0 )); then
      echo "ERROR: 安装路径须由 root 拥有且组/其他用户不可写: $entry" >&2; exit 1
    fi
  fi
done
install -d -o root -g root -m 0755 /usr/lib/chery-desktop "${INSTALL_DIR}"
install -o root -g root -m 0755 "${HELPER_SRC}" "${INSTALL_BIN}"

echo "[3/3] 仅校验 Python 语法（不以 root 探测设备）..."
/usr/bin/python3 -c 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())' "${INSTALL_BIN}"
echo "安装完成: ${INSTALL_BIN}；请以实际 SSH 账号执行只读 hello/重新检测。"
