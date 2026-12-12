#!/usr/bin/env bash
# V10 SP1: compile only against the target GTK / WebKit API and verify the actual ELF.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -s dist/index.html ]] || { echo "缺少前端资源，请先执行 pnpm build" >&2; exit 1; }
if ! pkg-config --exists gtk+-3.0 webkit2gtk-4.0 libsoup-2.4; then
  echo '需要 GTK 3、WebKitGTK 4.0 与 libsoup 2.4 开发包，参见 scripts/install-kylin-deps.sh。' >&2
  exit 1
fi
# No host-specific instruction flags: older CPUs and VM guests may not expose AVX2.
if [[ "${RUSTFLAGS:-} ${CARGO_ENCODED_RUSTFLAGS:-}" =~ target-(cpu|feature) ]]; then
  echo '请移除自定义 target-cpu / target-feature 后再构建通用麒麟包。' >&2
  exit 1
fi
cargo build --manifest-path src-tauri/Cargo.toml --locked --release --bin quilla --features custom-protocol
bash scripts/package-kylin-deb.sh
