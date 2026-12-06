#!/bin/bash
# Install the com.stockpicker.* LaunchAgents for this checkout.
#
# launchd needs absolute paths, so the plists in this directory are templates:
#   __WEB_DIR__   → this checkout's web/ directory
#   __NODE_BIN__  → the node binary (NODE_BIN, else `node` on PATH)
#   __NODE_DIR__  → the directory holding that node binary (prepended to PATH)
# The rendered plists go to ~/Library/LaunchAgents and are (re)loaded.
#
# Usage (from anywhere):
#   web/scripts/install-launchd.sh            # render, install and load
#   web/scripts/install-launchd.sh --dry-run  # print the rendered plists only
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WEB_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
DEST="$HOME/Library/LaunchAgents"
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "node not found — set NODE_BIN=/path/to/node and re-run" >&2
  exit 1
fi
NODE_DIR="$(dirname "$NODE_BIN")"

# Escape a value for use as a sed replacement with | as the delimiter.
sed_escape() { printf '%s' "$1" | sed -e 's/[\\|&]/\\&/g'; }

render() {
  sed -e "s|__WEB_DIR__|$(sed_escape "$WEB_DIR")|g" \
      -e "s|__NODE_BIN__|$(sed_escape "$NODE_BIN")|g" \
      -e "s|__NODE_DIR__|$(sed_escape "$NODE_DIR")|g" \
      "$1"
}

[ "$DRY_RUN" = 1 ] || mkdir -p "$DEST"
for src in "$SCRIPT_DIR"/com.stockpicker.*.plist; do
  label="$(basename "$src" .plist)"
  if [ "$DRY_RUN" = 1 ]; then
    echo "==> $label"
    render "$src"
    continue
  fi
  out="$DEST/$label.plist"
  render "$src" > "$out"
  plutil -lint "$out" >/dev/null
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$out"
  echo "installed $label → $out"
done
