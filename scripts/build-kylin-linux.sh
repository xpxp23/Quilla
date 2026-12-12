#!/usr/bin/env bash
# ==============================================================================
# Quilla (羽墨) v0.15.0 — 银河麒麟桌面 V10 SP1 (glibc 2.31 / webkit2gtk-4.0 / 海光 3350) 一键构建脚本
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

GREEN='\033[0;32m'
CYAN='\033[0;36m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

echo -e "${CYAN}======================================================================${NC}"
echo -e "${CYAN}  Quilla (羽墨) v0.15.0 · 银河麒麟 V10 SP1 (glibc 2.31 / 海光 3350) 构建管线${NC}"
echo -e "${CYAN}======================================================================${NC}"

ARCH="$(uname -m)"
CPU_NAME="$(grep -m1 'model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2 | xargs || echo "$ARCH")"
HOST_GLIBC="$(getconf GNU_LIBC_VERSION | awk '{print $2}')"
[[ "$HOST_GLIBC" =~ ^[0-9]+\.[0-9]+$ ]] || { echo "无法检测 glibc 版本" >&2; exit 1; }
echo -e "目标架构: ${GREEN}${ARCH}${NC} | 处理器: ${GREEN}${CPU_NAME}${NC} | 宿主 glibc: ${GREEN}${HOST_GLIBC}${NC}"

# ------------------------------------------------------------------------------
# 1. 构建前端工程并运行全量回归测试
# ------------------------------------------------------------------------------
echo -e "${CYAN}[1/3] 构建前端工程并运行架构回归验证...${NC}"
pnpm install --frozen-lockfile
pnpm test
pnpm build

# ------------------------------------------------------------------------------
# 2. 检查宿主机 glibc 版本：若宿主 glibc > 2.31 且存在 Docker，自动使用 ubuntu:20.04 容器编译
# ------------------------------------------------------------------------------
GLIBC_HIGH="$(echo "$HOST_GLIBC" | awk -F. '($1 > 2) || ($1 == 2 && $2 > 31) {print 1}')"
if [ "${GLIBC_HIGH:-0}" = "1" ] && [ "${QUILLA_SKIP_DOCKER:-0}" != "1" ] && command -v docker >/dev/null 2>&1; then
  echo -e "${YELLOW}⚙ 检测到当前宿主机 glibc (${HOST_GLIBC}) 高于银河麒麟 V10 SP1 (glibc 2.31)，正在启动 ubuntu:20.04 容器编译以匹配旧版基线...${NC}"
  docker run --rm \
    -v "$ROOT_DIR:/work" \
    -w /work \
    ubuntu:20.04 \
    bash scripts/build-kylin-focal-container.sh
  exit 0
fi

# ------------------------------------------------------------------------------
# 3. 本机直接编译。显式跳过 Docker 仍需通过最终 ELF 门禁。
if [[ "$GLIBC_HIGH" == 1 && "${QUILLA_SKIP_DOCKER:-0}" != 1 ]]; then
  echo "宿主 glibc $HOST_GLIBC 高于 2.31，请使用 Docker、Focal 或麒麟 V10 SP1 构建。" >&2
  exit 1
fi
bash scripts/build-kylin-native.sh
