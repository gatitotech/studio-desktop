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
import { createComputerController } from '../src/computer/index.js';
import { createTaskManager } from '../src/cli/tasks.js';
import { writeClipboard, readClipboard } from '../src/cli/clipboard.js';
import { openExternalUrl } from '../src/cli/openUrl.js';
import { PALETTES, THEME_NAMES, THEME_LABELS, GLYPHS } from '../src/cli/theme.js';
import { CLIENT_VERSION } from '../src/shared/protocol.js';
import { randomId } from '../src/shared/util.js';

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
    chatTimeoutMs: chatTimeoutMsFromConfig(config),
  });
  let me = null;
  let models = [];
  let defaultModel = config.defaultModel || 'gatita-fast';
  let online = false;
  let skills = loadSkills({ cwd });
  let plugins = await loadPlugins({ cwd, config });
  const mcp = createMcpManager({ cwd, config });
  loadMcpConfig({ cwd, config });
  const computer = createComputerController({ config });
  const tasks = createTaskManager();

  // Active agent state
  let running = false;
  let activeAbort = null;
  let activeChatId = null;
  let activeRunStartedAt = 0;
  let activeGoal = '';
  const pendingApprovals = new Map();
  const pendingAsks = new Map();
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
      version: '1.2.1',
      platform: process.platform,
      cwd,
      homeDir: os.homedir(),
      running,
      activeRunStartedAt,
      activeGoal,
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
      skills: (Array.isArray(skills) ? skills : []).map((s) => ({ name: s.name, description: s.description || '', source: s.source || '' })),
      plugins: (Array.isArray(plugins?.plugins) ? plugins.plugins : Array.isArray(plugins) ? plugins : []).map((p) => ({ name: p.name, version: p.version || '', commands: (p.commands || []).map((c) => c.name) })),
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
        const [meData, usageData] = await Promise.all([
          client.me({ timeoutMs: 12_000 }),
          client.usage(30, { timeoutMs: 12_000 }).catch(() => null),
        ]);
        me = meData;
        sendJson(res, 200, { me: meData, usage: usageData });
        return;
      }

      if (req.method === 'PATCH' && pathname === '/api/config') {
        const patch = await readJsonBody(req);
        if (patch.theme && THEME_NAMES.includes(patch.theme)) config.theme = patch.theme;
        if (typeof patch.animations === 'boolean') config.animations = patch.animations;
        if (typeof patch.sounds === 'boolean') config.sounds = patch.sounds;
        if (typeof patch.showReasoning === 'boolean') config.showReasoning = patch.showReasoning;
        if (typeof patch.showWork === 'boolean') config.showWork = patch.showWork;
        if (patch.mode === 'plan' || patch.mode === 'build') config.mode = patch.mode;
        if (patch.defaultModel) config.defaultModel = String(patch.defaultModel);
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
        sendJson(res, 200, { cwd, skills: skills.map((s) => ({ name: s.name, description: s.description || '' })) });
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

      if (req.method === 'POST' && pathname === '/api/chat/stop') {
        if (activeAbort) {
          activeAbort.abort();
          activeAbort = null;
        }
        for (const [, pending] of pendingApprovals) pending.resolve({ decision: 'deny' });
        pendingApprovals.clear();
        for (const [, pending] of pendingAsks) pending.resolve({ cancelled: true });
        pendingAsks.clear();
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
        const pending = pendingAsks.get(id);
        if (!pending) return sendJson(res, 404, { error: 'Question expired.' });
        const body = await readJsonBody(req);
        pendingAsks.delete(id);
        pending.resolve(body);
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

        let goalObj = activeGoal ? { status: 'active', task: activeGoal } : null;
        const registry = createToolRegistry({
          cwd: freshChat.cwd || cwd,
          store,
          chatId: freshChat.id,
          config,
          skills,
          mcp,
          computer,
          taskManager: tasks,
          pluginTools: plugins?.tools || [],
          hooks: plugins?.hooks || [],
          askManager: {
            ask: (askSpec) => new Promise((resolve) => {
              const id = randomId('ask');
              pendingAsks.set(id, { resolve });
              broadcast('ask_request', { id, chatId: freshChat.id, ...askSpec });
            }),
            status: () => ({ status: 'answered' }),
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
            // Refresh usage in background
            client.me({ timeoutMs: 8000 }).then((fresh) => {
              me = fresh;
              broadcast('run_end', { chatId: freshChat.id, me: fresh, chats: store.listChats({ limit: 100 }), todos: store.listTodos(freshChat.id) });
            }).catch(() => {
              broadcast('run_end', { chatId: freshChat.id, chats: store.listChats({ limit: 100 }), todos: store.listTodos(freshChat.id) });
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
