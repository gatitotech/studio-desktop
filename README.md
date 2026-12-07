<div align="center">
  <img src="./assets/banner.svg" alt="Gatita Studio Desktop: Your desktop. Her territory.">

  <h1>Gatita Studio Desktop</h1>

  <p><strong>A native desktop coding agent for Windows, macOS, and Linux.</strong></p>

  <p>
    <a href="https://github.com/gatitotech/studio-desktop/stargazers"><img src="https://img.shields.io/github/stars/gatitotech/studio-desktop?style=for-the-badge&label=stars&labelColor=171a21&color=f2b35c&logo=github&logoColor=e8e4dc" alt="Stars"></a>
    <a href="https://github.com/gatitotech/studio-desktop/network/members"><img src="https://img.shields.io/github/forks/gatitotech/studio-desktop?style=for-the-badge&label=forks&labelColor=171a21&color=e58b8b&logo=github&logoColor=e8e4dc" alt="Forks"></a>
    <a href="https://github.com/gatitotech/studio-desktop/releases"><img src="https://img.shields.io/github/downloads/gatitotech/studio-desktop/total?style=for-the-badge&label=downloads&labelColor=171a21&color=86b9d8&logo=github&logoColor=e8e4dc" alt="Downloads"></a>
    <a href="https://github.com/gatitotech/studio-desktop/releases/latest"><img src="https://img.shields.io/github/v/release/gatitotech/studio-desktop?style=for-the-badge&label=release&labelColor=171a21&color=8fc98f&logo=github&logoColor=e8e4dc" alt="Latest release"></a>
  </p>
</div>

---

Gatita Studio Desktop is the native desktop app for Gatita Studio on **Windows, macOS, and Linux**. Built with Tauri v2 and backed by the same Node 24 engine as the Gatita Studio CLI, it gives you Chrome-style chat tabs, clickable controls, streaming answers, live tool output, Creds and 1-hour model pass tracking, and approval-gated Computer Use in a fast, low-memory window.

It reads your codebase, edits files, runs shell commands, connects to local MCP servers, and asks before taking any risky action. Every chat, folder, skill, and login session stays on your machine in `~/.gatita-studio` and stays in sync if you also use `gst` in your terminal.

![Gatita Studio Desktop welcome screen](./assets/screenshots/welcome.png)

---

## Download & Install

Prebuilt native installers are published at [gatita.tech/studio](https://gatita.tech/studio) and on [GitHub Releases](https://github.com/gatitotech/studio-desktop/releases/latest).

| Platform | Download | Notes |
| --- | --- | --- |
| **Windows** | `.exe` (NSIS) or `.msi` (`x64`) | Custom frameless titlebar with native window controls |
| **macOS** | `.dmg` (`arm64` Apple Silicon or `x64` Intel) | Native overlay titlebar and traffic lights |
| **Linux** | `.AppImage` or `.deb` (`x86_64`) | Works on both Wayland and X11; native window frame |

### Requirement: Node.js 24+

Gatita Studio Desktop uses Node 24's built-in `node:sqlite` for local chat storage. Install [Node.js 24 or newer](https://nodejs.org/) before opening the app.

On macOS and Linux, GUI launchers do not load `~/.bashrc` or `~/.zshrc`, so the desktop launcher automatically checks `GATITA_NODE_BIN`, `PATH`, `nvm`, `fnm`, `volta`, `mise`, `asdf`, `nodenv`, Homebrew, and system paths to pick a Node 24+ binary automatically.

### Linux quick install

**AppImage:**

```sh
chmod +x Gatita.Studio_*.AppImage
./Gatita.Studio_*.AppImage
```

**Debian / Ubuntu `.deb`:**

```sh
sudo apt install ./gatita-studio_*.deb
gatita-studio
```

If you launch from source on Linux and want an application menu entry:

```sh
chmod +x scripts/install-linux-desktop.sh
./scripts/install-linux-desktop.sh
```

> Prefer working directly inside your terminal? Install the [Gatita Studio CLI](https://github.com/gatitotech/studio):
>
> ```sh
> curl -fsSL https://api.gatita.tech/studio/install.sh | sh   # macOS, Linux, WSL
> irm https://api.gatita.tech/studio/install.ps1 | iex        # Windows PowerShell
> ```

On first launch, sign in with your existing Gatita account (or an API key). Your session is stored locally in `~/.gatita-studio/auth.json` with owner-only permissions.

---

## Real ways people use it

### 1. Keep parallel tasks in Chrome-style tabs and steer turns mid-flight

Open separate tabs for a bug fix, a refactor, and a test run (`Ctrl+N` / `Cmd+N` or `+` in the tab bar) and group them into folders in the sidebar. Closing a tab never deletes the chat; everything stays saved in your local SQLite database.

Chats have no message cap, and the status bar tracks a live context meter (`ctx`). Around **85%**, Gatita compacts earlier turns into a continuation summary automatically (or trigger it anytime with `/compact`) while leaving your full history intact to scroll back through. Need to add a note while she is still working? Send a follow-up message to steer the active turn without aborting it.

![Active coding session with tabs, tool results, reasoning, and syntax-highlighted code](./assets/screenshots/coding-session.png)

### 2. Track Creds and 1-hour model passes from the top bar

Gatita Studio uses integer **Creds** and **1-hour unlimited model passes** instead of per-message billing or rolling token bars:

- **Creds pill:** shows your current integer Creds balance at a glance; click it to open your Creds dashboard, active passes, and transaction ledger (`/creds`).
- **Daily Claim pill:** appears whenever your daily UTC Creds are ready (`+5` Free, `+15` Plus, `+30` Pro); claim them in one click or with `/claim`.
- **Active pass countdown:** displays remaining pass time (`Active · 48m left`) and turns amber when less than 5 minutes remain.
- **Model Picker (`Ctrl+M` / `Cmd+M`):** lists every model with its pass cost badge (`Free` or `1-10 Creds / hr`), active countdown, and a confirmation prompt before spending Creds, including an optional **Auto-unlock next time** toggle per model.

![Creds and active 1-hour passes modal with daily claim and transaction ledger](./assets/screenshots/creds.png)

### 3. Stay in flow with `/` commands, `@skills`, and Plan to Build mode

Type `/` for slash commands or `@` for installed skills to open a floating autocomplete list directly over the composer.

Press `Shift+Tab` (or run `/plan`) to switch into **Plan mode** when you want Gatita to inspect the codebase, ask clarifying questions, and write a buildable plan before touching files. Approve the plan or press `Shift+Tab` again (`/build`) to implement it.

Hit `Ctrl+P` / `Cmd+P` to open the categorized **Quick Actions Palette** (Quick, Workspace, and Appearance) and filter any action from the keyboard.

![Quick Actions Palette with keyboard shortcuts and category filters](./assets/screenshots/command-palette.png)

### 4. Approval-gated tools, `/goal` loops, and desktop Computer Use

Read-only tools (file reads, searches, directory listings) run quietly so you are not buried in prompts. File edits, shell commands, MCP calls, and desktop actions open a clear approval card showing the risk level and exact arguments, with one-click **Allow once**, **Allow group for session**, and **Deny** controls.

Start multi-step jobs with `/goal`:

```text
/goal fix the failing auth tests and verify npm test passes
```

Gatita keeps working across edits and test runs until the goal is complete or she genuinely needs your input. Shell commands that run longer than 20 seconds automatically detach into background tasks that you can inspect or stop from the tasks modal.

Turn on **Computer Use** (`/computer` and `/setup`) to let Gatita inspect your screen, click, type, and scroll behind an approval gate. While Computer Use is active, a non-intrusive screen overlay shows what she is doing and cancels immediately when you press `Esc`. Computer Use piggybacks on any active paid model pass at `0` extra Creds.

### 5. Screenshots, MCP servers, `@skills`, themes, and timeout control

- **Visual debugging:** paste screenshots straight into the composer (`Ctrl+V` / `Cmd+V`) or attach multiple images in one conversation.
- **MCP servers:** open `/mcp` to scan `localhost` for running MCP servers, inspect connected tools, or add HTTP/stdio servers.
- **Skills and plugins:** drop a `SKILL.md` in `~/.gatita-studio/skills/<name>/` or `<project>/.gatita/skills/<name>/`, then reference `@<name>` in any prompt.
- **Four built-in themes:** switch between `dark`, `paper`, `midnight`, and `ember` from Settings, the Command Palette, or `/theme`.
- **Configurable timeout:** pick `60s`, `180s` (default), `240s`, or `unlimited` via `/timeout` or the top bar when running long reasoning passes.

---

## Models, Creds & Plans

Switch models anytime with `Ctrl+M` / `Cmd+M`, `/model`, or the model button in the top bar.

![Model Picker showing all six models, 1-hour pass costs, and active countdowns](./assets/screenshots/models.png)

| Model | Pass Cost (1 hour) | Best for | Tools | Vision | Reasoning | Context |
| --- | --- | --- | --- | --- | --- | --- |
| `gatita-light` *(default)* | **Free (`0`)** | Quick, small tasks; always unlocked even at `0` Creds | Yes | Yes | `off` / `low` / `max` | 2M |
| `gatita-aura` | **1 Cred / hr** | Fast edits, frontend, networking, and MCP tool use | Yes | Yes | `off` / `low` / `max` | 2M |
| `gatita-valor` | **2 Creds / hr** | Automated coding tasks and tool-heavy refactors | Yes | Yes | `off` | 2M |
| `gatita-genesis` | **5 Creds / hr** | Broad reasoning, architecture, and long-context writing | Yes | Yes | `off` / `low` / `max` | 2M |
| `kimi-k3.1-pro` | **8 Creds / hr** | Intensive multi-file coding and deep reasoning | Yes | Yes | `off` / `low` / `max` | 1M |
| `gatita-orion` | **10 Creds / hr** | Frontend design, creativity, and complex reasoning | Yes | Yes | `off` / `low` / `max` | 2M |

### Tier grants & balance cap

| Plan | Price | Monthly Creds | Daily UTC Claim | Reasoning Levels |
| --- | --- | --- | --- | --- |
| **Free** | Free | `0` | `+5` / day | Off |
| **Gatita Plus** | `$1.99 / mo` | `+400` / mo | `+15` / day | `off` / `low` / `max` |
| **Gatita Pro** | `$2.99 / mo` | `+1,000` / mo | `+30` / day | `off` / `low` / `max` |

- New Gatita accounts start with **50 free Creds**.
- Every paid pass unlocks unlimited messages on that model for **1 hour (`3600s`)**.
- Balances cap at **5,000 Creds** to keep usage fair across accounts.
- If an inline auto-unlock fails upstream before any tokens emit, the pass Creds are refunded automatically.

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+P` / `Cmd+P` | Open Quick Actions Palette |
| `Ctrl+N` / `Cmd+N` | Start a new chat tab |
| `Ctrl+M` / `Cmd+M` | Open Model Picker & Pass Manager |
| `Ctrl+,` / `Cmd+,` | Open Settings |
| `Ctrl+B` / `Cmd+B` | Toggle sidebar |
| `Shift+Tab` | Toggle Plan / Build mode |
| `Enter` | Send prompt |
| `Shift+Enter` | Insert a new line in the composer |
| `Esc` | Close modal, dismiss menu, stop active turn, or cancel Computer Use |
| `Ctrl+Cmd+F` *(macOS)* | Toggle native fullscreen |

---

## Slash Commands

- **Navigation & chats:** `/new` (`/n`), `/rename`, `/delete`, `/folders`, `/folder <name>`, `/cwd`, `/palette` (`/cmd`)
- **Creds & models:** `/model` (`/m`), `/creds` (`/usage`), `/claim`, `/reasoning off|low|max` (`/think`), `/thinking`, `/login` (`/account`), `/logout`
- **Workflow & context:** `/plan` (`/p`), `/build` (`/b`), `/goal <task>`, `/compact`, `/clear`, `/init`, `/copy`
- **Tools & preferences:** `/theme dark|paper|midnight|ember`, `/timeout 60s|180s|240s|unlimited`, `/sound`, `/permissions`, `/computer`, `/setup`, `/mcp`, `/skills`, `/plugins`, `/details`, `/settings`
- **Maintenance:** `/update`, `/version` (`/v`), `/help` (`/?`)

---

## Running from Source & Building Native Installers

### Zero-build local launch (all platforms)

Requires **Node.js 24+**. From the `desktop/` directory:

```sh
npm start          # starts local bridge and opens a standalone app window
npm run server     # starts local bridge only and prints http://127.0.0.1:<port>
```

Or run the self-contained bundled backend directly:

```sh
node ./src-tauri/resources/backend.mjs
```

### Re-bundling the Desktop backend

When developing inside the full `gatita-studio` workspace, re-bundle `launcher.js`, `server.js`, `src/cli/*`, `ui/`, and the OS Computer Use helpers into `src-tauri/resources/` before building native installers:

```sh
node scripts/bundle-backend.mjs
```

### Compiling native Tauri v2 binaries

1. Install [Rust](https://rustup.rs/) and the Tauri v2 CLI:
   ```sh
   cargo install tauri-cli
   ```
2. On **Ubuntu / Debian Linux**, install the WebKitGTK 4.1 build dependencies:
   ```sh
   sudo apt-get update
   sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
     libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
   ```
3. Generate native icons from `ui/logo.png`:
   ```sh
   cargo tauri icon ui/logo.png
   ```
4. Build installers for your OS (`.exe`/`.msi` on Windows, `.dmg` on macOS, `.AppImage`/`.deb` on Linux):
   ```sh
   NO_STRIP=true cargo tauri build
   ```
   Output bundles land in `src-tauri/target/release/bundle/`.

### Automated releases & optional self-signing

Pushing a version tag (`v*`, such as `v1.4.0`) triggers [`.github/workflows/build.yml`](.github/workflows/build.yml), which builds and drafts GitHub Release assets for Windows (`x64`), macOS (`arm64` and `x64`), and Linux (`x86_64` `.AppImage` and `.deb`).

For local self-signing:

- **Windows:** `powershell -File scripts/sign-windows.ps1 -TargetPath <path-to-exe-or-msi>`
- **macOS:** `./scripts/sign-macos.sh <path-to-.app-or-.dmg>`
- **Linux:** `.AppImage` and `.deb` packages run directly without OS code signing.

---

## Local Data, Security & Environment Variables

- **Shared local state:** All chats, folders, tasks, preferences, and extensions live in `~/.gatita-studio` (`studio.db`, `config.json`, `auth.json`, `skills/`, `plugins/`, `mcp.json`). Both the CLI and Desktop app read and write the same folder.
- **Local bridge security:** The desktop backend binds strictly to `127.0.0.1` on an ephemeral port and requires a per-launch random `x-gatita-desktop-token` header on every local API request.
- **Fixed API host:** Model and account traffic goes exclusively to `https://api.gatita.tech/studio`.
- **Environment variables:**
  - `GATITA_NODE_BIN=/path/to/node`: override which Node 24+ binary the native Tauri wrapper spawns.
  - `GATITA_STUDIO_HOME=/custom/path`: store local chats, auth, and config in a different directory.
  - `GATITA_STUDIO_TOKEN=...`: authenticate using a token instead of `~/.gatita-studio/auth.json`.
  - `WEBKIT_DISABLE_DMABUF_RENDERER=1`: set automatically on Linux by the app to prevent WebKitGTK 4.1 EGL/Wayland crashes (can be explicitly overridden in your environment).
  - `GATITA_OVERLAY_DEBUG=1`: write Computer Use overlay diagnostics to `gatita-overlay-debug.log` in your OS temp folder.

---

## Troubleshooting

- **`426` Update required:** Your desktop app is older than the minimum server version. Click **Download Update** in the prompt (or visit [gatita.tech/studio](https://gatita.tech/studio)) to install the latest release.
- **`401` Unauthorized:** Your saved session expired. Open `/login` (or click the account icon) and sign in again.
- **`402` Pass required / Insufficient Creds:** Paid models need an active 1-hour pass. Click **Unlock** in the Model Picker, claim your daily UTC Creds (`/claim`), or switch to `gatita-light` (always free).
- **App fails to open on Linux:**
  - Make sure **Node.js 24+** is installed (`node -v`). If installed in a custom path, launch with `GATITA_NODE_BIN=/path/to/node gatita-studio`.
  - Check `/tmp/gatita-studio-desktop.log` for the exact startup error.
  - On Linux Computer Use, install `maim` / `scrot` + `xdotool` (X11) or `grim` + `ydotool` (Wayland) and verify in `/setup`.
- **macOS Computer Use permissions:** Open `/setup` inside the app to check and grant **Screen Recording** and **Accessibility** permissions in System Settings.
- **MCP server will not connect:** Open `/mcp` to inspect the exact server error or run localhost discovery.
