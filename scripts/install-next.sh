#!/usr/bin/env bash
# Installs the standalone next/ croakcode from a local release directory.
#
#   scripts/install-next.sh [--dir <release dir>] [--target <target>]
#   scripts/install-next.sh --uninstall
#
# This is the non-destructive next release path:
#   ~/.local/share/croakcode-next/croakcode-next   the standalone binary
#   ~/.local/bin/croakcode-next                    launcher
# The existing ~/.local/share/croakcode and ~/.local/bin/croakcode are not touched.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE="$HOME/.local/share/croakcode-next"
BIN="$BASE/croakcode-next"
BIN_DIR="$HOME/.local/bin"
LAUNCHER="$BIN_DIR/croakcode-next"
MARKER="# croakcode-next launcher"
release_dir=""
target=""
uninstall=0

die() { echo "error: $*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) release_dir="${2:?--dir needs a path}"; shift 2 ;;
    --target) target="${2:?--target needs a target}"; shift 2 ;;
    --uninstall) uninstall=1; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

if [[ "$uninstall" == 1 ]]; then
  if [[ -f "$LAUNCHER" ]] && grep -qF "$MARKER" "$LAUNCHER"; then
    rm "$LAUNCHER"
    echo "removed $LAUNCHER"
  fi
  if [[ -f "$BIN" ]]; then
    rm "$BIN"
    echo "removed $BIN"
  fi
  rmdir "$BASE" 2>/dev/null || true
  echo "kept next data and configuration (use the binary's uninstall command to remove them)"
  exit 0
fi

if [[ -z "$release_dir" ]]; then
  version="$(sed -n 's/^export const VERSION = "\([^"]*\)"$/\1/p' "$REPO/next/version.ts")"
  [[ -n "$version" ]] || die "cannot read the version from next/version.ts"
  release_dir="$REPO/dist/release/next/$version"
fi
[[ -d "$release_dir" ]] || die "release directory not found: $release_dir (run 'bun run package:next' first)"

if [[ -z "$target" ]]; then
  case "$(uname -s)" in Linux) os=linux ;; Darwin) os=darwin ;; *) die "unsupported operating system" ;; esac
  case "$(uname -m)" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) die "unsupported CPU" ;; esac
  target="$os-$arch"
fi
[[ "$target" == "linux-x64" || "$target" == "linux-arm64" || "$target" == "darwin-x64" || "$target" == "darwin-arm64" ]] \
  || die "install-next.sh installs tar.gz targets only (got $target)"
[[ -f "$release_dir/manifest.json" ]] || die "missing manifest.json in $release_dir"
version="$(sed -n 's/^[[:space:]]*"latest":[[:space:]]*"\([^"]*\)".*/\1/p' "$release_dir/manifest.json")"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "invalid manifest version: $version"
archive="$release_dir/croakcode-next-$version-$target.tar.gz"
[[ -f "$archive" ]] || die "missing archive: $archive"
[[ -f "$release_dir/SHA256SUMS" ]] || die "missing SHA256SUMS in $release_dir"

expected="$(awk -v name="$(basename "$archive")" '$2 == name { print $1; exit }' "$release_dir/SHA256SUMS")"
[[ "$expected" =~ ^[0-9a-f]{64}$ ]] || die "no SHA-256 for $(basename "$archive")"
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$archive" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "$archive" | awk '{print $1}')"
else
  die "sha256sum or shasum is required"
fi
[[ "$actual" == "$expected" ]] || die "archive SHA-256 does not match"

work="$(mktemp -d "${TMPDIR:-/tmp}/croakcode-next-install.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
tar -tzf "$archive" | awk '
  $0 == "bin/croakcode-next" { next }
  { exit 1 }
' || die "unexpected archive path"
tar -tvzf "$archive" | awk 'substr($0, 1, 1) != "-" { exit 1 }' || die "archive contains non-regular files"
tar -xzf "$archive" -C "$work"
[[ -f "$work/bin/croakcode-next" ]] || die "archive is missing bin/croakcode-next"
chmod 755 "$work/bin/croakcode-next"
if [[ -e "$LAUNCHER" ]] && ! grep -qF "$MARKER" "$LAUNCHER" 2>/dev/null; then
  die "$LAUNCHER exists and is not a croakcode-next launcher; move it first"
fi

mkdir -p "$BASE" "$BIN_DIR"
cp "$work/bin/croakcode-next" "${BIN}.new"
mv "${BIN}.new" "$BIN"
chmod 755 "$BIN"

cat > "$LAUNCHER" <<EOF
#!/usr/bin/env bash
$MARKER (installed by $REPO/scripts/install-next.sh)
exec "$BIN" "\$@"
EOF
chmod 755 "$LAUNCHER"

echo "installed croakcode-next $version ($target)"
echo "  binary:   $BIN"
echo "  launcher: $LAUNCHER"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "note: $BIN_DIR is not on PATH; add it to your shell profile" ;;
esac
