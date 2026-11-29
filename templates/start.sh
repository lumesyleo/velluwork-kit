#!/usr/bin/env bash
# ===========================================================================
#  Double-click launcher template for a velluwork-kit app (Linux / macOS / WSL).
#  Companion to start.bat -- keep the two in sync.
#
#  Tune the two settings below:
#      APP    entry point
#      PROBE  what "a usable interpreter" means; name your heavy deps,
#             e.g. PROBE='import PIL, httpx'   (default just checks it runs)
#
#  Order of preference: .venv > python3 > python > build .venv with uv.
# ===========================================================================
set -u
cd "$(dirname "$0")" || exit 1

APP="app.py"
PROBE="${PROBE:-import sys}"
REQ="requirements.txt"

usable() { "$1" -c "$PROBE" >/dev/null 2>&1; }

PY=""
for cand in ./.venv/bin/python ./.venv/Scripts/python.exe python3 python; do
    if command -v "$cand" >/dev/null 2>&1 && usable "$cand"; then
        PY="$cand"
        break
    fi
done

if [ -z "$PY" ]; then
    if command -v uv >/dev/null 2>&1; then
        echo
        echo "   [i] Preparing .venv (first run only, needs network)..."
        echo
        [ -x ./.venv/bin/python ] || uv venv .venv
        [ -f "$REQ" ] && uv pip install --python ./.venv/bin/python -r "$REQ"
        if [ -x ./.venv/bin/python ] && usable ./.venv/bin/python; then
            PY=./.venv/bin/python
        fi
    fi
fi

if [ -z "$PY" ]; then
    cat <<EOF

   [x] No usable Python found. Do it by hand:
           uv venv .venv
           uv pip install --python .venv/bin/python -r $REQ
       or install Pillow and friends for your system python:
           python3 -m pip install -r $REQ

EOF
    exit 1
fi

echo "   Python : $PY"
echo "   Folder : $(pwd)"
echo
exec "$PY" "$APP" "$@"
