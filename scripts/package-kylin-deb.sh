#!/usr/bin/env bash
# 银河麒麟 V10 SP1。只根据实际 ELF 架构生成安装包，不使用宿主机架构。
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

VERSION="$(awk -F'"' '/^version[[:space:]]*=/ {print $2; exit}' src-tauri/Cargo.toml)"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "无效的 Cargo 版本号" >&2; exit 1; }
PKG_NAME="quilla"
BIN_PATH="${1:-${CARGO_TARGET_DIR:-$ROOT_DIR/src-tauri/target}/release/quilla}"
OUT_DIR="${2:-$ROOT_DIR/dist-kylin}"

GREEN='\033[0;32m'
CYAN='\033[0;36m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

if [ ! -f "$BIN_PATH" ]; then
  echo -e "${RED}✗ 未找到编译后的二进制文件: $BIN_PATH${NC}"
  echo -e "${YELLOW}请先运行: bash scripts/build-kylin-linux.sh${NC}"
  exit 1
fi

mkdir -p "$OUT_DIR"

# 打包前强制执行 ABI 门禁验证
QUILLA_TARGET_KYLIN=v10 bash "$ROOT_DIR/scripts/verify-kylin-abi.sh" "$BIN_PATH" "$OUT_DIR/ABI-VERIFICATION-REPORT.txt"
ARCH_DEB="$(awk '/^Architecture:/ {print $2}' "$OUT_DIR/ABI-VERIFICATION-REPORT.txt")"
case "$ARCH_DEB" in
  amd64) ARCH=x86_64 ;;
  arm64) ARCH=aarch64 ;;
  *) echo "不支持的架构: $ARCH_DEB" >&2; exit 1 ;;
esac

STAGING="$(mktemp -d "$OUT_DIR/.quilla-build.XXXXXX")"
trap 'rm -rf -- "$STAGING"' EXIT
STAGE_DEB="$STAGING/deb"
mkdir -p \
  "$STAGE_DEB/DEBIAN" \
  "$STAGE_DEB/opt/quilla/lib" \
  "$STAGE_DEB/opt/quilla/themes" \
  "$STAGE_DEB/usr/bin" \
  "$STAGE_DEB/usr/share/applications" \
  "$STAGE_DEB/usr/share/mime/packages" \
  "$STAGE_DEB/usr/share/icons/hicolor/32x32/apps" \
  "$STAGE_DEB/usr/share/icons/hicolor/128x128/apps" \
  "$STAGE_DEB/usr/share/icons/hicolor/256x256/apps"

# 1. 拷贝主程序、ABI 校验报告与主题资源
cp -f "$BIN_PATH" "$STAGE_DEB/opt/quilla/quilla-bin"
chmod 0755 "$STAGE_DEB/opt/quilla/quilla-bin"
cp -f "$OUT_DIR/ABI-VERIFICATION-REPORT.txt" "$STAGE_DEB/opt/quilla/ABI-VERIFICATION-REPORT.txt"
cp -rf "$ROOT_DIR/src/themes/." "$STAGE_DEB/opt/quilla/themes/"

# 2. 拷贝应用图标
cp -f "$ROOT_DIR/src-tauri/icons/32x32.png" "$STAGE_DEB/usr/share/icons/hicolor/32x32/apps/quilla.png"
cp -f "$ROOT_DIR/src-tauri/icons/128x128.png" "$STAGE_DEB/usr/share/icons/hicolor/128x128/apps/quilla.png"
cp -f "$ROOT_DIR/src-tauri/icons/128x128@2x.png" "$STAGE_DEB/usr/share/icons/hicolor/256x256/apps/quilla.png"

# 3. 由 Rust 启动代码统一处理 GPU、Wayland 和输入法；不注入 LD_LIBRARY_PATH。
cat > "$STAGE_DEB/usr/bin/quilla" <<'EOF'
#!/bin/sh
exec /opt/quilla/quilla-bin "$@"
EOF
chmod 0755 "$STAGE_DEB/usr/bin/quilla"
ln -sf /usr/bin/quilla "$STAGE_DEB/opt/quilla/quilla"

# 4. 生成 XDG 桌面入口文件 (/usr/share/applications/quilla.desktop)
cat > "$STAGE_DEB/usr/share/applications/quilla.desktop" <<'EOF'
[Desktop Entry]
Name=Quilla (羽墨)
Name[zh_CN]=Quilla (羽墨)
GenericName=Markdown Editor
GenericName[zh_CN]=所见即所得 Markdown 编辑器
Comment=Modern WYSIWYG Markdown Editor & Local Knowledge Base
Comment[zh_CN]=现代化所见即所得 Markdown 编辑器与本地双链知识库 (银河麒麟 V10 SP1)
Exec=/usr/bin/quilla %F
Icon=quilla
Terminal=false
Type=Application
StartupWMClass=Quilla-bin
MimeType=text/markdown;text/x-markdown;text/plain;
Categories=Utility;TextEditor;
Keywords=Markdown;Editor;Note;Quilla;羽墨;知识库;
Actions=NewWindow;SafeRender;

[Desktop Action NewWindow]
Name=新建独立窗口
Name[zh_CN]=新建独立窗口
Exec=/usr/bin/quilla --new-window

[Desktop Action SafeRender]
Name=兼容渲染模式启动 (禁用 GPU 合成)
Name[zh_CN]=兼容渲染模式启动 (禁用 GPU 合成)
Exec=/usr/bin/quilla --safe-render %F
EOF

# 5. 生成 MIME 类型定义 (/usr/share/mime/packages/quilla-markdown.xml)
cat > "$STAGE_DEB/usr/share/mime/packages/quilla-markdown.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="text/markdown">
    <comment>Markdown Document</comment>
    <comment xml:lang="zh_CN">Markdown 文档 (Quilla 羽墨)</comment>
    <glob pattern="*.md"/>
    <glob pattern="*.markdown"/>
    <glob pattern="*.mdown"/>
    <glob pattern="*.mkd"/>
  </mime-type>
</mime-info>
EOF

# 6. 生成 DEBIAN/control (精确匹配银河麒麟桌面 V10 SP1 原生软件源包名)
INSTALLED_SIZE="$(du -sk "$STAGE_DEB/opt" "$STAGE_DEB/usr" | awk '{s+=$1} END {print s}')"
cat > "$STAGE_DEB/DEBIAN/control" <<EOF
Package: ${PKG_NAME}
Version: ${VERSION}
Section: editors
Priority: optional
Architecture: ${ARCH_DEB}
Installed-Size: ${INSTALLED_SIZE}
Maintainer: Quilla Team <support@quilla.app>
Depends: libc6 (>= 2.31), libgtk-3-0, libwebkit2gtk-4.0-37, libsoup2.4-1, xdg-utils
Recommends: git, curl, chromium | chromium-browser | qaxbrowser-safe-stable | browser360-cn-stable | google-chrome-stable
Description: Quilla (羽墨) - Markdown 编辑器与双链知识库
 基于 Tauri v1、WebKitGTK 4.0 与 libsoup 2.4，目标为银河麒麟桌面 V10 SP1。
EOF

# 7. 刷新桌面与 MIME 数据库。不修改麒麟系统的执行控制策略。
cat > "$STAGE_DEB/DEBIAN/postinst" <<'EOF'
#!/usr/bin/env bash
set -e

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications || true
fi
if command -v update-mime-database >/dev/null 2>&1; then
  update-mime-database /usr/share/mime >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi

exit 0
EOF
chmod 0755 "$STAGE_DEB/DEBIAN/postinst"

# 8. 使用 xz，以便旧版 dpkg 解压；不由宿主机默认选择 zstd。
DEB_FILE="$OUT_DIR/quilla_${VERSION}_${ARCH_DEB}_kylin-v10-sp1.deb"
dpkg-deb -Zxz --build --root-owner-group "$STAGE_DEB" "$DEB_FILE"

# 9. 同时构建免 root 绿色便携版 (.tar.gz)
PORTABLE_NAME="Quilla-v${VERSION}-Kylin-V10-SP1-${ARCH}"
PORTABLE_DIR="$STAGING/${PORTABLE_NAME}"
rm -rf "$PORTABLE_DIR"
mkdir -p "$PORTABLE_DIR/lib" "$PORTABLE_DIR/themes" "$PORTABLE_DIR/icons"
cp -f "$BIN_PATH" "$PORTABLE_DIR/quilla-bin"
chmod 0755 "$PORTABLE_DIR/quilla-bin"
cp -f "$OUT_DIR/ABI-VERIFICATION-REPORT.txt" "$PORTABLE_DIR/ABI-VERIFICATION-REPORT.txt"
cp -rf "$ROOT_DIR/src/themes/." "$PORTABLE_DIR/themes/"
cp -f "$ROOT_DIR/src-tauri/icons/128x128.png" "$PORTABLE_DIR/icons/quilla.png"

cat > "$PORTABLE_DIR/quilla" <<'EOF'
#!/usr/bin/env bash
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${HERE}/quilla-bin" "$@"
EOF
chmod 0755 "$PORTABLE_DIR/quilla"

PORTABLE_TAR="$OUT_DIR/quilla-v${VERSION}-kylin-v10-sp1-portable-${ARCH}.tar.gz"
tar -czf "$PORTABLE_TAR" -C "$STAGING" "$PORTABLE_NAME"

echo -e "${GREEN}======================================================================${NC}"
echo -e "${GREEN}✓ 银河麒麟 V10 SP1 (glibc 2.31 / webkit2gtk-4.0 / ${ARCH}) 安装包构建完成：${NC}"
echo -e "  1. DEB 安装包:   ${CYAN}${DEB_FILE}${NC}"
echo -e "  2. 绿色便携版:   ${CYAN}${PORTABLE_TAR}${NC}"
echo -e "  3. ABI 校验报告: ${CYAN}${OUT_DIR}/ABI-VERIFICATION-REPORT.txt${NC}"
echo -e "${GREEN}======================================================================${NC}"
