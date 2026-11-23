#!/usr/bin/env bash
set -euo pipefail

# Installs a native Linux application menu entry (.desktop) for Gatita Studio Desktop.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
NODE_BIN="$(command -v node)"
APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"

mkdir -p "$APPS_DIR"

cat > "$APPS_DIR/gatita-studio.desktop" <<EOF
[Desktop Entry]
Name=Gatita Studio
Comment=Lightweight desktop coding agent for Gatita
Exec=$NODE_BIN $DESKTOP_DIR/launcher.js
Path=$DESKTOP_DIR
Terminal=false
Type=Application
Categories=Development;IDE;
StartupWMClass=GatitaStudio
EOF

chmod +x "$APPS_DIR/gatita-studio.desktop"
echo "Installed $APPS_DIR/gatita-studio.desktop"
echo "You can now launch Gatita Studio from your Linux application menu."
