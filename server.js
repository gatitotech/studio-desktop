import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  loadConfig,
  saveConfig,
  CHAT_TIMEOUT_OPTIONS,
  normalizeChatTimeoutSec,
  formatChatTimeout,
  chatTimeoutMsFromConfig,
} from '../src/cli/config.js';
import { authToken, clearStoredAuth, readAuthFile, saveStoredAuth } from '../src/cli/authStore.js';
import { createApiClient, ApiError } from '../src/cli/api.js';
import { openLocalStore } from '../src/cli/store.js';
import { runAgent, compactConversation, computeContextMetrics } from '../src/cli/agent.js';
import { createToolRegistry } from '../src/tools/index.js';
import { loadSkills } from '../src/skills/index.js';
import { loadPlugins } from '../src/plugins/index.js';
import { createMcpManager, loadMcpConfig } from '../src/mcp/index.js';
import { discoverMcpServers } from '../src/mcp/discover.js';
import { createComputerController, createComputerAgentManager } from '../src/computer/index.js';
import { createTaskManager } from '../src/cli/tasks.js';
import { writeClipboard, readClipboard } from '../src/cli/clipboard.js';
import { openExternalUrl } from '../src/cli/openUrl.js';
import {
  checkForUpdate,
  downloadUpdate,
  installTarball,
  compareVersions,
  formatUpdateNotice,
} from '../src/cli/update.js';
import { PALETTES, THEME_NAMES, THEME_LABELS, GLYPHS } from '../src/cli/theme.js';
import { CLIENT_VERSION, USER_AGENT } from '../src/shared/protocol.js';
import { basenameForDisplay, randomId } from '../src/shared/util.js';

const DESKTOP_VERSION = CLIENT_VERSION;
const DESKTOP_RELEASE_API = 'https://api.github.com/repos/gatitotech/studio-desktop/releases/latest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(__dirname, 'ui');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

function readJsonBody(req, maxBytes = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks, size).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function resolveDefaultCwd(initialCwd) {
  if (initialCwd) {
    try {
      if (fs.statSync(initialCwd).isDirectory()) return path.resolve(initialCwd);
    } catch {
      // Fall through.
    }
  }
  return process.cwd();
}

function projectAgentsTemplate(cwd) {
  const name = basenameForDisplay(cwd) || 'project';
  let packageInfo = null;
  try {
    packageInfo = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  } catch {
    packageInfo = null;
  }
  const scripts = packageInfo?.scripts && typeof packageInfo.scripts === 'object' ? packageInfo.scripts : {};
  const lines = [
    '# AGENTS.md',
    '',
    `Notes for Gatita Studio while working in ${name}.`,
    '',
    '## Project',
    `- Path: ${cwd}`,
    `- Name: ${packageInfo?.name || name}`,
  ];
  if (packageInfo?.description) lines.push(`- Summary: ${packageInfo.description}`);
  lines.push('', '## Commands');
  if (Object.keys(scripts).length) {
    for (const [key, value] of Object.entries(scripts)) {
      lines.push(`- ${key}: \`${value}\``);
    }
  } else {
    lines.push('- install: (fill in)', '- test: (fill in)', '- build: (fill in)');
  }
  lines.push(
    '',
    '## Conventions',
    '- Read files before editing them.',
    '- Match the existing style and structure.',
    '- Run the tests before claiming a change works.',
    '- Keep changes focused; do not rewrite unrelated code.',
    '',
  );
  return lines.join('\n');
}

function pickPlatformReleaseAsset(assets, platform = process.platform) {
  const list = Array.isArray(assets) ? assets : [];
  const urls = list.map((a) => ({ name: String(a?.name || ''), url: String(a?.browser_download_url || '') })).filter((a) => a.url);
  if (platform === 'win32') {
    return urls.find((a) => /-setup\.exe$/i.test(a.name) || /\.exe$/i.test(a.name))
      || urls.find((a) => /\.msi$/i.test(a.name))
      || null;
  }
  if (platform === 'darwin') {
    const arch = process.arch === 'arm64' ? /aarch64|arm64/i : /x64|x86_64/i;
    return urls.find((a) => /\.dmg$/i.test(a.name) && arch.test(a.name))
      || urls.find((a) => /\.dmg$/i.test(a.name))
      || null;
  }
  return urls.find((a) => /\.AppImage$/i.test(a.name))
    || urls.find((a) => /\.deb$/i.test(a.name))
    || null;
}

async function checkDesktopReleaseUpdate() {
  try {
    const response = await fetch(DESKTOP_RELEASE_API, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return { available: false, latestVersion: null, error: `GitHub returned ${response.status}` };
    const release = await response.json();
    const tag = String(release?.tag_name || '').trim().replace(/^v/i, '');
    if (!tag) return { available: false, latestVersion: null };
    const available = compareVersions(tag, DESKTOP_VERSION) > 0;
    const asset = pickPlatformReleaseAsset(release?.assets);
    return {
      available,
      latestVersion: tag,
      releaseUrl: String(release?.html_url || 'https://github.com/gatitotech/studio-desktop/releases'),
      downloadUrl: asset?.url || String(release?.html_url || ''),
      assetName: asset?.name || '',
      notes: String(release?.body || '').slice(0, 2000),
    };
  } catch (error) {
    return { available: false, latestVersion: null, error: String(error?.message || error) };
  }
}

function serializeMcp(mcp) {
  const servers = [...mcp.clients.entries()].map(([name, c]) => ({
    name,
    tools: (Array.isArray(c.tools) ? c.tools : []).map((t) => ({
      name: t.name,
      description: t.description || '',
    })),
  }));
  return {
    servers,
    errors: Array.isArray(mcp.errors) ? mcp.errors : [],
  };
}

function serializePlugins(pluginsData) {
  const list = Array.isArray(pluginsData?.plugins)
    ? pluginsData.plugins
    : Array.isArray(pluginsData) ? pluginsData : [];
  const commands = Array.isArray(pluginsData?.commands) ? pluginsData.commands : [];
  const tools = Array.isArray(pluginsData?.tools) ? pluginsData.tools : [];
  return list.map((p) => ({
    name: p.name,
    version: p.version || '',
    commands: commands.filter((c) => c.plugin === p.name).map((c) => ({ name: c.name, description: c.description || '' })),
    tools: tools.filter((t) => t.plugin === p.name).map((t) => ({ name: t.name, description: t.description || '' })),
  }));
}

function serializeTasks(tasks) {
  return tasks.list().map((t) => ({
    id: t.id,
    name: t.name,
    summary: t.summary || '',
    status: t.status,
    startedAt: t.startedAt,
    finishedAt: t.finishedAt || null,
  }));
}

export async function createDesktopServer({
  port = 0,
  host = '127.0.0.1',
  cwd: initialCwd,
  dbPath,
  client: initialClient,
  onShutdown,
} = {}) {
  const sessionToken = crypto.randomBytes(24).toString('hex');
  const config = loadConfig();
  const store = openLocalStore(dbPath || config.paths.db);

  let cwd = resolveDefaultCwd(initialCwd);
  let client = initialClient || createApiClient({
    serverUrl: config.serverUrl,
    token: authToken(config.serverUrl),
    clientType: 'desktop',
    chatTimeoutMs: chatTimeoutMsFromConfig(config),
  });
  let me = null;
  let models = [];
  let defaultModel = config.defaultModel || 'gatita-light';
  let online = false;
  let skills = loadSkills({ cwd });
  let plugins = await loadPlugins({ cwd, config });
  const mcp = createMcpManager({ cwd, config });
  loadMcpConfig({ cwd, config });
  const computer = createComputerController({
    config,
    onActivity: (event) => broadcast('computer_activity', event),
  });
  const computerAgent = createComputerAgentManager({
    computer,
    config,
    getApi: () => client,
  });
  const tasks = createTaskManager();

  // Active agent state
  let closed = false;
  let running = false;
  let activeAbort = null;
  let activeChatId = null;
  let activeRunStartedAt = 0;
  let activeGoal = '';
  let pendingPlan = null;
  let steeringQueue = [];
  const pendingApprovals = new Map();
  const activeQuestions = new Map();
  const sseClients = new Set();

  function broadcast(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  // Connect configured MCP servers asynchronously so startup never blocks
  mcp.connectAll()
    .then(() => broadcast('mcp_updated', serializeMcp(mcp)))
    .catch(() => {});

  async function refreshSession() {
    const token = initialClient ? client.token : authToken(config.serverUrl);
    if (!initialClient) client.setToken(token);
    client.setChatTimeoutMs?.(chatTimeoutMsFromConfig(config));
    if (!token) {
      me = null;
      models = [];
      online = false;
      return;
    }
    try {
      const [meRes, modelsRes] = await Promise.all([
        client.me({ timeoutMs: 12_000 }),
        client.models({ timeoutMs: 12_000 }),
      ]);
      me = meRes;
      models = Array.isArray(modelsRes?.data) ? modelsRes.data : [];
      if (modelsRes?.defaultModel) defaultModel = modelsRes.defaultModel;
      online = true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        clearStoredAuth(config.serverUrl);
        client.setToken('');
        me = null;
        models = [];
      }
      online = false;
    }
  }

  await refreshSession();

  // Ensure there is at least one chat ready
  let chats = store.listChats({ limit: 80 });
  if (!chats.length) {
    const created = store.createChat({
      title: 'New chat',
      model: config.defaultModel || defaultModel,
      reasoning: config.reasoning || 'off',
      cwd,
    });
    chats = [created];
  }
  activeChatId = (config.lastChatId && store.getChat(config.lastChatId))
    ? config.lastChatId
    : chats[0].id;

  function activeModelObj(chat) {
    const id = chat?.model || config.defaultModel || defaultModel;
    return models.find((m) => m.id === id) || models[0] || {
      id,
      name: id,
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
      reasoningLevels: ['off', 'low', 'max'],
      supportsVision: true,
    };
  }

  function buildBootstrap(chatId = activeChatId) {
    const allFolders = store.listFolders();
    const allChats = store.listChats({ limit: 100 });
    const chat = store.getChat(chatId) || allChats[0] || null;
    const messages = chat ? store.listMessages(chat.id) : [];
    const todos = chat ? store.listTodos(chat.id) : [];
    const model = activeModelObj(chat);
    const context = computeContextMetrics({ history: messages, model });
    const savedEmail = readAuthFile().servers?.[String(config.serverUrl)]?.email || '';

    return {
      authenticated: Boolean(me && client.token),
      online,
      savedEmail,
      version: DESKTOP_VERSION,
      cliVersion: CLIENT_VERSION,
      platform: process.platform,
      cwd,
      homeDir: os.homedir(),
      running,
      activeRunStartedAt,
      activeGoal,
      computerAvailable: Boolean(computer.available),
      pendingPlan,
      steeringCount: steeringQueue.length,
      config: {
        ...config,
        paths: undefined,
        chatTimeoutLabel: formatChatTimeout(config.chatTimeoutSec),
      },
      me,
      models,
      defaultModel,
      folders: allFolders,
      chats: allChats,
      activeChatId: chat?.id || null,
      messages,
      todos,
      context,
      skills: (Array.isArray(skills) ? skills : []).map((s) => ({
        name: s.name,
        description: s.description || '',
        source: s.source || '',
        path: s.path || '',
        content: s.content || '',
      })),
      plugins: serializePlugins(plugins),
      mcp: serializeMcp(mcp),
      tasks: serializeTasks(tasks),
      palettes: PALETTES,
      themeNames: THEME_NAMES,
      themeLabels: THEME_LABELS,
      glyphs: GLYPHS,
      timeoutOptions: CHAT_TIMEOUT_OPTIONS.map((sec) => ({
        sec,
        label: formatChatTimeout(sec),
      })),
    };
  }

  function checkAuth(req) {
    // Allow static UI files and SSE/API with session token
    const token = req.headers['x-gatita-desktop-token'];
    if (token === sessionToken) return true;
    const url = new URL(req.url, `http://${host}`);
    if (url.searchParams.get('token') === sessionToken) return true;
    return false;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${host}`);
    const pathname = url.pathname;

    // Static UI assets
    if (req.method === 'GET' && !pathname.startsWith('/api/')) {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const safePath = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
      const filePath = path.join(UI_DIR, safePath);
      if (!filePath.startsWith(UI_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      try {
        const ext = path.extname(filePath).toLowerCase();
        let body = fs.readFileSync(filePath);
        if (rel === 'index.html') {
          // Inject the per-launch session token into the HTML page securely.
          const html = body.toString('utf8').replaceAll('__GATITA_TOKEN_VALUE__', sessionToken);
          body = Buffer.from(html, 'utf8');
        }
        res.writeHead(200, {
          'content-type': MIME_TYPES[ext] || 'application/octet-stream',
          'cache-control': 'no-store',
          'content-length': body.length,
        });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
      return;
    }

    // API routes require session token
    if (!checkAuth(req)) {
      sendJson(res, 401, { error: 'Unauthorized desktop session.' });
      return;
    }

    try {
      // SSE event stream
      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
        sseClients.add(res);
        const keepAlive = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(keepAlive);
            sseClients.delete(res);
          }
        }, 25_000);
        req.on('close', () => {
          clearInterval(keepAlive);
          sseClients.delete(res);
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/bootstrap') {
        const requestedChat = url.searchParams.get('chatId') || activeChatId;
        sendJson(res, 200, buildBootstrap(requestedChat));
        return;
      }

      if (req.method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const mode = body.mode === 'token' ? 'token' : 'credentials';
        const nextClient = createApiClient({
          serverUrl: config.serverUrl,
          token: mode === 'token' ? String(body.token || '').trim() : '',
          clientType: 'desktop',
          chatTimeoutMs: chatTimeoutMsFromConfig(config),
        });
        let payload;
        if (mode === 'token') {
          const tokenValue = String(body.token || '').trim();
          if (!tokenValue) return sendJson(res, 400, { error: 'API key is required.' });
          const meData = await nextClient.me({ timeoutMs: 15_000 });
          payload = { ...meData, token: tokenValue, expiresAt: null };
          saveStoredAuth(config.serverUrl, {
            token: tokenValue,
            expiresAt: null,
            email: meData?.user?.email || '',
            displayName: meData?.user?.displayName || '',
            plan: meData?.plan?.id || meData?.user?.plan || 'free',
          });
        } else {
          const email = String(body.email || '').trim();
          const password = String(body.password || '');
          if (!email || !password) return sendJson(res, 400, { error: 'Email and password are required.' });
          payload = await nextClient.login(email, password);
          saveStoredAuth(config.serverUrl, {
            token: payload.token,
            expiresAt: payload.expiresAt,
            email: payload.user?.email || email,
            displayName: payload.user?.displayName || '',
            plan: payload.plan?.id || payload.user?.plan || 'free',
          });
        }
        client = nextClient;
        await refreshSession();
        broadcast('state_change', { reason: 'login' });
        sendJson(res, 200, buildBootstrap(activeChatId));
        return;
      }

      if (req.method === 'POST' && pathname === '/api/auth/logout') {
        try {
          if (client.token) await client.logout({ timeoutMs: 5000 });
        } catch {
          // Best-effort server logout.
        }
        clearStoredAuth(config.serverUrl);
        client.setToken('');
        me = null;
        models = [];
        online = false;
        broadcast('state_change', { reason: 'logout' });
        sendJson(res, 200, buildBootstrap(activeChatId));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/usage') {
        if (!client.token) return sendJson(res, 401, { error: 'Not signed in.' });
        const [meData, usageData, credsData] = await Promise.all([
          client.me({ timeoutMs: 12_000 }),
          client.usage(30, { timeoutMs: 12_000 }).catch(() => null),
          client.creds({ timeoutMs: 12_000 }).catch(() => null),
        ]);
        me = meData;
        sendJson(res, 200, { me: meData, usage: usageData, creds: credsData || meData?.creds || null });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/creds') {
        if (!client.token) return sendJson(res, 401, { error: 'Not signed in.' });
        const credsData = await client.creds({ timeoutMs: 12_000 });
        await refreshSession();
        sendJson(res, 200, { creds: credsData, me, models });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/passes/unlock') {
        if (!client.token) return sendJson(res, 401, { error: 'Not signed in.' });
        const body = await readJsonBody(req);
        const modelId = String(body.modelId || body.model || '').trim();
        if (!modelId) return sendJson(res, 400, { error: 'modelId is required.' });
        try {
          const unlocked = await client.unlockPass(modelId, { timeoutMs: 15_000 });
          await refreshSession();
          broadcast('state_change', { reason: 'pass_unlocked', modelId });
          sendJson(res, 200, { ...unlocked, me, models });
        } catch (err) {
          sendJson(res, err.status || 400, {
            error: err.message || 'Could not unlock model pass.',
            code: err.code || 'unlock_failed',
            details: err.details || null,
          });
        }
        return;
      }

      if (req.method === 'POST' && pathname === '/api/creds/daily-claim') {
        if (!client.token) return sendJson(res, 401, { error: 'Not signed in.' });
        try {
          const claimed = await client.claimDailyCreds({ timeoutMs: 15_000 });
          await refreshSession();
          broadcast('state_change', { reason: 'daily_claimed' });
          sendJson(res, 200, { ...claimed, me, models });
        } catch (err) {
          sendJson(res, err.status || 400, {
            error: err.message || 'Could not claim daily Creds.',
            code: err.code || 'daily_claim_failed',
            details: err.details || null,
          });
        }
        return;
      }

      if (req.method === 'PATCH' && pathname === '/api/config') {
        const patch = await readJsonBody(req);
        if (typeof patch.computerUse === 'boolean') {
          if (patch.computerUse && !computer.available) {
            return sendJson(res, 400, { error: 'Computer use is not available on this platform (helper missing).' });
          }
          config.computerUse = patch.computerUse;
          computer.enabled = patch.computerUse;
        }
        if (patch.theme && THEME_NAMES.includes(patch.theme)) config.theme = patch.theme;
        if (typeof patch.animations === 'boolean') config.animations = patch.animations;
        if (typeof patch.sounds === 'boolean') config.sounds = patch.sounds;
        if (typeof patch.showReasoning === 'boolean') config.showReasoning = patch.showReasoning;
        if (typeof patch.showWork === 'boolean') config.showWork = patch.showWork;
        if (patch.mode === 'plan' || patch.mode === 'build') config.mode = patch.mode;
        if (patch.defaultModel) config.defaultModel = String(patch.defaultModel);
        if (typeof patch.autoUnlockModels === 'boolean') config.autoUnlockModels = patch.autoUnlockModels;
        if (patch.reasoning) config.reasoning = String(patch.reasoning);
        if (patch.chatTimeoutSec !== undefined) {
          config.chatTimeoutSec = normalizeChatTimeoutSec(patch.chatTimeoutSec);
          client.setChatTimeoutMs(chatTimeoutMsFromConfig(config));
        }
        if (patch.autoApprove && typeof patch.autoApprove === 'object') {
          config.autoApprove = { ...config.autoApprove, ...patch.autoApprove };
        }
        saveConfig(config);
        sendJson(res, 200, {
          config: {
            ...config,
            paths: undefined,
            chatTimeoutLabel: formatChatTimeout(config.chatTimeoutSec),
          },
          computerAvailable: Boolean(computer.available),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/cwd') {
        const body = await readJsonBody(req);
        const nextDir = path.resolve(String(body.cwd || '').trim());
        if (!fs.existsSync(nextDir) || !fs.statSync(nextDir).isDirectory()) {
          return sendJson(res, 400, { error: `Directory not found: ${nextDir}` });
        }
        cwd = nextDir;
        skills = loadSkills({ cwd });
        plugins = await loadPlugins({ cwd, config });
        if (activeChatId) store.updateChat(activeChatId, { cwd });
        sendJson(res, 200, {
          cwd,
          skills: (Array.isArray(skills) ? skills : []).map((s) => ({
            name: s.name,
            description: s.description || '',
            source: s.source || '',
            path: s.path || '',
            content: s.content || '',
          })),
          plugins: serializePlugins(plugins),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/chats') {
        const body = await readJsonBody(req);
        const chat = store.createChat({
          folderId: body.folderId || null,
          title: body.title || 'New chat',
          model: body.model || config.defaultModel || defaultModel,
          reasoning: body.reasoning || config.reasoning || 'off',
          cwd: body.cwd || cwd,
        });
        activeChatId = chat.id;
        config.lastChatId = chat.id;
        saveConfig(config);
        sendJson(res, 200, { chat, bootstrap: buildBootstrap(chat.id) });
        return;
      }

      const chatMatch = pathname.match(/^\/api\/chats\/([^/]+)(?:\/(messages|compact|clear))?$/);
      if (chatMatch) {
        const id = decodeURIComponent(chatMatch[1]);
        const sub = chatMatch[2] || '';
        const chat = store.getChat(id);
        if (!chat) return sendJson(res, 404, { error: 'Chat not found.' });

        if (req.method === 'GET' && sub === 'messages') {
          activeChatId = chat.id;
          config.lastChatId = chat.id;
          saveConfig(config);
          sendJson(res, 200, buildBootstrap(chat.id));
          return;
        }
        if (req.method === 'PATCH' && !sub) {
          const body = await readJsonBody(req);
          if (body.title !== undefined) store.renameChat(chat.id, body.title);
          store.updateChat(chat.id, body);
          sendJson(res, 200, { chat: store.getChat(chat.id), chats: store.listChats({ limit: 100 }) });
          return;
        }
        if (req.method === 'DELETE' && !sub) {
          store.deleteChat(chat.id);
          const remaining = store.listChats({ limit: 100 });
          if (!remaining.length) {
            const fresh = store.createChat({ title: 'New chat', model: config.defaultModel || defaultModel, reasoning: config.reasoning || 'off', cwd });
            activeChatId = fresh.id;
          } else if (activeChatId === chat.id) {
            activeChatId = remaining[0].id;
          }
          sendJson(res, 200, buildBootstrap(activeChatId));
          return;
        }
        if (req.method === 'POST' && sub === 'clear') {
          store.deleteMessages(chat.id);
          sendJson(res, 200, buildBootstrap(chat.id));
          return;
        }
        if (req.method === 'POST' && sub === 'compact') {
          if (!client.token) return sendJson(res, 401, { error: 'Not signed in.' });
          const model = activeModelObj(chat);
          await compactConversation({
            api: client,
            store,
            chat,
            cwd: chat.cwd || cwd,
            model,
            plan: me?.plan?.id || 'free',
          });
          sendJson(res, 200, buildBootstrap(chat.id));
          return;
        }
      }

      if (req.method === 'POST' && pathname === '/api/folders') {
        const body = await readJsonBody(req);
        const folder = store.createFolder({ name: body.name || 'Folder', folderPath: body.path || '' });
        sendJson(res, 200, { folder, folders: store.listFolders() });
        return;
      }

      const folderMatch = pathname.match(/^\/api\/folders\/([^/]+)$/);
      if (folderMatch) {
        const id = decodeURIComponent(folderMatch[1]);
        if (req.method === 'DELETE') {
          store.deleteFolder(id);
          sendJson(res, 200, { folders: store.listFolders(), chats: store.listChats({ limit: 100 }) });
          return;
        }
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          if (body.name) store.renameFolder(id, body.name);
          sendJson(res, 200, { folders: store.listFolders() });
          return;
        }
      }

      if (req.method === 'POST' && pathname === '/api/clipboard/copy') {
        const body = await readJsonBody(req);
        await writeClipboard(String(body.text ?? ''), { osc52: false });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/clipboard/read') {
        const text = await readClipboard();
        sendJson(res, 200, { text });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/open-url') {
        const body = await readJsonBody(req);
        const target = String(body.url || '').trim();
        if (!/^https?:\/\//i.test(target)) {
          return sendJson(res, 400, { error: 'Only http(s) URLs are allowed.' });
        }
        await openExternalUrl(target);
        sendJson(res, 200, { ok: true });
        return;
      }

      // Updates (/update)
      if (req.method === 'GET' && pathname === '/api/update/check') {
        const [desktopUpdate, cliState, serverConfig] = await Promise.all([
          checkDesktopReleaseUpdate(),
          checkForUpdate({ force: true }).catch((error) => ({ error: String(error?.message || error) })),
          typeof client.getConfig === 'function' ? client.getConfig({ timeoutMs: 8_000 }).catch(() => null) : Promise.resolve(null),
        ]);
        const minDesktopVersion = serverConfig?.minDesktopVersion || serverConfig?.minClientVersion || null;
        const minClientVersion = serverConfig?.minClientVersion || cliState?.minVersion || null;
        const serverRequiresDesktop = Boolean(
          serverConfig?.updateRequired
          && minDesktopVersion
          && compareVersions(minDesktopVersion, DESKTOP_VERSION) > 0,
        );
        const serverRequiresCli = Boolean(
          serverConfig?.updateRequired
          && minClientVersion
          && compareVersions(minClientVersion, CLIENT_VERSION) > 0,
        );
        const enrichedDesktopUpdate = {
          ...desktopUpdate,
          available: Boolean(desktopUpdate?.available || serverRequiresDesktop),
          required: serverRequiresDesktop,
          minVersion: minDesktopVersion,
          latestVersion: desktopUpdate?.latestVersion || (serverRequiresDesktop ? minDesktopVersion : null),
          desktopUrl: serverConfig?.desktopUrl || desktopUpdate?.releaseUrl || 'https://gatita.tech/studio',
        };
        const cliNotice = formatUpdateNotice(cliState);
        const cliUpdate = {
          available: Boolean(cliNotice || serverRequiresCli),
          required: Boolean(cliNotice?.required || serverRequiresCli),
          minVersion: minClientVersion,
          latestVersion: cliState?.latestVersion || (serverRequiresCli ? minClientVersion : null),
          tarball: cliState?.tarball || null,
          sha256: cliState?.sha256 || null,
          size: cliNotice?.size || null,
          message: cliNotice?.message || null,
          error: cliState?.error || null,
        };
        sendJson(res, 200, {
          currentVersion: DESKTOP_VERSION,
          cliVersion: CLIENT_VERSION,
          required: Boolean(enrichedDesktopUpdate.required || cliUpdate.required),
          minVersion: minDesktopVersion || minClientVersion,
          desktopUrl: enrichedDesktopUpdate.desktopUrl,
          desktopUpdate: enrichedDesktopUpdate,
          cliUpdate,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/update/install') {
        const body = await readJsonBody(req);
        if (body.kind === 'desktop') {
          const url = String(body.url || '').trim();
          if (!/^https:\/\//i.test(url)) {
            return sendJson(res, 400, { error: 'A valid HTTPS download URL is required.' });
          }
          await openExternalUrl(url);
          sendJson(res, 200, { ok: true, opened: true });
          return;
        }
        const state = await checkForUpdate({ force: true });
        if (!state?.tarball) {
          return sendJson(res, 400, { error: state?.error || 'No CLI update tarball is available.' });
        }
        const buffer = await downloadUpdate({ tarballUrl: state.tarball });
        installTarball(buffer, { sha256: state.sha256 });
        sendJson(res, 200, { ok: true, installed: true, latestVersion: state.latestVersion });
        return;
      }

      // MCP Server Management (/mcp)
      if (req.method === 'GET' && pathname === '/api/mcp') {
        sendJson(res, 200, serializeMcp(mcp));
        return;
      }

      if (req.method === 'POST' && pathname === '/api/mcp/discover') {
        const discovered = await discoverMcpServers();
        sendJson(res, 200, { discovered });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/mcp/add') {
        const body = await readJsonBody(req);
        const name = String(body.name || '').trim();
        const scope = body.scope === 'project' ? 'project' : 'global';
        const entry = body.url
          ? { url: String(body.url).trim() }
          : {
            command: String(body.command || '').trim(),
            args: Array.isArray(body.args)
              ? body.args.map(String)
              : String(body.args || '').trim().split(/\s+/).filter(Boolean),
          };
        const added = await mcp.addServer(name, entry, { scope });
        const state = serializeMcp(mcp);
        broadcast('mcp_updated', state);
        sendJson(res, 200, { added, ...state });
        return;
      }

      const mcpDeleteMatch = pathname.match(/^\/api\/mcp\/([^/]+)$/);
      if (req.method === 'DELETE' && mcpDeleteMatch) {
        const name = decodeURIComponent(mcpDeleteMatch[1]);
        const removed = mcp.removeServer(name);
        const state = serializeMcp(mcp);
        broadcast('mcp_updated', state);
        sendJson(res, 200, { removed, ...state });
        return;
      }

      // Admin Creds Grants (/admin)
      if (req.method === 'POST' && pathname === '/api/admin/creds/grant') {
        if (!client.token) return sendJson(res, 401, { error: 'Not signed in.' });
        const body = await readJsonBody(req);
        const result = await client.adminGrantCreds(body, { timeoutMs: 20_000 });
        const freshMe = await client.me({ timeoutMs: 12_000 }).catch(() => me);
        me = freshMe;
        sendJson(res, 200, { result, me: freshMe });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/admin/creds/grants') {
        if (!client.token) return sendJson(res, 401, { error: 'Not signed in.' });
        const limit = Number(url.searchParams.get('limit')) || 30;
        const payload = await client.adminListCredGrants({ limit }, { timeoutMs: 12_000 });
        sendJson(res, 200, payload);
        return;
      }

      // Computer Use Permissions Setup (/setup, /computer)
      if (req.method === 'GET' && pathname === '/api/computer/permissions') {
        const status = await computer.checkPermissions();
        sendJson(res, 200, status);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/computer/permissions/request') {
        const body = await readJsonBody(req);
        const permission = String(body.permission || 'all');
        const status = await computer.requestPermissions(permission);
        sendJson(res, 200, status);
        return;
      }

      // Project AGENTS.md Init (/init)
      if (req.method === 'POST' && pathname === '/api/init') {
        const target = path.join(cwd, 'AGENTS.md');
        if (fs.existsSync(target)) {
          return sendJson(res, 409, { error: 'AGENTS.md already exists in this workspace.' });
        }
        fs.writeFileSync(target, projectAgentsTemplate(cwd), 'utf8');
        sendJson(res, 200, { ok: true, path: target });
        return;
      }

      // Background Tasks (/tasks)
      if (req.method === 'GET' && pathname === '/api/tasks') {
        sendJson(res, 200, { tasks: serializeTasks(tasks) });
        return;
      }

      const taskStopMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/stop$/);
      if (req.method === 'POST' && taskStopMatch) {
        const id = decodeURIComponent(taskStopMatch[1]);
        tasks.stop(id);
        sendJson(res, 200, { ok: true, tasks: serializeTasks(tasks) });
        return;
      }

      // Dismiss pending Plan approval card
      if (req.method === 'POST' && pathname === '/api/plan/dismiss') {
        pendingPlan = null;
        broadcast('plan_cleared', {});
        sendJson(res, 200, { ok: true });
        return;
      }

      // Mid-turn Steering (/api/chat/steer)
      if (req.method === 'POST' && pathname === '/api/chat/steer') {
        if (!running) return sendJson(res, 409, { error: 'No active turn to steer.' });
        const body = await readJsonBody(req);
        const text = String(body.text || '').trim();
        const images = Array.isArray(body.images) ? body.images : [];
        if (!text && !images.length) return sendJson(res, 400, { error: 'Steering message is empty.' });
        steeringQueue.push({ text, images });
        broadcast('steering_queued', { count: steeringQueue.length });
        sendJson(res, 200, { ok: true, count: steeringQueue.length });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/chat/stop') {
        if (activeAbort) {
          activeAbort.abort();
          activeAbort = null;
        }
        steeringQueue = [];
        for (const [, pending] of pendingApprovals) pending.resolve({ decision: 'deny' });
        pendingApprovals.clear();
        activeQuestions.clear();
        sendJson(res, 200, { ok: true });
        return;
      }

      const approvalMatch = pathname.match(/^\/api\/approval\/([^/]+)$/);
      if (req.method === 'POST' && approvalMatch) {
        const id = decodeURIComponent(approvalMatch[1]);
        const pending = pendingApprovals.get(id);
        if (!pending) return sendJson(res, 404, { error: 'Approval request expired.' });
        const body = await readJsonBody(req);
        const decision = body.decision === 'allow' || body.decision === 'always' ? body.decision : 'deny';
        if (decision === 'always' && pending.group) {
          config.autoApprove[pending.group] = true;
          saveConfig(config);
        }
        pendingApprovals.delete(id);
        pending.resolve({ decision });
        sendJson(res, 200, { ok: true });
        return;
      }

      const askMatch = pathname.match(/^\/api\/ask\/([^/]+)$/);
      if (req.method === 'POST' && askMatch) {
        const id = decodeURIComponent(askMatch[1]);
        const entry = activeQuestions.get(id);
        if (!entry) return sendJson(res, 404, { error: 'Question expired.' });
        const body = await readJsonBody(req);
        let results;
        if (Array.isArray(body.results)) {
          results = body.results;
        } else if (body.cancelled) {
          results = entry.questions.map((q) => ({ question: q.question, selectedLabels: [], other: '(cancelled)' }));
        } else {
          const answerText = String(body.answer || '').trim();
          results = entry.questions.map((q) => ({
            question: q.question,
            selectedLabels: answerText ? [answerText] : [],
            other: answerText,
            text: answerText,
          }));
        }
        entry.answered = true;
        entry.results = results;
        broadcast('ask_answered', { id });
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/chat/send') {
        if (!client.token) return sendJson(res, 401, { error: 'Please sign in first.' });
        if (running) return sendJson(res, 409, { error: 'Gatita is already responding. Stop first or wait.' });

        const body = await readJsonBody(req);
        const chatId = String(body.chatId || activeChatId);
        const chat = store.getChat(chatId);
        if (!chat) return sendJson(res, 404, { error: 'Chat not found.' });

        const text = String(body.text || '').trim();
        const images = Array.isArray(body.images) ? body.images : [];
        if (!text && !images.length) return sendJson(res, 400, { error: 'Message is empty.' });

        const model = activeModelObj(chat);
        const reasoning = String(body.reasoning || chat.reasoning || config.reasoning || 'off');
        const mode = body.mode === 'plan' ? 'plan' : (config.mode === 'plan' ? 'plan' : 'build');
        if (body.goal !== undefined) activeGoal = String(body.goal || '').trim();

        const effectiveAutoUnlock = Boolean(body.autoUnlock || config.autoUnlockModels);
        const passCost = Number(model?.passCost ?? 0);
        const activePass = model?.activePass && Number(model.activePass.unlockedUntil) > Date.now()
          ? model.activePass
          : (me?.creds?.passesByModel?.[model.id]?.unlockedUntil > Date.now()
            ? me.creds.passesByModel[model.id]
            : null);

        if (passCost > 0 && !activePass && !effectiveAutoUnlock) {
          const balance = Math.max(0, Math.trunc(Number(me?.creds?.balance ?? me?.user?.credsBalance ?? 0)));
          const canAfford = balance >= passCost;
          return sendJson(res, 402, {
            code: canAfford ? 'pass_required' : 'insufficient_creds',
            error: canAfford
              ? `Unlock ${model.name || model.id} for 1 hour (${passCost} ${passCost === 1 ? 'Cred' : 'Creds'}) to continue.`
              : `You need ${passCost} ${passCost === 1 ? 'Cred' : 'Creds'} to unlock ${model.name || model.id} for 1 hour (you have ${balance}).`,
            details: {
              modelId: model.id,
              modelName: model.name || model.id,
              cost: passCost,
              balance,
              required: passCost,
              canAfford,
              shortfall: Math.max(0, passCost - balance),
              durationSeconds: 3600,
            },
          });
        }

        // Auto-title new chats from first user prompt
        const existingMsgs = store.listMessages(chat.id);
        if (!existingMsgs.length && chat.title === 'New chat' && text) {
          store.renameChat(chat.id, text.replace(/\s+/g, ' ').slice(0, 60));
        }
        const freshChat = store.getChat(chat.id) || chat;

        // Persist the user message before invoking runAgent (matches src/cli/tui.js)
        const imageUrls = images
          .map((img) => (typeof img === 'string' ? img : img?.dataUrl))
          .filter((u) => typeof u === 'string' && u.startsWith('data:image/'));
        store.addMessage(freshChat.id, {
          role: 'user',
          content: text,
          meta: imageUrls.length ? { images: imageUrls } : null,
        });

        running = true;
        activeChatId = freshChat.id;
        activeRunStartedAt = Date.now();
        activeAbort = new AbortController();
        steeringQueue = [];
        pendingPlan = null;

        let goalObj = activeGoal ? { status: 'active', task: activeGoal } : null;
        const registry = createToolRegistry({
          cwd: freshChat.cwd || cwd,
          store,
          chatId: freshChat.id,
          config,
          skills,
          mcp,
          computer,
          computerAgent,
          taskManager: tasks,
          pluginTools: plugins?.tools || [],
          hooks: plugins?.hooks || [],
          askManager: {
            ask: async ({ questions = [], timeoutMs = 300_000 }) => {
              const id = randomId('ask');
              const expiresAt = Date.now() + (Number(timeoutMs) || 300_000);
              const entry = {
                id,
                chatId: freshChat.id,
                questions,
                answered: false,
                timedOut: false,
                expiresAt,
                results: [],
              };
              activeQuestions.set(id, entry);
              broadcast('ask_request', { id, chatId: freshChat.id, questions, expiresAt });
              return { questionId: id };
            },
            status: (id) => {
              const entry = activeQuestions.get(String(id || '').trim());
              if (!entry) return null;
              if (!entry.answered && Date.now() > entry.expiresAt) {
                entry.timedOut = true;
              }
              return entry;
            },
          },
          planManager: {
            submit: async ({ plan, questionsAsked = 0 }) => {
              pendingPlan = { plan, questionsAsked, chatId: freshChat.id };
              broadcast('plan_ready', pendingPlan);
            },
          },
          goalManager: {
            get: () => goalObj,
            complete: (summary) => {
              if (goalObj) goalObj = { ...goalObj, status: 'completed', summary };
              activeGoal = '';
              return goalObj;
            },
            block: (reason) => {
              if (goalObj) goalObj = { ...goalObj, status: 'blocked', reason };
              return goalObj;
            },
          },
          onTodos: (items) => {
            broadcast('todos', { chatId: freshChat.id, todos: items });
          },
        });

        broadcast('run_start', { chatId: freshChat.id, startedAt: activeRunStartedAt, model: model.id });
        sendJson(res, 202, { ok: true, chatId: freshChat.id });

        // Run the agent asynchronously and stream all events over SSE
        (async () => {
          try {
            const result = await runAgent({
              api: client,
              config,
              store,
              chat: freshChat,
              cwd: freshChat.cwd || cwd,
              model,
              plan: me?.plan?.id || 'free',
              reasoning,
              registry,
              mode,
              goal: goalObj,
              tasks,
              takeSteering: () => {
                const items = steeringQueue;
                steeringQueue = [];
                if (items.length) broadcast('steering_queued', { count: 0 });
                return items;
              },
              signal: activeAbort?.signal,
              approve: async (request) => {
                if (config.autoApprove?.[request.group]) return true;
                const id = randomId('apr');
                const decision = await new Promise((resolve) => {
                  pendingApprovals.set(id, { resolve, group: request.group });
                  broadcast('approval_request', {
                    id,
                    chatId: freshChat.id,
                    tool: request.tool,
                    group: request.group,
                    summary: request.summary,
                    args: request.args,
                  });
                });
                return decision.decision === 'allow' || decision.decision === 'always';
              },
              onEvent: (event) => {
                if (event.type === 'error') {
                  broadcast('error', {
                    chatId: freshChat.id,
                    code: event.error?.code || event.code || 'agent_error',
                    message: event.error?.message || event.message || 'Gatita could not answer.',
                    details: event.error?.details || null,
                  });
                  return;
                }
                if (event.type === 'tool_result') {
                  broadcast('tool_result', {
                    ...event,
                    chatId: freshChat.id,
                    images: Array.isArray(event.result?.images) ? event.result.images : [],
                  });
                  return;
                }
                broadcast(event.type, { ...event, chatId: freshChat.id });
              },
            });
            if (result?.error && !result?.aborted) {
              broadcast('error', {
                chatId: freshChat.id,
                code: result.error?.code || 'agent_error',
                message: result.error?.message || 'Gatita could not answer.',
              });
            }
          } catch (error) {
            broadcast('error', {
              chatId: freshChat.id,
              code: error?.code || 'agent_error',
              message: error?.message || 'Something went wrong.',
            });
          } finally {
            running = false;
            activeAbort = null;
            activeRunStartedAt = 0;
            steeringQueue = [];
            try {
              computer.setActive?.(false);
              broadcast('computer_activity', { type: 'active', active: false });
            } catch {
              // Ignore overlay cleanup errors.
            }
            // Refresh Creds, active passes, and models in background
            Promise.all([
              client.me({ timeoutMs: 8000 }),
              client.models({ timeoutMs: 8000 }).catch(() => null),
            ]).then(([fresh, freshModels]) => {
              if (closed) return;
              me = fresh;
              if (Array.isArray(freshModels?.data)) models = freshModels.data;
              broadcast('run_end', {
                chatId: freshChat.id,
                me: fresh,
                models,
                chats: store.listChats({ limit: 100 }),
                todos: store.listTodos(freshChat.id),
                pendingPlan,
              });
            }).catch(() => {
              if (closed) return;
              try {
                broadcast('run_end', {
                  chatId: freshChat.id,
                  chats: store.listChats({ limit: 100 }),
                  todos: store.listTodos(freshChat.id),
                  pendingPlan,
                });
              } catch {
                // Store may already be closed.
              }
            });
          }
        })();
        return;
      }

      if (req.method === 'POST' && pathname === '/api/shutdown') {
        sendJson(res, 200, { ok: true });
        if (typeof onShutdown === 'function') {
          setTimeout(() => onShutdown(), 150);
        }
        return;
      }

      sendJson(res, 404, { error: 'Unknown endpoint.' });
    } catch (error) {
      const status = error instanceof ApiError && error.status ? error.status : 500;
      sendJson(res, status, {
        error: error?.message || 'Internal server error.',
        code: error?.code || 'server_error',
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const url = `http://${host}:${actualPort}`;

  const close = () => {
    closed = true;
    running = false;
    try {
      activeAbort?.abort();
    } catch {
      // Ignore.
    }
    for (const [, pending] of pendingApprovals) {
      try { pending.resolve({ decision: 'deny' }); } catch { /* ignore */ }
    }
    pendingApprovals.clear();
    activeQuestions.clear();
    for (const name of [...mcp.clients.keys()]) {
      try {
        mcp.closeServer(name);
      } catch {
        // Ignore.
      }
    }
    for (const res of sseClients) {
      try {
        res.end();
      } catch {
        // Ignore.
      }
    }
    sseClients.clear();
    try {
      server.close();
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
    } catch {
      // Ignore.
    }
    try {
      store.close();
    } catch {
      // Ignore.
    }
  };

  return { server, url, port: actualPort, sessionToken, close };
}
