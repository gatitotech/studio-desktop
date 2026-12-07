#!/usr/bin/env bash
set -euo pipefail

# Self-sign (ad-hoc or named local identity) a macOS .app bundle or .dmg.
# Usage:
#   ./sign-macos.sh "../src-tauri/target/release/bundle/macos/Gatita Studio.app"
#   SIGN_IDENTITY="Gatita Self-Signed" ./sign-macos.sh "/path/to/Gatita Studio.app"

TARGET="${1:-}"
IDENTITY="${SIGN_IDENTITY:--}"

if [[ -z "$TARGET" || ! -e "$TARGET" ]]; then
  echo "Usage: $0 <path-to-.app-or-.dmg>" >&2
  exit 1
fi

echo "Signing $TARGET with identity '$IDENTITY'..."
codesign --force --deep --sign "$IDENTITY" "$TARGET"
codesign --verify --verbose=2 "$TARGET"
echo "Done. For ad-hoc signed apps on another Mac, run: xattr -dr com.apple.quarantine \"$TARGET\""
