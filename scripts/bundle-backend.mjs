#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const resourcesDir = path.join(desktopDir, 'src-tauri', 'resources');
const outFile = path.join(resourcesDir, 'backend.mjs');
const uiSrc = path.join(desktopDir, 'ui');
const uiDest = path.join(resourcesDir, 'ui');

fs.mkdirSync(resourcesDir, { recursive: true });

// Bundle desktop/launcher.js + desktop/server.js + src/cli/* into one self-contained ESM file.
// Uses only Node 24 built-in modules (node:sqlite, node:http, etc.) at runtime.
await esbuild.build({
  entryPoints: [path.join(desktopDir, 'launcher.js')],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outfile: outFile,
  external: ['node:*'],
  banner: {
    js: '// Bundled Gatita Studio Desktop backend (Node >= 24)\n',
  },
});

// Copy desktop/ui/ right beside backend.mjs so path.join(__dirname, 'ui') resolves automatically.
fs.rmSync(uiDest, { recursive: true, force: true });
fs.cpSync(uiSrc, uiDest, { recursive: true });

// Copy Windows Computer Use helper right beside backend.mjs so
// new URL('./win-helper.ps1', import.meta.url) resolves inside the packaged Tauri app.
const winHelperSrc = path.resolve(desktopDir, '..', 'src', 'computer', 'win-helper.ps1');
const winHelperDest = path.join(resourcesDir, 'win-helper.ps1');
if (fs.existsSync(winHelperSrc)) {
  fs.copyFileSync(winHelperSrc, winHelperDest);
}

const sizeKb = Math.round(fs.statSync(outFile).size / 1024);
console.log(`Bundled ${outFile} (${sizeKb} KB) + ui/ + win-helper.ps1`);
