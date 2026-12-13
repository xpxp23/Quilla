#!/usr/bin/env bash
# ==============================================================================
# Quilla (羽墨) v0.15.0 — Ubuntu 20.04 Focal (glibc 2.31 + webkit2gtk-4.0) 容器内构建脚本
# 说明：
# 银河麒麟桌面操作系统 V10 SP1 的运行期基线为：
# - glibc 2.31 (`0kylin9.1k22.0`)
# - libwebkit2gtk-4.0-37 (`2.38.6`)
# - libsoup-2.4-1 (`2.70.0`)
# 本脚本在官方 `ubuntu:20.04` 容器中执行 Rust 编译、ABI 门禁验证与 DEB/便携包打包，
# 使用旧版系统库；通过静态检查后仍须上目标机验证。
# ==============================================================================
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== [Ubuntu 20.04 Focal / glibc 2.31 Container] 1. 安装原生 webkit2gtk-4.0 与 GTK3 开发库 ==="
apt-get update -y
apt-get install -y --no-install-recommends \
  ca-certificates \
  build-essential \
  pkg-config \
  curl \
  wget \
  file \
  git \
  binutils \
  libssl-dev \
  libgtk-3-dev \
  libglib2.0-dev \
  libcairo2-dev \
  libpango1.0-dev \
  libgdk-pixbuf2.0-dev \
  libatk1.0-dev \
  libwebkit2gtk-4.0-dev \
  libjavascriptcoregtk-4.0-dev \
  libjavascriptcoregtk-4.0-bin \
  libsoup2.4-dev \
  xdg-utils \
  desktop-file-utils \
  shared-mime-info

echo "=== [Ubuntu 20.04 Focal / glibc 2.31 Container] 2. 安装/加载 Rust 工具链 ==="
if ! command -v cargo >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable
  export PATH="$HOME/.cargo/bin:$PATH"
fi

rustc --version
cargo --version
ldd --version | head -n1 || true

# The host prepares dist/. Do not reuse a host target dir with a different libc.
export CARGO_TARGET_DIR=/tmp/quilla-focal-target
# Use the same parser and shared libraries as the intended GTK runtime.
jsc scripts/verify-webkit-syntax.js -- dist/assets/*.js
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
bash scripts/build-kylin-native.sh
ldd -r "$CARGO_TARGET_DIR/release/quilla" >dist-kylin/ldd-report.txt 2>&1
if grep -E 'not found|undefined symbol' dist-kylin/ldd-report.txt; then
  exit 1
fi
