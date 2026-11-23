#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createDesktopServer } from './server.js';

function parseArgs(argv) {
  const opts = { noWindow: false, port: 0, cwd: process.cwd() };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-window' || arg === '--server-only') opts.noWindow = true;
    else if (arg === '--port' && argv[i + 1]) {
      opts.port = Number(argv[i + 1]) || 0;
      i += 1;
    } else if (arg === '--cwd' && argv[i + 1]) {
      opts.cwd = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  return opts;
}

function existingFile(candidates) {
  for (const file of candidates) {
    if (!file) continue;
    try {
      if (fs.existsSync(file)) return file;
    } catch {
      // Ignore.
    }
  }
  return null;
}

function findAppRuntime() {
  const platform = process.platform;
  if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || '';
    const bin = existingFile([
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.join(local, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    ]);
    return bin ? { kind: 'chromium-app', bin } : { kind: 'fallback', bin: 'cmd.exe' };
  }

  if (platform === 'darwin') {
    const bin = existingFile([
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ]);
    return bin ? { kind: 'chromium-app', bin } : { kind: 'open', bin: 'open' };
  }

  // Linux / BSD: check common standalone app-mode engines in PATH
  const linuxBins = [
    'microsoft-edge',
    'microsoft-edge-stable',
    'chromium',
    'chromium-browser',
    'google-chrome',
    'google-chrome-stable',
    'brave-browser',
    'vivaldi',
  ];
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const name of linuxBins) {
    for (const dir of pathDirs) {
      const full = path.join(dir, name);
      if (existingFile([full])) return { kind: 'chromium-app', bin: full };
    }
  }
  return { kind: 'xdg', bin: 'xdg-open' };
}

function appProfileDir() {
  const base = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'GatitaStudioDesktop')
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Caches', 'GatitaStudioDesktop')
      : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'gatita-studio-desktop');
  const dir = path.join(base, 'profile');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function openDesktopWindow(url, onExit) {
  const runtime = findAppRuntime();
  if (runtime.kind === 'chromium-app') {
    const profileDir = appProfileDir();
    // Low-RAM standalone app window flags (no tabs, no address bar, no extensions/sync bloat)
    const args = [
      `--app=${url}`,
      `--user-data-dir=${profileDir}`,
      '--window-size=1280,820',
      '--class=GatitaStudio',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--disable-translate',
      '--metrics-recording-only',
      '--mute-audio=false',
    ];
    const child = spawn(runtime.bin, args, {
      stdio: 'ignore',
      windowsHide: false,
    });
    child.on('exit', () => onExit());
    child.on('error', () => {
      // Fallback if launch fails
      openFallback(url);
    });
    return child;
  }

  openFallback(url);
  return null;
}

function openFallback(url) {
  if (process.platform === 'win32') {
    spawn('cmd.exe', ['/c', 'start', '', url], { stdio: 'ignore', windowsHide: true, detached: true }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { stdio: 'ignore', detached: true }).unref();
  } else {
    spawn('xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let shuttingDown = false;
  let desktop;

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    desktop?.close();
    process.exit(0);
  };

  desktop = await createDesktopServer({
    port: opts.port || Number(process.env.GATITA_DESKTOP_PORT) || 0,
    cwd: opts.cwd,
    onShutdown: shutdown,
  });

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  if (opts.noWindow) {
    // Machine-readable line for Tauri sidecar or dev workflows
    console.log(`GATITA_DESKTOP_URL=${desktop.url}`);
    return;
  }

  console.log(`Gatita Studio Desktop running at ${desktop.url}`);
  openDesktopWindow(desktop.url, shutdown);
}

main().catch((error) => {
  console.error(`Gatita Studio Desktop failed to start: ${error?.message || error}`);
  process.exit(1);
});
