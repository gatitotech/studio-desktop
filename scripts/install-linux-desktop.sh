#!/usr/bin/env bash
set -euo pipefail

# Installs a native Linux application menu entry (.desktop) for Gatita Studio Desktop.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
NODE_BIN="${GATITA_NODE_BIN:-$(command -v node || true)}"
APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"

if [ -z "$NODE_BIN" ]; then
  echo "Error: Node.js 24+ was not found in PATH. Install Node.js 24+ or set GATITA_NODE_BIN." >&2
  exit 1
fi

NODE_MAJOR="$("$NODE_BIN" -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "Error: Gatita Studio requires Node.js 24+ (found $("$NODE_BIN" -v) at $NODE_BIN)." >&2
  exit 1
fi

mkdir -p "$APPS_DIR"

cat > "$APPS_DIR/gatita-studio.desktop" <<EOF
[Desktop Entry]
Name=Gatita Studio
Comment=Lightweight desktop coding agent for Gatita
Exec=env WEBKIT_DISABLE_DMABUF_RENDERER=1 "$NODE_BIN" "$DESKTOP_DIR/launcher.js"
Path=$DESKTOP_DIR
Terminal=false
Type=Application
Categories=Development;IDE;
StartupWMClass=GatitaStudio
EOF

chmod +x "$APPS_DIR/gatita-studio.desktop"
echo "Installed $APPS_DIR/gatita-studio.desktop"
echo "You can now launch Gatita Studio from your Linux application menu."
