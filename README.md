# Gatita Studio Desktop

A lightweight, cross-platform native desktop application for **Windows, macOS, and Linux** with the same layout, themes, keyboard shortcuts, and core engine as Gatita Studio — outside the terminal, with smooth GPU-accelerated animations and minimal RAM usage.

## Instant Launch (Zero Build Step, All Platforms)

Requires Node.js >= 24 (the same runtime used by Gatita Studio):

```bash
cd desktop
npm start
```

This starts the zero-dependency local Gatita Studio bridge (`server.js`, ~25–35 MB RAM) and opens a standalone desktop app window (no address bar, no browser tabs, minimal-RAM profile) on Windows, macOS, and Linux.

- Shares your existing Gatita Studio login session, SQLite chat history, folders, config, themes, skills, plugins, and MCP servers.
- Includes all 4 themes (`dark`, `paper`, `midnight`, `ember`), smooth animations (respects `animations: off` and `prefers-reduced-motion`), and the **Gatita timeout** setting (`60s`, `180s` default, `240s`, `unlimited`).

### Linux App Menu Shortcut

```bash
chmod +x desktop/scripts/install-linux-desktop.sh
./desktop/scripts/install-linux-desktop.sh
```

## Native Packaged App (Custom Titlebar + "Gatita Studio" in Task Manager)

`npm start` launches instantly with zero build step via your OS browser engine (`msedge.exe` / `chrome`), which is why Task Manager shows `Microsoft Edge`.

To package it as a **real native standalone app** (~30 MB RAM, ~8 MB binary, **custom frameless titlebar**, and **Task Manager / Activity Monitor showing `Gatita Studio`** with your Gatita icon):

1. Install [Rust](https://rustup.rs/) (one-time) and the Tauri CLI:
   ```bash
   cargo install tauri-cli
   ```
2. Generate the native app icons (`.ico`, `.icns`, `.png`) from your logo:
   ```bash
   cd desktop
   cargo tauri icon ui/logo.png
   ```
3. Build the native installer & executable for your OS (`.exe`/`.msi` on Windows, `.app`/`.dmg` on macOS, `.AppImage`/`.deb` on Linux):
   ```bash
   cargo tauri build
   ```
   Output binaries land in `desktop/src-tauri/target/release/bundle/`.

## Self-Signing

- **Windows**: `powershell -File desktop/scripts/sign-windows.ps1 -TargetPath <path-to-exe-or-msi>`
- **macOS**: `./desktop/scripts/sign-macos.sh <path-to-.app-or-.dmg>`
- **Linux**: AppImage / `.deb` packages run directly without OS code-signing gates.
