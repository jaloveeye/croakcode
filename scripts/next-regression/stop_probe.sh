#!/usr/bin/env bash
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
for client in next opencode dsh codex; do
  image=node:22-bookworm
  case "$client" in
    next) mounts=(-v "${CROAK_EVAL_NEXT_BIN:?next binary required}:/eval/croakcode:ro") ;;
    opencode) mounts=(-v "$(command -v opencode):/usr/local/bin/opencode:ro") ;;
    codex) mounts=(-v "${CROAK_EVAL_CODEX_BIN:?native codex path required}:/usr/local/bin/codex:ro") ;;
    dsh) mounts=(--tmpfs /native:rw,exec,nosuid,nodev,size=64m); image=croak-dsh-eval:ready ;;
  esac
  docker run --rm --network none --read-only --user node --tmpfs /tmp:rw,nosuid,nodev,size=512m \
    --cap-drop ALL --security-opt no-new-privileges --pids-limit 160 --memory 2g --cpus 2 \
    -v "$root/next-repeat-eval:/eval/next-repeat-eval:ro" \
    -v "$root/next-regression/stop_probe.py:/eval/next-regression/stop_probe.py:ro" \
    "${mounts[@]}" "$image" python3 -B /eval/next-regression/stop_probe.py "$client"
done
