#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REF="HEAD"
OUT_DIR="$ROOT_DIR/dist"
OUT_FILE=""

usage() {
  cat <<'EOF'
Usage: ./package-source.sh [options]

Archive git-committed source code of ios-h5-devtools into a zip file under dist/.

Options:
  --ref <git-ref>     Git commit, branch, or tag to package (default: HEAD)
  --out-dir <dir>     Output directory for the zip archive (default: ./dist)
  -o, --output <file> Custom output zip file path (overrides --out-dir)
  -h, --help          Show this help message and exit
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ref)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Error: --ref requires a value." >&2
        exit 1
      fi
      REF="$2"
      shift 2
      ;;
    --out-dir)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Error: --out-dir requires a value." >&2
        exit 1
      fi
      OUT_DIR="$2"
      shift 2
      ;;
    -o|--output)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Error: $1 requires a value." >&2
        exit 1
      fi
      OUT_FILE="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if ! git -C "$ROOT_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Error: $ROOT_DIR is not a git repository." >&2
  exit 1
fi

if ! COMMIT_SHA="$(git -C "$ROOT_DIR" rev-parse --verify "${REF}^{commit}" 2>/dev/null)"; then
  echo "Error: Git ref '$REF' does not resolve to a valid commit." >&2
  exit 1
fi

if [[ "$REF" == "HEAD" ]] && [[ -n "$(git -C "$ROOT_DIR" status --porcelain)" ]]; then
  echo "Note: Uncommitted local changes exist in the working tree and are NOT included in this git archive." >&2
fi

SHORT_SHA="$(git -C "$ROOT_DIR" rev-parse --short "$COMMIT_SHA")"
COMMIT_DATE="$(git -C "$ROOT_DIR" log -1 --format=%cd --date=format:%Y%m%d "$COMMIT_SHA")"

if [[ -z "$OUT_FILE" ]]; then
  mkdir -p "$OUT_DIR"
  OUT_FILE="${OUT_DIR%/}/ios-h5-devtools-${COMMIT_DATE}-${SHORT_SHA}.zip"
else
  mkdir -p "$(dirname "$OUT_FILE")"
fi

git -C "$ROOT_DIR" archive --format=zip --prefix="ios-h5-devtools/" -o "$OUT_FILE" "$COMMIT_SHA"

ARCHIVE_SIZE="$(du -h "$OUT_FILE" | awk '{print $1}')"
if command -v shasum >/dev/null 2>&1; then
  ARCHIVE_SHA256="$(shasum -a 256 "$OUT_FILE" | awk '{print $1}')"
elif command -v sha256sum >/dev/null 2>&1; then
  ARCHIVE_SHA256="$(sha256sum "$OUT_FILE" | awk '{print $1}')"
else
  ARCHIVE_SHA256="(unavailable)"
fi

echo "Packaged git source archive:"
echo "  Ref    : $REF ($COMMIT_SHA)"
echo "  Output : $OUT_FILE"
echo "  Size   : $ARCHIVE_SIZE"
echo "  SHA-256: $ARCHIVE_SHA256"
