#!/usr/bin/env bash
# Tiny ELF fixtures exercise the package entry point without installing Quilla.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
for script in scripts/*kylin*.sh; do bash -n "$script"; done
if grep -nE 'target-feature=.*\+avx|target-cpu=native' scripts/build-kylin-*.sh; then exit 1; fi

# No host crt1: newer distributions would pull in __libc_start_main@GLIBC_2.34.
cat > "$work/webkit.c" <<'EOF'
void webkit_version(void) {}
void webkit_uri_scheme_request_get_http_body(void) {}
EOF
cat > "$work/main.c" <<'EOF'
extern void webkit_version(void);
extern void webkit_uri_scheme_request_get_http_body(void);
extern int puts(const char *);
void _start(void) {
    webkit_version();
#ifdef BAD_SYMBOL
    webkit_uri_scheme_request_get_http_body();
#endif
    puts("ABI test fixture (not an editor)");
}
EOF
cc -shared -fPIC -Wl,-soname,libwebkit2gtk-4.0.so.37 "$work/webkit.c" -o "$work/webkit.so"
cc -shared -fPIC -Wl,-soname,libsoup-3.0.so.0 "$work/webkit.c" -o "$work/soup3.so"
cc -nostartfiles "$work/main.c" "$work/webkit.so" -o "$work/good"
cc -nostartfiles -DBAD_SYMBOL "$work/main.c" "$work/webkit.so" -o "$work/bad-symbol"
cc -nostartfiles "$work/main.c" "$work/webkit.so" -Wl,--no-as-needed "$work/soup3.so" -o "$work/bad-soup"
for bad in "$work/bad-symbol" "$work/bad-soup" "$work/main.c" /bin/true; do
  if bash scripts/verify-kylin-abi.sh "$bad" >"$work/log" 2>&1; then
    echo "unexpected ABI acceptance: $bad" >&2; exit 1
  fi
done
case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  aarch64) arch=arm64 ;;
  *) echo 'V10 package fixtures require x86_64 or aarch64' >&2; exit 1 ;;
esac
out="$work/产物 with spaces"
bash scripts/package-kylin-deb.sh "$work/good" "$out"
deb=("$out"/*.deb)
[[ "$(dpkg-deb -f "${deb[0]}" Architecture)" == "$arch" ]]
ar t "${deb[0]}" | grep -Fx 'data.tar.xz'
dpkg-deb -R "${deb[0]}" "$work/unpacked"
cmp "$work/good" "$work/unpacked/opt/quilla/quilla-bin"
cmp "$out/ABI-VERIFICATION-REPORT.txt" "$work/unpacked/opt/quilla/ABI-VERIFICATION-REPORT.txt"
grep -Fx 'StartupWMClass=Quilla-bin' "$work/unpacked/usr/share/applications/quilla.desktop"
if grep -q 'kysec_set' "$work/unpacked/DEBIAN/postinst"; then exit 1; fi
if command -v desktop-file-validate >/dev/null; then
  desktop-file-validate "$work/unpacked/usr/share/applications/quilla.desktop"
fi
tar -xzf "$out"/*.tar.gz -C "$work"
cmp "$work/good" "$work"/Quilla-*/quilla-bin
[[ -x "$(echo "$work"/Quilla-*/quilla)" ]]
echo "ELF, DEB, portable archive checks passed ($arch)"
