#!/usr/bin/env bash
# Static ELF checks only: a passing report does not certify a desktop session.
set -euo pipefail
export LC_ALL=C

case "${QUILLA_TARGET_KYLIN:-v10}" in
  v10) target='V10 SP1'; limit=2.31 ;;
  v11) target='V11'; limit=2.38 ;;
  *) echo "未知目标 QUILLA_TARGET_KYLIN（应为 v10 或 v11）" >&2; exit 1 ;;
esac
bin="${1:-src-tauri/target/release/quilla}"
report="${2:-}"
fail() { printf 'ABI 检查失败: %s\n' "$*" >&2; exit 1; }
[[ -f "$bin" ]] || fail "未找到 $bin"

# Capture first, filter second. With pipefail, a short-circuiting grep -q may
# otherwise cause a successful match to look like a failed readelf/nm (SIGPIPE).
header="$(readelf -hW "$bin")"
machine="$(awk -F: '/Machine:/ {sub(/^[ \t]+/, "", $2);print $2}' <<<"$header")"
case "$machine" in
  'Advanced Micro Devices X86-64') arch=amd64 ;;
  AArch64) arch=arm64 ;;
  LoongArch*) arch=loong64 ;;
  *) fail "不支持的 ELF 架构：$machine" ;;
esac
if [[ "$target" == 'V10 SP1' && "$arch" == loong64 ]]; then
  fail '当前 V10 基线不覆盖龙芯旧 ABI / glibc 2.28，须使用对应系统工具链和独立验证。'
fi
grep -Eq 'Class:[[:space:]]+ELF64' <<<"$header" || fail '需要 64 位 ELF'
grep -Eq 'Data:.*little endian' <<<"$header" || fail '需要小端 ELF'
programs="$(readelf -lW "$bin")"
grep -Eq '^[[:space:]]*INTERP[[:space:]]' <<<"$programs" || fail '不是动态链接的可执行文件'

versions="$(readelf --version-info --wide "$bin")"
max="$(grep -oE 'GLIBC_[0-9]+(\.[0-9]+)+' <<<"$versions" | sed 's/^GLIBC_//' | sort -Vu | tail -1)" || fail '无法确定 GLIBC 版本'
[[ -n "$max" ]] || fail '找不到 GLIBC 版本'
[[ "$(printf '%s\n' "$max" "$limit" | sort -V | tail -1)" == "$limit" ]] ||
  fail "GLIBC_$max 高于 $target 的 $limit 基线。请在目标系统或对应旧版构建环境重新编译。"

dynamic="$(readelf -dW "$bin")"
needed="$(sed -n 's/.*(NEEDED).*\[\([^]]*\)\].*/\1/p' <<<"$dynamic")"
grep -Fxq 'libwebkit2gtk-4.0.so.37' <<<"$needed" || fail '需要原生 libwebkit2gtk-4.0.so.37'
if grep -Eq '^(libwebkit2gtk-4\.1|libjavascriptcoregtk-4\.1|libsoup-3\.0)\.so\.' <<<"$needed"; then
  fail '检测到 WebKitGTK 4.1 / JavaScriptCoreGTK 4.1 / libsoup 3'
fi
# --as-needed may leave libsoup as a transitive WebKit dependency.
soup='not directly linked; verify transitive dependencies on target'
if grep -Fxq 'libsoup-2.4.so.1' <<<"$needed"; then soup='libsoup-2.4.so.1'; fi
symbols="$(readelf --dyn-syms --wide "$bin")"
bad="$(awk '$7=="UND" {sub(/@.*/, "", $8); if ($8 ~ /^(webkit_uri_scheme_request_get_http_body|webkit_cookie_manager_get_all_cookies|soup_message_headers_ref|soup_message_headers_unref)$/) print $8}' <<<"$symbols")"
[[ -z "$bad" ]] || fail "不符合目标 WebKitGTK 2.38.6 / libsoup 2.4 基线的符号：$bad"

printf 'Kylin %s | %s | GLIBC_%s <= %s | WebKitGTK 4.0 | Soup: %s\n' "$target" "$arch" "$max" "$limit" "$soup"
if [[ -n "$report" ]]; then
  mkdir -p "$(dirname "$report")"
  [[ ! "$bin" -ef "$report" ]] || fail '报告与待测文件不能相同'
  {
    printf 'Quilla | Kylin %s | ELF static checks only\n' "$target"
    printf 'Architecture: %s\n' "$arch"
    printf 'Binary SHA256: %s\n' "$(sha256sum < "$bin" | cut -d' ' -f1)"
    printf 'Maximum GLIBC: GLIBC_%s (target <= %s)\n' "$max" "$limit"
    printf 'Soup: %s\n\n[DT_NEEDED]\n%s\n' "$soup" "$needed"
    printf '\n[WebKitGTK / Soup symbol denylist]\nNo matches\n'
    printf 'Not verified: installed libraries, CPU features, GPU, IME, desktop integration.\n'
  } > "$report"
fi
