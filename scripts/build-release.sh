#!/usr/bin/env bash
# Builds the croakcode release binaries from next/.
#
#   scripts/build-release.sh                      # all release targets
#   scripts/build-release.sh linux-x64 windows-x64  # only these
#
# Version comes from next/version.ts. The gate's legacy install/update path uses
# bin/croakcode[.exe] and ~/.local/share/croakcode, so the distribution build
# keeps that layout even though the source lives under next/.
# Output: dist/next-build/croakcode-<os>-<arch>/bin/croakcode[.exe]
#         (override with CROAKCODE_RELEASE_BIN_ROOT)
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENTRY="$REPO/next/cli.ts"
VERSION_FILE="$REPO/next/version.ts"
OUT_ROOT="${CROAKCODE_RELEASE_BIN_ROOT:-$REPO/dist/next-build}"
DEFAULT_TARGETS="linux-x64,linux-arm64,darwin-x64,darwin-arm64,windows-x64"

die() { echo "error: $*" >&2; exit 1; }

targets="$DEFAULT_TARGETS"
if [[ $# -gt 0 ]]; then targets="$(IFS=,; echo "$*")"; fi

version="$(sed -n 's/^export const VERSION = "\([^"]*\)"$/\1/p' "$VERSION_FILE")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-dev\.[0-9a-f]+)?$ ]] || die "unexpected version: $version"

for target in ${targets//,/ }; do
  case "$target" in
    linux-x64) bun_target=bun-linux-x64 ;;
    linux-arm64) bun_target=bun-linux-arm64 ;;
    darwin-x64) bun_target=bun-darwin-x64 ;;
    darwin-arm64) bun_target=bun-darwin-arm64 ;;
    windows-x64) bun_target=bun-windows-x64 ;;
    *) die "unknown target: $target" ;;
  esac
  name=croakcode
  [[ "$target" == windows-x64 ]] && name=croakcode.exe
  out="$OUT_ROOT/croakcode-$target/bin/$name"
  mkdir -p "$(dirname "$out")"
  echo "building croakcode $version for $target"
  bun build --compile "$ENTRY" --outfile "$out" --target="$bun_target"
  [[ -s "$out" ]] || die "build produced no binary: $out"
done

echo
for dir in "$OUT_ROOT"/croakcode-*/; do
  bin="$(ls "$dir"bin/croakcode* 2>/dev/null | head -1)"
  [[ -n "$bin" ]] || die "no binary in $dir"
  printf '%-28s %6s MB  %s\n' "$(basename "$dir")" "$(( $(stat -c %s "$bin") / 1024 / 1024 ))" "$(sha256sum "$bin" | cut -c1-16)"
done
echo "version $version"
