#!/bin/bash
# Install, preview or remove the com.stockpicker.* LaunchAgents for this checkout.
#
# launchd needs absolute paths and starts jobs with almost no environment, so
# the plists in this directory are templates:
#   __WEB_DIR__   → this checkout's web/ directory (working directory and logs)
#   __NODE_BIN__  → the node binary (NODE_BIN, else `node` on PATH)
#   __PATH__      → node's directory, the Claude CLI's directory, then system paths
# The rendered plists go to ~/Library/LaunchAgents and are (re)loaded.
#
# Usage (from anywhere):
#   web/scripts/install-launchd.sh              # render, install and load
#   web/scripts/install-launchd.sh --dry-run    # print the rendered plists only
#   web/scripts/install-launchd.sh --uninstall  # stop and remove every com.stockpicker.* job
#
# Safe to re-run: each job is unloaded before it is loaded again. Re-run after
# moving the checkout, changing a template, or upgrading node to a new path.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WEB_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
DEST="${LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
DOMAIN="gui/$(id -u)"
MODE=install
FORCE=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) MODE=dry-run ;;
    --uninstall) MODE=uninstall ;;
    --force) FORCE=1 ;;
    -h|--help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $arg (try --help)" >&2; exit 2 ;;
  esac
done

# Unload a job and wait until launchd has let go of it; loading again while the
# old copy is still shutting down fails with "Input/output error".
unload() {
  local label="$1" tries=0
  launchctl bootout "$DOMAIN/$label" 2>/dev/null || true
  while launchctl print "$DOMAIN/$label" >/dev/null 2>&1; do
    tries=$((tries + 1))
    if [ "$tries" -ge 40 ]; then
      echo "warning: $label is still loaded after 20 seconds" >&2
      return 1
    fi
    sleep 0.5
  done
}

if [ "$MODE" = uninstall ]; then
  found=0
  for plist in "$DEST"/com.stockpicker.*.plist; do
    [ -e "$plist" ] || continue
    found=1
    label="$(basename "$plist" .plist)"
    unload "$label" || true
    rm -f "$plist"
    echo "removed $label"
  done
  [ "$found" = 1 ] || echo "no com.stockpicker.* jobs installed in $DEST"
  echo "Logs and status files under $WEB_DIR are left in place."
  exit 0
fi

NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "node not found — set NODE_BIN=/path/to/node and re-run" >&2
  exit 1
fi
NODE_DIR="$(dirname "$NODE_BIN")"

# The jobs must run from the main checkout: a worktree has no database and
# disappears when its session is archived.
case "$WEB_DIR" in
  */.claude/worktrees/*)
    if [ "$MODE" = install ] && [ "$FORCE" = 0 ]; then
      echo "This is a git worktree ($WEB_DIR)." >&2
      echo "Run the installer from the main checkout instead (or pass --force)." >&2
      exit 1
    fi ;;
esac

if [ "$MODE" = install ]; then
  if [ ! -d "$WEB_DIR/node_modules/tsx" ]; then
    echo "web/node_modules/tsx is missing — run 'npm install' in $WEB_DIR first" >&2
    exit 1
  fi
  if [ ! -f "$WEB_DIR/data/stock-picker.db" ]; then
    echo "warning: $WEB_DIR/data/stock-picker.db does not exist yet; jobs will fail until the app has created it" >&2
  fi
fi

# PATH for the jobs: node first, then wherever the Claude CLI lives (reports
# and news rating shell out to it), then the usual system locations.
JOB_PATH="$NODE_DIR"
CLAUDE_BIN="${CLAUDE_BINARY:-$(command -v claude || true)}"
if [ -z "$CLAUDE_BIN" ] && [ -x "$HOME/.local/bin/claude" ]; then CLAUDE_BIN="$HOME/.local/bin/claude"; fi
if [ -n "$CLAUDE_BIN" ] && [ -x "$CLAUDE_BIN" ]; then
  JOB_PATH="$JOB_PATH:$(dirname "$CLAUDE_BIN")"
else
  echo "warning: the Claude CLI was not found; commodity reports and news rating will fail until it is installed" >&2
fi
JOB_PATH="$JOB_PATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

# Escape a value for XML text, then for use as a sed replacement with | as the delimiter.
escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/[\\|&]/\\&/g'
}

render() {
  sed -e "s|__WEB_DIR__|$(escape "$WEB_DIR")|g" \
      -e "s|__NODE_BIN__|$(escape "$NODE_BIN")|g" \
      -e "s|__PATH__|$(escape "$JOB_PATH")|g" \
      "$1"
}

# The script a template runs, e.g. scripts/refresh-data.ts.
job_script() { sed -n 's|.*<string>\(scripts/[A-Za-z0-9_-]*\.ts\)</string>.*|\1|p' "$1" | head -n 1; }

[ "$MODE" = dry-run ] || mkdir -p "$DEST"
installed=""
for src in "$SCRIPT_DIR"/com.stockpicker.*.plist; do
  label="$(basename "$src" .plist)"
  script="$(job_script "$src")"
  if [ -z "$script" ] || [ ! -f "$WEB_DIR/$script" ]; then
    echo "skipped $label — ${script:-its script} does not exist yet"
    # A job installed earlier whose script has since gone would only fail.
    if [ "$MODE" = install ] && [ -e "$DEST/$label.plist" ]; then
      unload "$label" || true
      rm -f "$DEST/$label.plist"
      echo "removed previously installed $label"
    fi
    continue
  fi
  if [ "$MODE" = dry-run ]; then
    echo "==> $label"
    render "$src"
    continue
  fi
  out="$DEST/$label.plist"
  render "$src" > "$out.tmp"
  plutil -lint "$out.tmp" >/dev/null
  unload "$label" || true
  mv "$out.tmp" "$out"
  launchctl bootstrap "$DOMAIN" "$out"
  launchctl print "$DOMAIN/$label" >/dev/null
  echo "installed $label → $out"
  installed="$installed $label"
done

if [ "$MODE" = install ]; then
  echo
  echo "Jobs run at their scheduled times while you are logged in. To run one now:"
  for label in $installed; do echo "  launchctl kickstart $DOMAIN/$label"; done
  echo "Progress shows in the app under Refresh Status; logs are in $WEB_DIR/scripts/*.log"
fi
