const TOKEN = window.__GATITA_SESSION_TOKEN__ || '';

const SLASH_COMMANDS = [
  { name: 'help', desc: 'Show keys and commands' },
  { name: 'settings', desc: 'Open settings (theme, timeout, computer use, sounds)' },
  { name: 'setup', desc: 'Guided App Setup & OS permissions checklist' },
  { name: 'computer', desc: 'Toggle desktop control: /computer on, off, setup, test' },
  { name: 'update', desc: 'Check for and install Gatita Studio updates' },
  { name: 'mcp', desc: 'MCP servers and tools · /mcp discover scans localhost' },
  { name: 'skills', desc: 'Browse or inspect installed skills' },
  { name: 'plugins', desc: 'Show loaded plugins' },
  { name: 'permissions', desc: 'Toggle which tools need approval' },
  { name: 'model', desc: 'Switch the Gatita model' },
  { name: 'reasoning', desc: 'Set thinking depth: off, low, max' },
  { name: 'thinking', desc: 'Show or hide reasoning text by default' },
  { name: 'details', desc: 'Show or hide completed tool call details' },
  { name: 'sound', desc: 'Toggle notification sounds' },
  { name: 'timeout', desc: 'Set Gatita timeout: 60s, 180s, 240s, unlimited' },
  { name: 'theme', desc: 'Switch theme: dark, paper, midnight, ember' },
  { name: 'plan', desc: 'Plan mode: read-only planning before edits' },
  { name: 'build', desc: 'Build mode: edit and run commands' },
  { name: 'goal', desc: 'Keep working until a goal is complete: /goal <task>, /goal stop' },
  { name: 'usage', desc: 'Show Creds balance, active passes, and history' },
  { name: 'creds', desc: 'Show Creds balance, active passes, and ledger' },
  { name: 'claim', desc: 'Claim your daily UTC Creds' },
  { name: 'init', desc: 'Create AGENTS.md project notes' },
  { name: 'cwd', desc: 'Change workspace folder' },
  { name: 'new', desc: 'Start a new chat tab' },
  { name: 'rename', desc: 'Rename this chat' },
  { name: 'delete', desc: 'Delete this chat' },
  { name: 'folders', desc: 'Manage folders' },
  { name: 'folder', desc: 'Move this chat to a folder' },
  { name: 'compact', desc: 'Summarize and compact this conversation' },
  { name: 'clear', desc: 'Clear current chat history' },
  { name: 'copy', desc: 'Copy the last answer to the clipboard' },
  { name: 'palette', desc: 'Open quick actions palette (Ctrl+P)' },
  { name: 'version', desc: 'Show the Gatita Studio version' },
  { name: 'login', desc: 'Sign in or switch Gatita account' },
  { name: 'logout', desc: 'Sign out of Gatita' },
];

const state = {
  authenticated: false,
  online: false,
  savedEmail: '',
  version: '1.4.0',
  cliVersion: '1.4.0',
  platform: '',
  cwd: '',
  computerAvailable: false,
  config: {
    theme: 'dark',
    animations: true,
    sounds: true,
    showReasoning: false,
    showWork: false,
    computerUse: false,
    autoUnlockModels: false,
    mode: 'build',
    reasoning: 'off',
    chatTimeoutSec: 180,
    chatTimeoutLabel: '180s',
    autoApprove: {},
  },
  me: null,
  models: [],
  defaultModel: 'gatita-light',
  updateRequired: null,
  folders: [],
  chats: [],
  openTabIds: [],
  activeChatId: null,
  messages: [],
  todos: [],
  context: null,
  skills: [],
  plugins: [],
  mcp: { servers: [], errors: [] },
  tasks: [],
  pendingPlan: null,
  steeringCount: 0,
  updateStatus: null,
  themeNames: ['dark', 'paper', 'midnight', 'ember'],
  themeLabels: {},
  timeoutOptions: [
    { sec: 60, label: '60s' },
    { sec: 180, label: '180s' },
    { sec: 240, label: '240s' },
    { sec: 0, label: 'unlimited' },
  ],
  running: false,
  activeRunStartedAt: 0,
  activeGoal: '',
  stream: {
    text: '',
    reasoning: '',
    tools: [],
  },
  attachments: [],
  pendingApproval: null,
  pendingAsk: null,
  activeFolderFilter: null,
  chatSearch: '',
  suggestIndex: 0,
  suggestItems: [],
  elapsedTimer: null,
};

const $ = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const headers = {
    'x-gatita-desktop-token': TOKEN,
    ...(options.body ? { 'content-type': 'application/json' } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      typeof data.error === 'string'
        ? data.error
        : (data.error?.message || data.message || `Request failed (${res.status})`),
    );
    err.status = res.status;
    err.code = data.code || data.error?.code || 'request_failed';
    err.details = data.details || data.error?.details || null;
    if (res.status === 426 || err.code === 'update_required') {
      openRequiredUpdateModal(err.details || data);
    }
    throw err;
  }
  return data;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDuration(ms) {
  const sec = Math.max(0, Math.floor((ms || 0) / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

function formatTokens(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

const PASS_WARNING_MS = 5 * 60 * 1000;

function formatCreds(amount) {
  const val = Math.trunc(Number(amount) || 0);
  return `${val.toLocaleString()} ${Math.abs(val) === 1 ? 'Cred' : 'Creds'}`;
}

function formatPassCost(cost) {
  const val = Math.max(0, Math.trunc(Number(cost) || 0));
  if (val === 0) return 'Free';
  return val === 1 ? '1 Cred / hr' : `${val} Creds / hr`;
}

function formatPassLeft(unlockedUntil) {
  const remaining = Math.max(0, Number(unlockedUntil || 0) - Date.now());
  if (remaining <= 0) return null;
  const totalSec = Math.ceil(remaining / 1000);
  if (totalSec < 60) return 'Active • <1m left';
  return `Active • ${Math.ceil(remaining / 60_000)}m left`;
}

function isPassExpiringSoon(unlockedUntil) {
  const remaining = Number(unlockedUntil || 0) - Date.now();
  return remaining > 0 && remaining < PASS_WARNING_MS;
}

function getCredsInfo() {
  if (state.me?.creds) return state.me.creds;
  if (state.me?.user && state.me.user.credsBalance !== undefined) {
    return {
      balance: Math.max(0, Math.trunc(Number(state.me.user.credsBalance) || 0)),
      maxBalance: 5000,
      dailyGrant: Number(state.me?.plan?.dailyCreds || 5),
      monthlyGrant: Number(state.me?.plan?.monthlyCreds || 0),
      canClaimDaily: false,
      dailyClaimedToday: false,
      atCap: false,
      activePasses: [],
      passesByModel: {},
    };
  }
  return null;
}

function activePassForModel(modelId) {
  const now = Date.now();
  const fromMe = state.me?.creds?.passesByModel?.[modelId];
  if (fromMe && Number(fromMe.unlockedUntil) > now) return fromMe;
  const model = state.models.find((m) => m.id === modelId);
  if (model?.activePass && Number(model.activePass.unlockedUntil) > now) return model.activePass;
  return null;
}

function formatTxReason(tx) {
  const modelId = tx?.meta?.modelId;
  const modelName = modelId ? (state.models.find((m) => m.id === modelId)?.name || modelId) : '';
  switch (tx?.reason) {
    case 'signup_bonus': return 'Sign-up bonus';
    case 'daily_claim': return 'Daily Creds claim';
    case 'monthly_plan': return `Monthly ${tx?.meta?.tierId ? String(tx.meta.tierId).toUpperCase() : 'plan'} grant`;
    case 'pass_unlock': return modelName ? `1h pass: ${modelName}` : 'Model pass unlock';
    case 'referral': return 'Referral bonus';
    case 'admin_adjustment': return tx?.meta?.kind === 'pass_auto_refund' ? `Auto-refund: ${modelName || 'pass'}` : 'Creds adjustment';
    default: return String(tx?.reason || 'Creds update');
  }
}

async function claimDailyCredsFromUi() {
  if (!state.authenticated) {
    openLoginModal();
    return;
  }
  const btn = $('dailyClaimBtn');
  if (btn) btn.disabled = true;
  try {
    const res = await api('/api/creds/daily-claim', { method: 'POST' });
    if (res.me) state.me = res.me;
    if (Array.isArray(res.models)) state.models = res.models;
    renderHeader();
    showToast(`Claimed +${res.credited} Creds! Balance: ${formatCreds(res.balance)}.`);
  } catch (err) {
    showToast(err.message, err.code === 'daily_already_claimed' || err.code === 'creds_cap_reached' ? 'warning' : 'danger');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function playSoftChime(double = false) {
  if (state.config.sounds === false) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const beep = (start, freq) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.055, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.17);
    };
    const t = ctx.currentTime;
    beep(t, 587.33);
    if (double) beep(t + 0.14, 880);
    setTimeout(() => ctx.close().catch(() => {}), 600);
  } catch {
    // Audio unavailable.
  }
}

function showToast(text, tone = 'success') {
  const stack = $('toastStack');
  // Cap visible toasts so rapid setting changes never spam the corner.
  while (stack.children.length >= 2) {
    stack.firstElementChild?.remove();
  }
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.textContent = `${tone === 'danger' ? '✗' : tone === 'warning' ? '!' : '✓'} ${text}`;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateX(14px)';
    el.style.transition = 'opacity 180ms ease, transform 180ms ease';
    setTimeout(() => el.remove(), 200);
  }, 2200);
}

function setFlash(text) {
  $('statusFlash').textContent = text;
}

async function copyText(text) {
  const value = String(text ?? '');
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(value);
      showToast('Copied to clipboard.', 'success');
      return;
    }
  } catch {
    // Fall back to native OS clipboard bridge.
  }
  try {
    await api('/api/clipboard/copy', { method: 'POST', body: { text: value } });
    showToast('Copied to clipboard.', 'success');
  } catch (err) {
    showToast(`Copy failed: ${err.message}`, 'danger');
  }
}

async function readClipboardText() {
  try {
    if (navigator.clipboard && navigator.clipboard.readText) {
      return await navigator.clipboard.readText();
    }
  } catch {
    // Fall back to native OS clipboard bridge.
  }
  try {
    const res = await api('/api/clipboard/read');
    return String(res.text ?? '');
  } catch {
    return '';
  }
}

async function openExternalUrl(url) {
  try {
    await api('/api/open-url', { method: 'POST', body: { url } });
  } catch (err) {
    showToast(err.message || 'Could not open link.', 'danger');
  }
}

// 4-token syntax highlighter matching DESIGN.md (keyword, string, comment, number)
const KW_RE = /\b(const|let|var|function|return|if|else|for|while|switch|case|break|continue|class|extends|new|import|export|from|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|def|elif|pass|with|as|lambda|yield|pub|fn|struct|enum|impl|match|use|mod|trait|true|false|null|undefined|None|True|False)\b/g;

function highlightCode(code) {
  let out = '';
  let i = 0;
  const s = String(code ?? '');
  while (i < s.length) {
    // Line comments // or #
    if ((s[i] === '/' && s[i + 1] === '/') || (s[i] === '#' && (i === 0 || s[i - 1] === '\n' || s[i - 1] === ' '))) {
      const end = s.indexOf('\n', i);
      const slice = end === -1 ? s.slice(i) : s.slice(i, end);
      out += `<span class="tok-com">${escapeHtml(slice)}</span>`;
      i += slice.length;
      continue;
    }
    // Block comment /* */
    if (s[i] === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      const slice = end === -1 ? s.slice(i) : s.slice(i, end + 2);
      out += `<span class="tok-com">${escapeHtml(slice)}</span>`;
      i += slice.length;
      continue;
    }
    // Strings
    if (s[i] === '"' || s[i] === "'" || s[i] === '`') {
      const quote = s[i];
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === '\\') { j += 2; continue; }
        if (s[j] === quote) { j += 1; break; }
        j += 1;
      }
      out += `<span class="tok-str">${escapeHtml(s.slice(i, j))}</span>`;
      i = j;
      continue;
    }
    // Scan plain chunk until next special char
    let j = i + 1;
    while (j < s.length && s[j] !== '"' && s[j] !== "'" && s[j] !== '`' && s[j] !== '/' && s[j] !== '#') {
      j += 1;
    }
    const chunk = escapeHtml(s.slice(i, j))
      .replace(KW_RE, '<span class="tok-kw">$1</span>')
      .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tok-num">$1</span>');
    out += chunk;
    i = j;
  }
  return out;
}

function renderInlineMarkdown(text) {
  let html = escapeHtml(text);
  // Inline code
  html = html.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
  // Bold
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Italic
  html = html.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
  // Links
  html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  return html;
}

function renderMarkdown(md) {
  const text = String(md ?? '');
  if (!text) return '';
  const blocks = [];
  const fenceRe = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;
  let last = 0;
  let match;
  while ((match = fenceRe.exec(text)) !== null) {
    if (match.index > last) blocks.push({ type: 'text', content: text.slice(last, match.index) });
    blocks.push({ type: 'code', lang: match[1] || 'text', content: match[2].replace(/\n$/, '') });
    last = match.index + match[0].length;
  }
  if (last < text.length) blocks.push({ type: 'text', content: text.slice(last) });

  return blocks.map((block) => {
    if (block.type === 'code') {
      const encoded = encodeURIComponent(block.content);
      return `<div class="code-block">
        <div class="code-head">
          <span>${escapeHtml(block.lang)}</span>
          <button class="code-copy-btn" data-copy="${encoded}">Copy</button>
        </div>
        <pre><code>${highlightCode(block.content)}</code></pre>
      </div>`;
    }
    const lines = block.content.split(/\r?\n/);
    let html = '';
    let inList = false;
    let para = [];
    const flushPara = () => {
      if (!para.length) return;
      html += `<p>${para.map(renderInlineMarkdown).join('<br>')}</p>`;
      para = [];
    };
    const closeList = () => {
      if (!inList) return;
      html += '</ul>';
      inList = false;
    };
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        flushPara();
        closeList();
        continue;
      }
      const heading = /^(#{1,3})\s+(.*)$/.exec(trimmed);
      if (heading) {
        flushPara();
        closeList();
        const lvl = heading[1].length;
        html += `<h${lvl}>${renderInlineMarkdown(heading[2])}</h${lvl}>`;
        continue;
      }
      if (trimmed.startsWith('> ')) {
        flushPara();
        closeList();
        html += `<blockquote>${renderInlineMarkdown(trimmed.slice(2))}</blockquote>`;
        continue;
      }
      const listItem = /^[-*]\s+(.*)$/.exec(trimmed);
      if (listItem) {
        flushPara();
        if (!inList) { html += '<ul>'; inList = true; }
        html += `<li>${renderInlineMarkdown(listItem[1])}</li>`;
        continue;
      }
      closeList();
      para.push(line);
    }
    flushPara();
    closeList();
    return html;
  }).join('');
}

function applyThemeAndMotion() {
  document.documentElement.setAttribute('data-theme', state.config.theme || 'dark');
  document.body.classList.toggle('no-motion', state.config.animations === false);
}

function currentChat() {
  return state.chats.find((c) => c.id === state.activeChatId) || null;
}

function currentModel() {
  const chat = currentChat();
  const id = chat?.model || state.config.defaultModel || state.defaultModel;
  return state.models.find((m) => m.id === id) || { id, name: id, reasoningLevels: ['off', 'low', 'max'] };
}

const CAT_LOGO_SM = `<img class="gatita-logo-img" src="/logo.png" alt="Gatita" width="16" height="16" />`;
const CAT_LOGO_LG = `<img class="gatita-logo-img" src="/logo.png" alt="Gatita" width="44" height="44" />`;

function renderHeader() {
  const cat = $('headerCat');
  const alert = Boolean(state.pendingApproval);
  cat.classList.toggle('alert', alert);

  const cwdParts = String(state.cwd || '').replace(/\\/g, '/').split('/').filter(Boolean);
  $('cwdLabel').textContent = cwdParts.slice(-2).join('/') || state.cwd || 'workspace';
  $('cwdBtn').title = state.cwd || 'Change workspace folder';

  const plan = state.me?.plan;
  const planName = (plan?.displayName || 'Free').replace(/^Gatita\s+/i, '').toUpperCase();
  const planId = String(plan?.id || 'free').toLowerCase();
  $('planLabel').textContent = planId === 'free' ? planName : `✦ ${planName}`;
  $('planBtn').classList.toggle('plan-free', planId === 'free');

  // Creds balance & Daily Creds claim button
  const creds = getCredsInfo();
  const usageBtn = $('usageBtn');
  const dailyBtn = $('dailyClaimBtn');
  if (state.authenticated && creds) {
    usageBtn.classList.remove('hidden');
    $('usageLabel').textContent = formatCreds(creds.balance);
    usageBtn.title = `Balance: ${formatCreds(creds.balance)} (max ${Number(creds.maxBalance || 5000).toLocaleString()})`;

    if (dailyBtn) {
      if (creds.canClaimDaily) {
        dailyBtn.classList.remove('hidden');
        dailyBtn.disabled = false;
        $('dailyClaimLabel').textContent = `+${creds.dailyGrant} Daily`;
        dailyBtn.title = `Claim +${creds.dailyGrant} daily Creds`;
      } else if (creds.atCap) {
        dailyBtn.classList.remove('hidden');
        dailyBtn.disabled = false;
        $('dailyClaimLabel').textContent = `Max ${Number(creds.maxBalance || 5000).toLocaleString()}`;
        dailyBtn.title = 'Balance is at the Creds cap. Spend Creds before claiming more.';
      } else {
        dailyBtn.classList.add('hidden');
      }
    }
  } else {
    usageBtn.classList.add('hidden');
    dailyBtn?.classList.add('hidden');
  }

  const curMod = currentModel();
  $('modelLabel').textContent = curMod.name || curMod.id;
  const passPill = $('modelPassPill');
  if (passPill) {
    const cost = Number(curMod.passCost ?? 0);
    const activePass = activePassForModel(curMod.id);
    if (cost === 0) {
      passPill.textContent = 'Free';
      passPill.className = 'pass-countdown cost-hint';
    } else if (activePass) {
      const label = formatPassLeft(activePass.unlockedUntil);
      const expiring = isPassExpiringSoon(activePass.unlockedUntil);
      passPill.textContent = label || 'Active';
      passPill.className = `pass-countdown${expiring ? ' expiring' : ''}`;
    } else {
      passPill.textContent = formatPassCost(cost);
      passPill.className = 'pass-countdown cost-hint';
    }
  }
  $('onlineDot').classList.toggle('online', Boolean(state.online && state.authenticated));

  const displayName = state.authenticated
    ? (state.me?.user?.displayName || state.me?.user?.email || 'Account')
    : 'Sign in';
  $('accountLabel').textContent = displayName;
  const avatar = $('accountAvatar');
  if (avatar) avatar.textContent = (displayName[0] || 'G').toUpperCase();
  const sub = $('accountPlanSub');
  if (sub) {
    sub.textContent = state.authenticated
      ? `${plan?.displayName || 'Free'}${creds ? ` · ${formatCreds(creds.balance)}` : ''}`
      : 'Connect your Gatita account';
  }

  $('runningPill').classList.toggle('hidden', !state.running);
  $('statusVersion').textContent = `v${state.version}`;

  const hasUpdate = Boolean(state.updateStatus?.desktopUpdate?.available || state.updateStatus?.cliUpdate?.available);
  const updatePill = $('updatePill');
  if (updatePill) {
    updatePill.classList.toggle('hidden', !hasUpdate);
    if (hasUpdate) {
      const ver = state.updateStatus?.desktopUpdate?.latestVersion || state.updateStatus?.cliUpdate?.latestVersion || '';
      updatePill.title = `Update available${ver ? ` (${ver})` : ''}`;
    }
  }

  $('computerPill')?.classList.toggle('hidden', !state.config.computerUse);

  const todosPill = $('todosPill');
  if (todosPill) {
    const total = state.todos.length;
    const done = state.todos.filter((t) => t.status === 'completed').length;
    todosPill.classList.toggle('hidden', total === 0);
    if (total > 0) $('todosLabel').textContent = `${done}/${total}`;
  }
}

function loadSavedTabs() {
  try {
    const raw = localStorage.getItem('gatita_open_tabs');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function saveOpenTabs() {
  try {
    localStorage.setItem('gatita_open_tabs', JSON.stringify(state.openTabIds));
  } catch {
    // Ignore storage errors.
  }
}

function syncOpenTabs() {
  const validIds = new Set(state.chats.map((c) => c.id));
  if (!state.openTabIds.length) {
    state.openTabIds = loadSavedTabs().filter((id) => validIds.has(id));
  } else {
    state.openTabIds = state.openTabIds.filter((id) => validIds.has(id));
  }
  if (state.activeChatId && validIds.has(state.activeChatId) && !state.openTabIds.includes(state.activeChatId)) {
    state.openTabIds.push(state.activeChatId);
  }
  if (!state.openTabIds.length && state.chats.length) {
    state.openTabIds = [state.chats[0].id];
  }
  saveOpenTabs();
}

function renderTabs() {
  syncOpenTabs();
  const list = $('tabsList');
  const byId = new Map(state.chats.map((c) => [c.id, c]));
  const openChats = state.openTabIds.map((id) => byId.get(id)).filter(Boolean);
  list.innerHTML = openChats.map((chat) => {
    const active = chat.id === state.activeChatId;
    return `<button class="chat-tab ${active ? 'active' : ''}" data-chat-id="${escapeHtml(chat.id)}" title="${escapeHtml(chat.title)}">
      <span class="tab-dot">${active ? '●' : '○'}</span>
      <span class="tab-title">${escapeHtml(chat.title || 'New chat')}</span>
      <span class="tab-close" data-close-tab="${escapeHtml(chat.id)}" title="Close tab (keeps chat in history)">×</span>
    </button>`;
  }).join('');
}

function renderSidebar() {
  const term = state.chatSearch.trim().toLowerCase();
  const filtered = state.chats.filter((chat) => {
    if (state.activeFolderFilter && chat.folderId !== state.activeFolderFilter) return false;
    if (term && !String(chat.title || '').toLowerCase().includes(term)) return false;
    return true;
  });

  $('sidebarChatList').innerHTML = filtered.length
    ? filtered.map((chat) => `
      <div class="sidebar-item ${chat.id === state.activeChatId ? 'active' : ''}" data-chat-id="${escapeHtml(chat.id)}">
        <span class="sidebar-item-title">${escapeHtml(chat.title || 'New chat')}</span>
        <span class="sidebar-item-del" data-del-chat="${escapeHtml(chat.id)}" title="Delete">×</span>
      </div>
    `).join('')
    : '<div class="meta-key" style="padding:6px 8px;font-size:11.5px;">No chats</div>';

  const foldersHtml = [
    `<div class="sidebar-item ${state.activeFolderFilter === null ? 'active' : ''}" data-folder-id="">
      <span class="sidebar-item-title">All chats</span>
      <span class="meta-key">${state.chats.length}</span>
    </div>`,
    ...state.folders.map((f) => `
      <div class="sidebar-item ${state.activeFolderFilter === f.id ? 'active' : ''}" data-folder-id="${escapeHtml(f.id)}">
        <span class="sidebar-item-title">▸ ${escapeHtml(f.name)}</span>
        <span class="meta-key">${f.chatCount || 0}</span>
      </div>
    `),
  ].join('');
  $('sidebarFolderList').innerHTML = foldersHtml;

  $('sidebarTimeoutBtn').textContent = `⏱ ${state.config.chatTimeoutLabel || '180s'}`;
  $('sidebarThemeBtn').textContent = `◐ ${state.config.theme || 'dark'}`;
  $('sidebarSkillsBtn').textContent = `${state.skills.length} skill${state.skills.length === 1 ? '' : 's'}`;
  const mcpCount = state.mcp?.servers?.length || 0;
  $('sidebarMcpBtn').textContent = `${mcpCount} mcp`;
}

function renderComposerState() {
  const isPlan = state.config.mode === 'plan';
  const box = $('composerBox');
  box.classList.toggle('plan-mode', isPlan && !state.running);
  box.classList.toggle('running-mode', state.running);

  const topLabel = $('composerTopLabel');
  if (state.pendingApproval) {
    topLabel.textContent = 'approval required';
    topLabel.classList.remove('hidden');
  } else if (state.running) {
    topLabel.textContent = state.steeringCount ? `working · ${state.steeringCount} steering queued` : 'working… (type to steer)';
    topLabel.classList.remove('hidden');
  } else if (isPlan) {
    topLabel.textContent = 'plan mode — read-only planning';
    topLabel.classList.remove('hidden');
  } else {
    topLabel.classList.add('hidden');
  }

  const composerInput = $('composerInput');
  if (composerInput) {
    composerInput.placeholder = state.running
      ? 'Type to steer Gatita mid-task…'
      : isPlan
        ? 'Describe what to plan…'
        : 'Ask anything';
  }

  $('modeIcon').textContent = isPlan ? '◇' : '▸';
  $('modeLabel').textContent = isPlan ? 'Plan' : 'Build';
  $('modeToggleBtn').classList.toggle('active-warn', isPlan);

  const chat = currentChat();
  $('reasoningLabel').textContent = chat?.reasoning || state.config.reasoning || 'off';

  const pct = Math.round((state.context?.ratio || 0) * 100);
  $('contextLabel').textContent = `${pct}% ctx`;

  const sendBtn = $('sendBtn');
  sendBtn.classList.toggle('stop-mode', state.running);
  sendBtn.title = state.running ? 'Stop (Esc)' : 'Send (Enter)';
  $('sendBtnLabel').textContent = state.running ? '■' : '↑';

  const hasAssistant = state.messages.some((m) => m.role === 'assistant' && m.content);
  $('copyLastBtn').classList.toggle('hidden', !hasAssistant);

  // Goal banner
  if (state.activeGoal) {
    $('goalBanner').classList.remove('hidden');
    $('goalText').textContent = state.activeGoal;
  } else {
    $('goalBanner').classList.add('hidden');
  }

  // Attachments
  const strip = $('attachmentsStrip');
  if (state.attachments.length) {
    strip.classList.remove('hidden');
    strip.innerHTML = state.attachments.map((img, i) => `
      <span class="attach-chip">
        <img src="${img.dataUrl}" alt="" />
        <span>${escapeHtml(img.name || `image-${i + 1}`)}</span>
        <button class="mini-btn" data-remove-attach="${i}">×</button>
      </span>
    `).join('');
  } else {
    strip.classList.add('hidden');
    strip.innerHTML = '';
  }
}

function renderApprovalDock() {
  const dock = $('approvalDock');
  if (state.pendingApproval) {
    const req = state.pendingApproval;
    dock.classList.remove('hidden');
    dock.innerHTML = `
      <div class="approval-title">
        <span>ᓚᘏᗣ approval required · ${escapeHtml(req.tool)} (${escapeHtml(req.group || 'tool')})</span>
      </div>
      <div class="approval-detail">${escapeHtml(req.summary || JSON.stringify(req.args || {}, null, 2))}</div>
      <div class="approval-actions">
        <button class="btn btn-success" data-approve="allow">✓ Allow</button>
        <button class="btn btn-warning" data-approve="always">✦ Always ${escapeHtml(req.group || 'tool')}</button>
        <button class="btn btn-danger" data-approve="deny">✗ Deny</button>
      </div>
    `;
    return;
  }

  if (state.pendingAsk) {
    const ask = state.pendingAsk;
    const questions = Array.isArray(ask.questions) && ask.questions.length
      ? ask.questions
      : [{ id: 'q1', question: ask.prompt || 'Gatita has a question:', options: [] }];
    if (!ask._answers) ask._answers = {};

    dock.classList.remove('hidden');
    dock.innerHTML = `
      <div class="approval-title">
        <span>ᓚᘏᗢ Gatita asks</span>
      </div>
      ${questions.map((q, qi) => {
        const qid = q.id || `q${qi}`;
        const picked = ask._answers[qid]?.selectedLabels || [];
        return `
          <div class="ask-question-block" data-qid="${escapeHtml(qid)}">
            <div class="ask-q-title">${escapeHtml(q.question || q.prompt || '')}</div>
            <div class="ask-options-grid">
              ${(q.options || []).map((opt) => {
                const label = opt.label || String(opt);
                const isPicked = picked.includes(label);
                return `<button class="btn ask-opt-btn ${isPicked ? 'picked' : ''}" data-ask-qid="${escapeHtml(qid)}" data-ask-label="${escapeHtml(label)}" data-ask-multi="${q.multiSelect ? '1' : '0'}">
                  <span>${escapeHtml(label)}</span>
                  ${opt.description ? `<span class="ask-opt-desc">${escapeHtml(opt.description)}</span>` : ''}
                </button>`;
              }).join('')}
            </div>
            <input class="field-input ask-other-input" data-ask-other="${escapeHtml(qid)}" placeholder="Or type a custom answer…" value="${escapeHtml(ask._answers[qid]?.other || '')}" style="margin-top:8px;height:34px;font-size:12.5px;" />
          </div>
        `;
      }).join('')}
      <div class="approval-actions" style="margin-top:10px;justify-content:space-between;">
        <button class="btn btn-danger" data-ask-cancel="1">Cancel</button>
        <button class="btn btn-primary" data-ask-submit="1">Submit answer${questions.length > 1 ? 's' : ''}</button>
      </div>
    `;
    dock.querySelectorAll('.ask-other-input').forEach((inp) => {
      inp.addEventListener('input', () => {
        const qid = inp.dataset.askOther;
        ask._answers[qid] = { ...(ask._answers[qid] || {}), other: inp.value };
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && inp.value.trim()) {
          submitPendingAsk();
        }
      });
    });
    return;
  }

  if (state.pendingPlan && !state.running) {
    dock.classList.remove('hidden');
    dock.innerHTML = `
      <div class="approval-title">
        <span>◇ Plan ready to build</span>
      </div>
      <div class="plan-preview-body msg-body">${renderMarkdown(state.pendingPlan.plan || '')}</div>
      <div class="approval-actions" style="justify-content:flex-end;">
        <button class="btn" data-plan-dismiss="1">Keep Planning</button>
        <button class="btn btn-primary" data-plan-approve="1">Approve &amp; Build ↵</button>
      </div>
    `;
    return;
  }

  dock.classList.add('hidden');
  dock.innerHTML = '';
}

async function submitPendingAsk() {
  if (!state.pendingAsk) return;
  const ask = state.pendingAsk;
  const questions = Array.isArray(ask.questions) && ask.questions.length
    ? ask.questions
    : [{ id: 'q1', question: ask.prompt || 'Question', options: [] }];
  const results = questions.map((q, qi) => {
    const qid = q.id || `q${qi}`;
    const ans = ask._answers?.[qid] || {};
    return {
      question: q.question || q.prompt || '',
      selectedLabels: ans.selectedLabels || [],
      other: (ans.other || '').trim(),
      text: (ans.other || '').trim() || (ans.selectedLabels || []).join(', '),
    };
  });
  await respondAsk({ results });
}

function renderTranscript({ scrollToBottom = false } = {}) {
  const el = $('transcript');
  const wasNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;

  if (!state.messages.length && !state.running) {
    const authPrompt = !state.authenticated
      ? `<button class="btn btn-primary" id="welcomeSignInBtn">Sign in to Gatita</button>`
      : '';
    el.innerHTML = `
      <div class="welcome-screen">
        <div class="welcome-logo-wrap">
          <div class="welcome-halo"></div>
          <div class="welcome-squircle">${CAT_LOGO_LG}</div>
        </div>
        <h1 class="welcome-heading">What can I help with?</h1>
        <p class="welcome-sub">${escapeHtml(state.cwd.split(/[\\/]/).pop() || 'Workspace')} · ${escapeHtml(currentModel().name || currentModel().id)} · timeout ${escapeHtml(state.config.chatTimeoutLabel || '180s')}</p>
        ${authPrompt}
        <div class="template-tray">
          <button class="template-pill" data-prompt="Summarize this workspace and list the key files.">
            <span class="template-pill-ico">⌕</span>
            <span>Explore workspace</span>
          </button>
          <button class="template-pill" data-action="plan">
            <span class="template-pill-ico">◇</span>
            <span>Plan a feature</span>
          </button>
          <button class="template-pill" data-action="settings">
            <span class="template-pill-ico">⚙</span>
            <span>Settings &amp; timeout</span>
          </button>
          <button class="template-pill" data-action="palette">
            <span class="template-pill-ico">⌘</span>
            <span>Command palette</span>
          </button>
        </div>
      </div>
    `;
    return;
  }

  const parts = [];
  let turn = null;

  const flushTurn = ({ includeLiveStream = false } = {}) => {
    if (!turn && !includeLiveStream) return;
    const chunks = turn ? [...turn.chunks] : [];
    const copyParts = turn ? [...turn.copyParts] : [];
    const modelName = turn?.model || '';
    turn = null;

    if (includeLiveStream) {
      const toolsHtml = buildLiveToolsHtml();
      const thinkingHtml = buildLiveThinkingHtml(Boolean(chunks.length));
      chunks.push(`<div id="liveStreamThinking">${thinkingHtml}</div>`);
      chunks.push(`<div id="liveStreamTools">${toolsHtml}</div>`);
      chunks.push(`<div class="msg-body" id="liveStreamBody" style="white-space:pre-wrap;">${escapeHtml(state.stream.text)}<span class="stream-cursor" id="liveStreamCursor"></span></div>`);
    }

    if (!chunks.length) return;
    const fullText = copyParts.join('\n\n').trim();
    const copyBtn = fullText && !includeLiveStream
      ? `<div class="msg-actions"><button class="msg-action-btn" data-copy="${encodeURIComponent(fullText)}">Copy</button></div>`
      : '';
    const footer = modelName && !includeLiveStream
      ? `<div class="msg-footer">${escapeHtml(modelName)}</div>`
      : '';

    parts.push(`
      <div class="msg msg-assistant">
        <div class="msg-header">
          <span class="msg-role-assistant"><span class="assistant-badge-cat">${CAT_LOGO_SM}</span><span>Gatita</span></span>
          ${copyBtn}
        </div>
        ${chunks.join('')}
        ${footer}
      </div>
    `);
  };

  for (const msg of state.messages) {
    if (msg.meta?.compactionCheckpoint) {
      flushTurn();
      parts.push(`<div class="compaction-divider">conversation compacted</div>`);
      continue;
    }
    if (msg.role === 'user') {
      flushTurn();
      const imgList = Array.isArray(msg.images) && msg.images.length
        ? msg.images.map((im) => (typeof im === 'string' ? im : im?.dataUrl)).filter(Boolean)
        : Array.isArray(msg.meta?.images) ? msg.meta.images : [];
      const imgs = imgList.length
        ? `<div class="attachments-strip" style="margin-top:8px;">${imgList.map((src) => `<span class="attach-chip"><img src="${src}" alt="" /><span>image</span></span>`).join('')}</div>`
        : '';
      parts.push(`
        <div class="msg msg-user">
          <div class="msg-header">
            <span class="msg-role-user">you</span>
          </div>
          <div class="msg-body">${renderMarkdown(msg.content || '')}${imgs}</div>
        </div>
      `);
      continue;
    }
    if (msg.role === 'tool') {
      if (!state.config.showWork && !msg.meta?.error) continue;
      if (!turn) turn = { chunks: [], copyParts: [], model: '' };
      const ok = !msg.meta?.error;
      const name = msg.toolName || msg.name || 'tool';
      const imgs = Array.isArray(msg.meta?.images) ? msg.meta.images : [];
      const shotsHtml = imgs.length
        ? `<div class="tool-shots">${imgs.map((src) => `<img class="tool-shot-img" src="${escapeHtml(typeof src === 'string' ? src : src?.dataUrl || '')}" data-zoom-img="1" alt="Tool screenshot" />`).join('')}</div>`
        : '';
      turn.chunks.push(`
        <div class="tool-card ${ok ? 'ok' : 'err'}">
          <div class="tool-head" data-toggle-next="1">
            <div class="tool-left">
              <span class="${ok ? 'tool-status-ok' : 'tool-status-err'}">${ok ? '✓' : '✗'}</span>
              <span class="tool-name">${escapeHtml(name)}</span>
              <span class="tool-summary">${escapeHtml(String(msg.content || '').slice(0, 90))}</span>
            </div>
            <span class="tool-meta">▾</span>
          </div>
          <div class="tool-output hidden">${escapeHtml(msg.content || '')}</div>
          ${shotsHtml}
        </div>
      `);
      continue;
    }
    if (msg.role === 'assistant') {
      const content = String(msg.content || '').trim();
      const reasoning = String(msg.reasoning || '').trim();
      if (!turn) turn = { chunks: [], copyParts: [], model: '' };
      if (msg.meta?.model) turn.model = msg.meta.model;
      if (reasoning) {
        turn.chunks.push(`<div class="thinking-box">
          <button class="thinking-toggle" data-toggle-next="1">
            <span>ᨐ thought process</span>
            <span>${state.config.showReasoning ? '▾' : '▸'}</span>
          </button>
          <div class="thinking-content ${state.config.showReasoning ? '' : 'hidden'}">${escapeHtml(reasoning)}</div>
        </div>`);
      }
      if (content) {
        turn.copyParts.push(content);
        turn.chunks.push(`<div class="msg-body">${renderMarkdown(content)}</div>`);
      }
    }
  }

  // Merge any active streaming block into the same Gatita turn instead of creating a new one
  flushTurn({ includeLiveStream: state.running });

  el.innerHTML = parts.join('');
  if (scrollToBottom || wasNearBottom) {
    el.scrollTop = el.scrollHeight;
  }
}

function buildLiveToolsHtml() {
  return state.stream.tools.map((t) => {
    const cls = t.status === 'done' ? 'ok' : t.status === 'error' ? 'err' : 'running';
    const icon = t.status === 'done' ? '✓' : t.status === 'error' ? '✗' : '◐';
    const iconCls = t.status === 'done' ? 'tool-status-ok' : t.status === 'error' ? 'tool-status-err' : 'tool-status-run';
    const shotsHtml = Array.isArray(t.images) && t.images.length
      ? `<div class="tool-shots">${t.images.map((im) => `<img class="tool-shot-img" src="${escapeHtml(typeof im === 'string' ? im : im?.dataUrl || '')}" data-zoom-img="1" alt="Screenshot" />`).join('')}</div>`
      : '';
    return `<div class="tool-card ${cls}">
      <div class="tool-head" data-toggle-next="1">
        <div class="tool-left">
          <span class="${iconCls}">${icon}</span>
          <span class="tool-name">${escapeHtml(t.name)}</span>
          <span class="tool-summary">${escapeHtml(t.summary || '')}</span>
        </div>
        <span class="tool-meta">${t.elapsedMs ? formatDuration(t.elapsedMs) : 'running'}</span>
      </div>
      ${t.output ? `<div class="tool-output hidden">${escapeHtml(t.output)}</div>` : ''}
      ${shotsHtml}
    </div>`;
  }).join('');
}

function buildLiveThinkingHtml(hasPriorChunks = false) {
  if (state.stream.reasoning) {
    return `<div class="thinking-box">
      <button class="thinking-toggle" data-toggle-next="1">
        <span class="thinking-shimmer"><span class="dot-loader"><i></i><i></i><i></i></span> Thinking</span>
        <span>▾</span>
      </button>
      <div class="thinking-content ${state.config.showReasoning ? '' : 'hidden'}">${escapeHtml(state.stream.reasoning)}</div>
    </div>`;
  }
  if (!state.stream.text && !state.stream.tools.length && !hasPriorChunks) {
    return `<div class="thinking-box"><div class="thinking-toggle"><span class="thinking-shimmer"><span class="dot-loader"><i></i><i></i><i></i></span> Gatita is thinking</span></div></div>`;
  }
  return '';
}

function appendStreamDelta(delta) {
  const el = $('transcript');
  const body = $('liveStreamBody');
  const cursor = $('liveStreamCursor');
  if (!body || !cursor) {
    renderTranscript();
    return;
  }
  const wasNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
  // Clear the "Gatita is thinking" placeholder once real text starts arriving
  const thinkingSlot = $('liveStreamThinking');
  if (thinkingSlot && !state.stream.reasoning && thinkingSlot.innerHTML) {
    thinkingSlot.innerHTML = '';
  }
  // Split incoming delta into word/whitespace tokens so each word rises & unblurs in place
  const tokens = String(delta).match(/\S+|\s+/g) || [String(delta)];
  const frag = document.createDocumentFragment();
  for (const tok of tokens) {
    if (/^\s+$/.test(tok)) {
      frag.appendChild(document.createTextNode(tok));
    } else {
      const span = document.createElement('span');
      span.className = 'word-reveal';
      span.textContent = tok;
      frag.appendChild(span);
    }
  }
  body.insertBefore(frag, cursor);
  if (wasNearBottom) el.scrollTop = el.scrollHeight;
}

function updateLiveThinking() {
  const slot = $('liveStreamThinking');
  if (!slot) {
    renderTranscript();
    return;
  }
  slot.innerHTML = buildLiveThinkingHtml(false);
}

function updateLiveTools() {
  const slot = $('liveStreamTools');
  if (!slot) {
    renderTranscript();
    return;
  }
  slot.innerHTML = buildLiveToolsHtml();
  const thinkingSlot = $('liveStreamThinking');
  if (thinkingSlot && !state.stream.reasoning && thinkingSlot.innerHTML) {
    thinkingSlot.innerHTML = '';
  }
}

function renderAll(opts = {}) {
  applyThemeAndMotion();
  renderHeader();
  renderTabs();
  renderSidebar();
  renderComposerState();
  renderApprovalDock();
  renderTranscript(opts);
}

// Modals — abort previous modal listeners on every open/re-render so handlers never stack.
let modalAbort = null;

function openModal({ title, subtitle = '', bodyHtml = '', footer = 'esc close', onBind }) {
  if (modalAbort) modalAbort.abort();
  modalAbort = new AbortController();
  $('modalTitle').textContent = title;
  $('modalSubtitle').textContent = subtitle;
  const body = $('modalBody');
  body.innerHTML = bodyHtml;
  $('modalFooter').textContent = footer;
  $('modalBackdrop').classList.remove('hidden');
  if (typeof onBind === 'function') onBind(body, modalAbort.signal);
}

function closeModal() {
  if (modalAbort) {
    modalAbort.abort();
    modalAbort = null;
  }
  $('modalBackdrop').classList.add('hidden');
  $('composerInput').focus();
}

function openConfirmModal({ title, message, confirmLabel = 'Confirm', danger = false, onConfirm }) {
  openModal({
    title,
    subtitle: '',
    bodyHtml: `
      <div class="setting-detail" style="font-size:13.5px;color:var(--text);padding:4px 2px 10px;">${escapeHtml(message)}</div>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button class="btn" id="confirmCancelBtn">Cancel</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="confirmOkBtn">${escapeHtml(confirmLabel)}</button>
      </div>
    `,
    footer: 'Enter confirm · Esc cancel',
    onBind: (body, signal) => {
      $('confirmCancelBtn')?.addEventListener('click', closeModal, { signal });
      $('confirmOkBtn')?.addEventListener('click', async () => {
        closeModal();
        await onConfirm?.();
      }, { signal });
      document.addEventListener('keydown', async (e) => {
        if (e.key === 'Enter' && !$('modalBackdrop').classList.contains('hidden')) {
          e.preventDefault();
          closeModal();
          await onConfirm?.();
        }
      }, { signal });
    },
  });
}

function openPromptModal({ title, subtitle = '', placeholder = '', initialValue = '', confirmLabel = 'Save', onSubmit }) {
  openModal({
    title,
    subtitle,
    bodyHtml: `
      <input class="field-input" id="promptModalInput" value="${escapeHtml(initialValue)}" placeholder="${escapeHtml(placeholder)}" autocomplete="off" />
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
        <button class="btn" id="promptCancelBtn">Cancel</button>
        <button class="btn btn-primary" id="promptSaveBtn">${escapeHtml(confirmLabel)}</button>
      </div>
    `,
    footer: 'Enter save · Esc cancel',
    onBind: (body, signal) => {
      const inp = $('promptModalInput');
      const submit = async () => {
        const val = inp.value.trim();
        if (!val) return;
        closeModal();
        await onSubmit?.(val);
      };
      $('promptCancelBtn')?.addEventListener('click', closeModal, { signal });
      $('promptSaveBtn')?.addEventListener('click', submit, { signal });
      inp?.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); }, { signal });
      setTimeout(() => { inp?.focus(); inp?.select(); }, 20);
    },
  });
}

// Custom Right-Click Context Menu
function closeContextMenu() {
  const menu = $('contextMenu');
  if (menu) {
    menu.classList.add('hidden');
    menu.innerHTML = '';
  }
}

function openContextMenu(x, y, items) {
  const menu = $('contextMenu');
  if (!menu || !items.length) return;
  menu.innerHTML = items.map((item, idx) => {
    if (item.sep) return '<div class="ctx-sep"></div>';
    return `<button class="ctx-item ${item.danger ? 'danger' : ''}" data-ctx-idx="${idx}">
      <span class="ctx-item-left"><span class="ctx-ico">${item.ico || ''}</span><span>${escapeHtml(item.label)}</span></span>
      ${item.hint ? `<span class="kbd" style="height:18px;font-size:10px;">${escapeHtml(item.hint)}</span>` : ''}
    </button>`;
  }).join('');
  menu._items = items;
  menu.classList.remove('hidden');

  // Keep menu fully inside the window bounds
  const rect = menu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;
}

const THEME_SWATCHES = {
  dark: { bg: '#000000', accent: '#ff6600', text: '#ffffff', label: 'Dark' },
  paper: { bg: '#f6f4ef', accent: '#e55800', text: '#11100d', label: 'Paper' },
  midnight: { bg: '#05070d', accent: '#ff7722', text: '#e6ebf5', label: 'Midnight' },
  ember: { bg: '#0b0807', accent: '#ff6600', text: '#efe7e0', label: 'Ember' },
};

function openSettingsModal() {
  const c = state.config;
  const timeoutBtns = state.timeoutOptions.map((opt) => `
    <button class="seg-btn ${Number(c.chatTimeoutSec) === opt.sec ? 'active' : ''}" data-set-timeout="${opt.sec}">${opt.label}</button>
  `).join('');

  const themeCards = state.themeNames.map((name) => {
    const sw = THEME_SWATCHES[name] || THEME_SWATCHES.dark;
    return `<button class="theme-swatch-btn ${c.theme === name ? 'active' : ''}" data-set-theme="${name}">
      <span class="swatch-preview" style="background:${sw.bg};">
        <span class="swatch-dot" style="background:${sw.accent};"></span>
        <span class="swatch-dot" style="background:${sw.text};opacity:0.45;"></span>
      </span>
      <span>${sw.label}</span>
    </button>`;
  }).join('');

  const swToggle = (val) => `<span class="switch ${val ? 'on' : ''}" aria-checked="${val ? 'true' : 'false'}"></span>`;

  openModal({
    title: 'Settings',
    subtitle: '',
    bodyHtml: `
      <div class="modal-section-label">Appearance</div>
      <div class="theme-grid">${themeCards}</div>
      <div class="setting-row" data-toggle-cfg="animations">
        <div>
          <div class="setting-label">Animations</div>
          <div class="setting-detail">Smooth transitions, halo motion, and loaders</div>
        </div>
        ${swToggle(c.animations !== false)}
      </div>
      <div class="setting-row" data-toggle-cfg="sounds">
        <div>
          <div class="setting-label">Sounds</div>
          <div class="setting-detail">Soft chime when Gatita finishes or needs approval</div>
        </div>
        ${swToggle(c.sounds !== false)}
      </div>

      <div class="modal-divider"></div>
      <div class="modal-section-label">Agent &amp; Response</div>
      <div class="setting-row static">
        <div>
          <div class="setting-label">Gatita timeout</div>
          <div class="setting-detail">Response wait limit (default 180s)</div>
        </div>
        <div class="segmented">${timeoutBtns}</div>
      </div>
      <div class="setting-row" data-toggle-cfg="mode">
        <div>
          <div class="setting-label">Plan mode</div>
          <div class="setting-detail">Read-only planning before writing files or running commands</div>
        </div>
        ${swToggle(c.mode === 'plan')}
      </div>
      <div class="setting-row" data-toggle-cfg="showReasoning">
        <div>
          <div class="setting-label">Expand thinking by default</div>
          <div class="setting-detail">Show reasoning blocks open automatically</div>
        </div>
        ${swToggle(Boolean(c.showReasoning))}
      </div>
      <div class="setting-row" data-toggle-cfg="showWork">
        <div>
          <div class="setting-label">Show tool call details</div>
          <div class="setting-detail">Keep completed tool cards visible in the chat</div>
        </div>
        ${swToggle(Boolean(c.showWork))}
      </div>
      <div class="setting-row ${state.computerAvailable ? '' : 'static'}" ${state.computerAvailable ? 'data-toggle-cfg="computerUse"' : ''}>
        <div>
          <div class="setting-label">Computer use</div>
          <div class="setting-detail">${state.computerAvailable ? 'Let Gatita take screenshots, click, and type (approval-gated)' : 'Helper missing for this platform'}</div>
        </div>
        ${state.computerAvailable ? swToggle(Boolean(c.computerUse)) : '<span class="badge badge-off">Unavailable</span>'}
      </div>
      ${state.computerAvailable ? `
      <div class="setting-row" data-open-sub="setup">
        <div>
          <div class="setting-label">App setup &amp; permissions</div>
          <div class="setting-detail">Grant Screen Recording, Accessibility, and test the overlay upfront</div>
        </div>
        <span class="kbd">Setup →</span>
      </div>` : ''}

      <div class="modal-divider"></div>
      <div class="modal-section-label">Integrations &amp; Updates</div>
      <div class="setting-row" data-open-sub="permissions">
        <div>
          <div class="setting-label">Tool approvals</div>
          <div class="setting-detail">Choose which actions run automatically</div>
        </div>
        <span class="kbd">Configure →</span>
      </div>
      <div class="setting-row" data-open-sub="mcp">
        <div>
          <div class="setting-label">MCP servers</div>
          <div class="setting-detail">${state.mcp?.servers?.length || 0} connected</div>
        </div>
        <span class="kbd">Manage →</span>
      </div>
      <div class="setting-row" data-open-sub="updates">
        <div>
          <div class="setting-label">Updates</div>
          <div class="setting-detail">Desktop v${escapeHtml(state.version)} · CLI v${escapeHtml(state.cliVersion || '1.3.0')}</div>
        </div>
        <span class="kbd">Check</span>
      </div>
      <div class="setting-row" data-open-sub="login">
        <div>
          <div class="setting-label">Account</div>
          <div class="setting-detail">${escapeHtml(state.me?.user?.email || 'Not signed in')}</div>
        </div>
        <span class="kbd">${state.authenticated ? 'Manage' : 'Sign in'}</span>
      </div>
    `,
    footer: 'Saved automatically · shared with Gatita Studio CLI',
    onBind: (body, signal) => {
      body.addEventListener('click', async (e) => {
        const timeoutBtn = e.target.closest('[data-set-timeout]');
        if (timeoutBtn) {
          const sec = Number(timeoutBtn.dataset.setTimeout);
          await updateConfig({ chatTimeoutSec: sec });
          showToast(`Timeout set to ${sec === 0 ? 'unlimited' : `${sec}s`}`);
          openSettingsModal();
          return;
        }
        const themeBtn = e.target.closest('[data-set-theme]');
        if (themeBtn) {
          await updateConfig({ theme: themeBtn.dataset.setTheme });
          openSettingsModal();
          return;
        }
        const toggleRow = e.target.closest('[data-toggle-cfg]');
        if (toggleRow) {
          const key = toggleRow.dataset.toggleCfg;
          try {
            if (key === 'mode') await updateConfig({ mode: state.config.mode === 'plan' ? 'build' : 'plan' });
            else if (key === 'computerUse') {
              const next = !state.config.computerUse;
              await updateConfig({ computerUse: next });
              showToast(`Computer use ${next ? 'enabled' : 'disabled'}. Every action asks approval.`, next ? 'warning' : 'success');
              if (next) {
                const perm = await api('/api/computer/permissions').catch(() => null);
                if (perm && !perm.ready) {
                  openComputerSetupModal();
                  return;
                }
              }
            } else {
              await updateConfig({ [key]: state.config[key] === false ? true : !state.config[key] });
            }
            openSettingsModal();
          } catch (err) {
            showToast(err.message, 'danger');
          }
          return;
        }
        const sub = e.target.closest('[data-open-sub]');
        if (sub) {
          if (sub.dataset.openSub === 'setup') openComputerSetupModal();
          if (sub.dataset.openSub === 'permissions') openPermissionsModal();
          if (sub.dataset.openSub === 'mcp') openMcpModal();
          if (sub.dataset.openSub === 'updates') openUpdatesModal();
          if (sub.dataset.openSub === 'login') openLoginModal();
        }
      }, { signal });
    },
  });
}

function openPermissionsModal() {
  const groups = [
    { id: 'edit', label: 'Edit files', detail: 'Modify existing files in your workspace' },
    { id: 'write', label: 'Create files', detail: 'Write new files in your workspace' },
    { id: 'shell', label: 'Run commands', detail: 'Execute terminal commands via bash' },
    { id: 'web', label: 'Web access', detail: 'Fetch URLs and search the web' },
    { id: 'computer', label: 'Computer use', detail: 'Control mouse and keyboard' },
  ];
  openModal({
    title: 'Tool Approvals',
    subtitle: 'Read & search are always allowed',
    bodyHtml: groups.map((g) => {
      const on = Boolean(state.config.autoApprove?.[g.id]);
      return `<div class="setting-row" data-perm="${g.id}">
        <div>
          <div class="setting-label">${g.label}</div>
          <div class="setting-detail">${g.detail}</div>
        </div>
        <span class="switch ${on ? 'on' : ''}"></span>
      </div>`;
    }).join(''),
    footer: 'Toggle on to auto-approve · Esc to close',
    onBind: (body, signal) => {
      body.addEventListener('click', async (e) => {
        const row = e.target.closest('[data-perm]');
        if (!row) return;
        const g = row.dataset.perm;
        const next = !state.config.autoApprove?.[g];
        await updateConfig({ autoApprove: { [g]: next } });
        openPermissionsModal();
      }, { signal });
    },
  });
}

function openModelsModal() {
  const curId = currentModel().id;
  const creds = getCredsInfo();
  const autoUnlock = Boolean(state.config.autoUnlockModels);
  const listHtml = state.models.length
    ? state.models.map((m) => {
      const cost = Number(m.passCost ?? 0);
      const pass = activePassForModel(m.id);
      const isSelected = m.id === curId;
      const costBadge = cost === 0
        ? '<span class="badge badge-on">Free</span>'
        : `<span class="badge badge-off">${escapeHtml(formatPassCost(cost))}</span>`;
      let statusBadge = '';
      if (pass) {
        const left = formatPassLeft(pass.unlockedUntil) || 'Active';
        const expiring = isPassExpiringSoon(pass.unlockedUntil);
        statusBadge = `<span class="pass-countdown${expiring ? ' expiring' : ''}">${escapeHtml(left)}</span>`;
      } else if (cost > 0) {
        statusBadge = `<button class="btn btn-sm" data-unlock-model="${escapeHtml(m.id)}" type="button">Unlock</button>`;
      }
      const pickBadge = isSelected
        ? '<span class="badge badge-accent">Selected</span>'
        : '';
      return `
      <div class="setting-row" data-pick-model="${escapeHtml(m.id)}">
        <div>
          <div class="setting-label">${escapeHtml(m.name || m.id)}</div>
          <div class="setting-detail">${escapeHtml(m.description || m.id)}${m.contextWindow ? ` · ${formatTokens(m.contextWindow)} ctx` : ''}</div>
        </div>
        <div class="model-row-right">
          ${costBadge}
          ${statusBadge}
          ${pickBadge}
        </div>
      </div>`;
    }).join('')
    : '<div class="setting-detail" style="padding:12px;">Sign in to load Gatita models.</div>';

  const autoRow = `
    <div class="modal-divider"></div>
    <div class="setting-row" id="toggleAutoUnlockRow">
      <div>
        <div class="setting-label">Auto-unlock models next time</div>
        <div class="setting-detail">Automatically spend Creds when sending with a locked model</div>
      </div>
      <span class="switch ${autoUnlock ? 'on' : ''}"></span>
    </div>
  `;

  openModal({
    title: 'Gatita Models',
    subtitle: creds ? `${formatCreds(creds.balance)} available` : (currentModel().name || curId),
    bodyHtml: listHtml + autoRow,
    footer: '1-hour unlimited passes · Click a model to select · Esc to close',
    onBind: (body, signal) => {
      body.addEventListener('click', async (e) => {
        if (e.target.closest('#toggleAutoUnlockRow')) {
          await updateConfig({ autoUnlockModels: !state.config.autoUnlockModels });
          openModelsModal();
          return;
        }
        const unlockBtn = e.target.closest('[data-unlock-model]');
        if (unlockBtn) {
          e.stopPropagation();
          const id = unlockBtn.dataset.unlockModel;
          const model = state.models.find((m) => m.id === id);
          if (!model) return;
          const balance = getCredsInfo()?.balance ?? 0;
          openUnlockPassModal({
            model,
            cost: Number(model.passCost ?? 0),
            balance,
            onUnlocked: async () => {
              await updateConfig({ defaultModel: id });
              if (state.activeChatId) {
                await api(`/api/chats/${encodeURIComponent(state.activeChatId)}`, { method: 'PATCH', body: { model: id } });
              }
              await refreshBootstrap();
              showToast(`Unlocked ${model.name} for 1 hour!`);
            },
          });
          return;
        }
        const row = e.target.closest('[data-pick-model]');
        if (!row) return;
        const id = row.dataset.pickModel;
        await updateConfig({ defaultModel: id });
        if (state.activeChatId) {
          await api(`/api/chats/${encodeURIComponent(state.activeChatId)}`, { method: 'PATCH', body: { model: id } });
        }
        await refreshBootstrap();
        closeModal();
        showToast(`Model set to ${state.models.find((m) => m.id === id)?.name || id}`);
      }, { signal });
    },
  });
}

function openUnlockPassModal({ model, cost, balance, onUnlocked }) {
  const creds = getCredsInfo();
  const currentBalance = Math.max(0, Math.trunc(Number(balance ?? creds?.balance ?? 0)));
  const passCost = Math.max(0, Math.trunc(Number(cost ?? model?.passCost ?? 0)));
  const canAfford = currentBalance >= passCost;
  const modelName = model?.name || model?.id || 'this model';
  const afterBalance = Math.max(0, currentBalance - passCost);
  const canClaimDaily = Boolean(creds?.canClaimDaily);

  openModal({
    title: canAfford ? `Unlock ${modelName}` : 'Not enough Creds',
    subtitle: `${formatPassCost(passCost)} · unlimited messages for 60m`,
    bodyHtml: canAfford
      ? `
        <div class="setting-detail" style="margin-bottom:10px;color:var(--text);">
          Unlock <strong>${escapeHtml(modelName)}</strong> for 1 hour (${escapeHtml(formatCreds(passCost))})?
        </div>
        <div class="unlock-summary-card">
          <div class="unlock-summary-row"><span>Pass duration</span><strong>1 hour (unlimited)</strong></div>
          <div class="unlock-summary-row"><span>Cost</span><strong>${escapeHtml(formatCreds(passCost))}</strong></div>
          <div class="unlock-summary-row"><span>Balance after unlock</span><strong>${escapeHtml(formatCreds(currentBalance))} -> ${escapeHtml(formatCreds(afterBalance))}</strong></div>
        </div>
        <label class="unlock-checkbox-row">
          <input type="checkbox" id="autoUnlockCheckbox" ${state.config.autoUnlockModels ? 'checked' : ''} />
          <span>Auto-unlock next time</span>
        </label>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button class="btn" id="cancelUnlockBtn" type="button">Cancel</button>
          <button class="btn btn-primary" id="confirmUnlockBtn" type="button">Unlock (${escapeHtml(formatCreds(passCost))})</button>
        </div>
      `
      : `
        <div class="setting-detail" style="margin-bottom:12px;color:var(--text);">
          You need <strong>${escapeHtml(formatCreds(passCost))}</strong> to unlock <strong>${escapeHtml(modelName)}</strong> for 1 hour, and you currently have <strong>${escapeHtml(formatCreds(currentBalance))}</strong>.
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;">
          ${canClaimDaily ? `<button class="btn btn-primary" id="unlockClaimDailyBtn" type="button">Claim +${creds.dailyGrant} Daily Creds</button>` : ''}
          <button class="btn" id="switchLightBtn" type="button">Switch to Gatita Light (Free)</button>
          <button class="btn" id="unlockUpgradeBtn" type="button">Upgrade Plan ↗</button>
        </div>
      `,
    footer: 'Esc to close',
    onBind: (body, signal) => {
      $('cancelUnlockBtn')?.addEventListener('click', closeModal, { signal });
      $('unlockUpgradeBtn')?.addEventListener('click', () => {
        openExternalUrl('https://gatita.tech/api#plan');
      }, { signal });
      $('switchLightBtn')?.addEventListener('click', async () => {
        await updateConfig({ defaultModel: 'gatita-light' });
        if (state.activeChatId) {
          await api(`/api/chats/${encodeURIComponent(state.activeChatId)}`, { method: 'PATCH', body: { model: 'gatita-light' } });
        }
        await refreshBootstrap();
        closeModal();
        showToast('Switched to Gatita Light (Free).');
      }, { signal });
      $('unlockClaimDailyBtn')?.addEventListener('click', async () => {
        await claimDailyCredsFromUi();
        const freshBalance = getCredsInfo()?.balance ?? 0;
        openUnlockPassModal({ model, cost: passCost, balance: freshBalance, onUnlocked });
      }, { signal });
      $('confirmUnlockBtn')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Unlocking…';
        try {
          const wantsAuto = Boolean($('autoUnlockCheckbox')?.checked);
          if (wantsAuto !== Boolean(state.config.autoUnlockModels)) {
            await updateConfig({ autoUnlockModels: wantsAuto });
          }
          const res = await api('/api/passes/unlock', { method: 'POST', body: { modelId: model.id } });
          if (res.me) state.me = res.me;
          if (Array.isArray(res.models)) state.models = res.models;
          renderHeader();
          closeModal();
          if (typeof onUnlocked === 'function') await onUnlocked(res);
        } catch (err) {
          btn.disabled = false;
          btn.textContent = `Unlock (${formatCreds(passCost)})`;
          showToast(err.message, 'danger');
        }
      }, { signal });
    },
  });
}

function openRequiredUpdateModal(details = {}) {
  state.updateRequired = details;
  const minVer = details.minVersion || details.latestVersion || 'latest';
  const curVer = details.currentVersion || state.version;
  const downloadUrl = details.desktopUrl || details.downloadUrl || 'https://github.com/gatitotech/studio-desktop/releases';
  openModal({
    title: 'Update Required',
    subtitle: `v${curVer} -> v${minVer}`,
    bodyHtml: `
      <div class="setting-detail" style="margin-bottom:12px;color:var(--text);">
        ${escapeHtml(details.message || `Gatita Studio v${minVer} is required to continue using the Creds economy and 1-hour model passes.`)}
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;">
        <button class="btn btn-primary" id="reqUpdateDownloadBtn" type="button">Download Update ↗</button>
      </div>
    `,
    footer: 'Update Gatita Studio to reconnect',
    onBind: (body, signal) => {
      $('reqUpdateDownloadBtn')?.addEventListener('click', () => {
        openExternalUrl(downloadUrl);
      }, { signal });
    },
  });
}

function openLoginModal(initialMode = 'credentials') {
  let mode = initialMode;
  const render = () => {
    openModal({
      title: 'account',
      subtitle: state.authenticated ? `signed in as ${state.me?.user?.email || ''}` : 'sign in to Gatita',
      bodyHtml: `
        <div class="segmented" style="align-self:flex-start;margin-bottom:6px;">
          <button class="seg-btn ${mode === 'credentials' ? 'active' : ''}" data-login-mode="credentials">Email &amp; Password</button>
          <button class="seg-btn ${mode === 'token' ? 'active' : ''}" data-login-mode="token">API Key</button>
        </div>
        ${mode === 'credentials' ? `
          <input class="field-input" id="loginEmail" type="email" placeholder="Email" value="${escapeHtml(state.me?.user?.email || state.savedEmail || '')}" />
          <input class="field-input" id="loginPassword" type="password" placeholder="Password" />
        ` : `
          <input class="field-input" id="loginToken" type="password" placeholder="Paste your Gatita API key (gt_…)" />
        `}
        <div id="loginError" class="setting-detail" style="color:var(--danger);"></div>
        <div style="display:flex;gap:8px;justify-content:space-between;margin-top:6px;">
          ${state.authenticated ? '<button class="btn btn-danger" id="logoutBtn">Sign out</button>' : '<span></span>'}
          <button class="btn btn-primary" id="loginSubmitBtn">Sign in</button>
        </div>
      `,
      footer: 'credentials stay on your machine · esc close',
      onBind: (body) => {
        body.querySelectorAll('[data-login-mode]').forEach((btn) => {
          btn.addEventListener('click', () => {
            mode = btn.dataset.loginMode;
            render();
          });
        });
        const submit = async () => {
          const errEl = $('loginError');
          errEl.textContent = '';
          const btn = $('loginSubmitBtn');
          btn.disabled = true;
          btn.textContent = 'Signing in…';
          try {
            const payload = mode === 'token'
              ? { mode: 'token', token: $('loginToken').value.trim() }
              : { mode: 'credentials', email: $('loginEmail').value.trim(), password: $('loginPassword').value };
            const boot = await api('/api/auth/login', { method: 'POST', body: payload });
            applyBootstrap(boot);
            closeModal();
            showToast(`Signed in as ${state.me?.user?.displayName || state.me?.user?.email || 'Gatita user'}.`);
          } catch (err) {
            errEl.textContent = err.message;
            btn.disabled = false;
            btn.textContent = 'Sign in';
          }
        };
        $('loginSubmitBtn')?.addEventListener('click', submit);
        body.querySelectorAll('input').forEach((inp) => {
          inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
        });
        $('logoutBtn')?.addEventListener('click', async () => {
          const boot = await api('/api/auth/logout', { method: 'POST' });
          applyBootstrap(boot);
          closeModal();
          showToast('Signed out.', 'warning');
        });
        setTimeout(() => {
          const target = mode === 'token' ? $('loginToken') : ($('loginEmail').value ? $('loginPassword') : $('loginEmail'));
          target?.focus();
        }, 30);
      },
    });
  };
  render();
}

async function openUsageModal() {
  openModal({
    title: 'Creds & Passes',
    subtitle: 'loading…',
    bodyHtml: '<div class="setting-detail">Fetching Creds balance and active passes…</div>',
  });
  try {
    const data = await api('/api/creds');
    if (data.me) state.me = data.me;
    if (Array.isArray(data.models)) state.models = data.models;
    renderHeader();

    const creds = data.creds || getCredsInfo() || {};
    const balance = Math.max(0, Math.trunc(Number(creds.balance || 0)));
    const maxBalance = Math.max(50, Math.trunc(Number(creds.maxBalance || 5000)));
    const planName = state.me?.plan?.displayName || 'Free';
    const dailyGrant = Number(creds.dailyGrant || state.me?.plan?.dailyCreds || 5);
    const monthlyGrant = Number(creds.monthlyGrant || state.me?.plan?.monthlyCreds || 0);
    const activePasses = Array.isArray(creds.activePasses)
      ? creds.activePasses.filter((p) => Number(p.unlockedUntil) > Date.now())
      : [];
    const transactions = Array.isArray(creds.transactions) ? creds.transactions : [];

    const claimActionHtml = creds.canClaimDaily
      ? `<button class="btn btn-primary" id="modalDailyClaimBtn" type="button">Claim +${dailyGrant} Creds</button>`
      : creds.atCap
        ? `<span class="badge badge-warn">Max ${maxBalance.toLocaleString()}</span>`
        : '<span class="badge badge-off">Claimed today</span>';

    const heroHtml = `
      <div class="creds-hero-card">
        <div>
          <div class="creds-hero-balance">${escapeHtml(formatCreds(balance))}</div>
          <div class="creds-hero-cap">Cap: ${maxBalance.toLocaleString()} Creds · +${dailyGrant}/day${monthlyGrant > 0 ? ` · +${monthlyGrant.toLocaleString()}/mo` : ''}</div>
        </div>
        ${claimActionHtml}
      </div>
    `;

    const passesHtml = `
      <div class="modal-section-label">Active 1-Hour Passes</div>
      ${activePasses.length
        ? activePasses.map((p) => {
          const mod = state.models.find((m) => m.id === p.modelId);
          const left = formatPassLeft(p.unlockedUntil) || 'Active';
          const expiring = isPassExpiringSoon(p.unlockedUntil);
          return `<div class="setting-row static">
            <div>
              <div class="setting-label">${escapeHtml(mod?.name || p.modelId)}</div>
              <div class="setting-detail">Unlimited messages until ${new Date(p.unlockedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
            </div>
            <span class="pass-countdown${expiring ? ' expiring' : ''}">${escapeHtml(left)}</span>
          </div>`;
        }).join('')
        : '<div class="setting-detail" style="padding:4px 2px 10px;">No paid passes active right now. Gatita Light is always free.</div>'}
    `;

    const txHtml = `
      <div class="modal-divider"></div>
      <div class="modal-section-label">Recent Cred Activity</div>
      ${transactions.length
        ? `<div class="cred-tx-list">${transactions.slice(0, 12).map((tx) => {
          const amt = Math.trunc(Number(tx.amount || 0));
          const sign = amt > 0 ? '+' : '';
          const cls = amt >= 0 ? 'pos' : 'neg';
          return `<div class="cred-tx-row">
            <span>${escapeHtml(formatTxReason(tx))}</span>
            <span class="cred-tx-amount ${cls}">${sign}${amt}</span>
          </div>`;
        }).join('')}</div>`
        : '<div class="setting-detail">No Cred transactions yet.</div>'}
    `;

    openModal({
      title: 'Creds & Passes',
      subtitle: planName,
      bodyHtml: heroHtml + passesHtml + txHtml,
      footer: 'Daily Creds reset at midnight UTC · Esc to close',
      onBind: (body, signal) => {
        $('modalDailyClaimBtn')?.addEventListener('click', async () => {
          await claimDailyCredsFromUi();
          openUsageModal();
        }, { signal });
      },
    });
  } catch (err) {
    openModal({ title: 'Creds & Passes', bodyHtml: `<div class="setting-detail" style="color:var(--danger);">${escapeHtml(err.message)}</div>` });
  }
}

function tauriInvoke() {
  return window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke || null;
}

let computerOverlayActive = false;
let overlayPreviewTimers = [];

function clearOverlayPreviewTimers() {
  for (const id of overlayPreviewTimers) clearTimeout(id);
  overlayPreviewTimers = [];
}

async function previewComputerOverlay() {
  const invoke = tauriInvoke();
  if (!invoke) {
    showToast('Overlay preview is only available inside the desktop app.', 'warning');
    return;
  }
  clearOverlayPreviewTimers();
  try {
    computerOverlayActive = true;
    await invoke('computer_overlay_start');
    showToast('Overlay preview running — press Esc anytime to cancel.', 'warning');
    const step = (delayMs, payload) => {
      const tid = setTimeout(() => {
        if (!computerOverlayActive) return;
        invoke('computer_overlay_event', { payload }).catch(() => {});
      }, delayMs);
      overlayPreviewTimers.push(tid);
    };
    step(120, { type: 'status', label: 'Previewing overlay' });
    step(260, { type: 'move', nx: 280, ny: 340, durationMs: 420 });
    step(820, { type: 'click', nx: 280, ny: 340, button: 'left', count: 1 });
    step(1180, { type: 'drag', fromNx: 280, fromNy: 340, toNx: 680, toNy: 560, durationMs: 650 });
    step(2050, { type: 'move', nx: 520, ny: 460, durationMs: 420 });
    step(2550, { type: 'key', keys: 'CMD+SPACE' });
    step(3100, { type: 'type', characters: 12, preview: 'hello gatita' });
    step(4200, { type: 'move', nx: 720, ny: 300, durationMs: 500 });
    step(5100, { type: 'click', nx: 720, ny: 300, button: 'left', count: 2 });
    step(5900, { type: 'gesture', points: [{ nx: 720, ny: 300 }, { nx: 560, ny: 620 }, { nx: 320, ny: 480 }], durationMs: 850 });
    step(7100, { type: 'move', nx: 500, ny: 500, durationMs: 450 });
    const stopTid = setTimeout(() => {
      if (!computerOverlayActive) return;
      computerOverlayActive = false;
      invoke('computer_overlay_stop').catch(() => {});
    }, 8500);
    overlayPreviewTimers.push(stopTid);
  } catch (err) {
    computerOverlayActive = false;
    console.error('Overlay preview failed:', err);
    showToast(`Overlay error: ${err?.message || err}`, 'danger');
  }
}

async function openComputerSetupModal() {
  try { localStorage.setItem('gatita_setup_seen', '1'); } catch { /* ignore */ }
  const inTauri = Boolean(tauriInvoke());
  const isMac = state.platform === 'darwin' || document.body.classList.contains('platform-macos');
  const isLinux = state.platform === 'linux' || document.body.classList.contains('platform-linux');

  const renderSetup = (perm) => {
    const p = perm?.permissions || {};
    const ready = Boolean(perm?.ready);
    const hasScreen = Boolean(p.screenRecording);
    const hasAccess = Boolean(p.accessibility);
    const compOn = Boolean(state.config.computerUse);

    let stepsHtml = '';
    if (isMac) {
      const grantedCount = (hasScreen ? 1 : 0) + (hasAccess ? 1 : 0);
      stepsHtml = `
        <div class="modal-section-label">macOS Permissions (${grantedCount}/2 granted)</div>
        <div class="setting-row static">
          <div>
            <div class="setting-label">1. Screen Recording</div>
            <div class="setting-detail">Lets Gatita capture your screen and specific background app windows</div>
          </div>
          ${hasScreen
            ? '<span class="badge badge-on">✓ Granted</span>'
            : '<button class="btn btn-primary" type="button" data-grant-perm="screenRecording">Grant access</button>'}
        </div>
        <div class="setting-row static">
          <div>
            <div class="setting-label">2. Accessibility</div>
            <div class="setting-detail">Lets Gatita click, drag, type, press shortcuts, and target background apps</div>
          </div>
          ${hasAccess
            ? '<span class="badge badge-on">✓ Granted</span>'
            : '<button class="btn btn-primary" type="button" data-grant-perm="accessibility">Grant access</button>'}
        </div>
        ${!hasScreen ? '<div class="setting-detail" style="padding:2px 6px;color:var(--muted);">Tip: macOS may ask you to quit &amp; reopen Gatita Studio once after toggling Screen Recording on.</div>' : ''}
      `;
    } else if (isLinux) {
      const tools = perm?.tools || {};
      stepsHtml = `
        <div class="modal-section-label">Linux Desktop Tools (${escapeHtml(perm?.sessionType || 'x11')})</div>
        <div class="setting-row static">
          <div>
            <div class="setting-label">1. Screenshot tool</div>
            <div class="setting-detail">${tools.screenshot ? `Detected: <code>${escapeHtml(tools.screenshot)}</code>` : 'Not found — install <code>maim</code> / <code>scrot</code> (X11) or <code>grim</code> (Wayland)'}</div>
          </div>
          ${hasScreen ? '<span class="badge badge-on">✓ Ready</span>' : '<span class="badge badge-danger">Missing</span>'}
        </div>
        <div class="setting-row static">
          <div>
            <div class="setting-label">2. Input automation tool</div>
            <div class="setting-detail">${tools.input ? `Detected: <code>${escapeHtml(tools.input)}</code>` : 'Not found — install <code>xdotool</code> (X11) or <code>ydotool</code> (Wayland)'}</div>
          </div>
          ${hasAccess ? '<span class="badge badge-on">✓ Ready</span>' : '<span class="badge badge-danger">Missing</span>'}
        </div>
        ${!ready && perm?.hint ? `<div class="setting-detail" style="padding:4px 6px;"><code>${escapeHtml(perm.hint)}</code></div>` : ''}
      `;
    } else {
      stepsHtml = `
        <div class="modal-section-label">Windows Permissions</div>
        <div class="setting-row static">
          <div>
            <div class="setting-label">Desktop &amp; background window control</div>
            <div class="setting-detail">Ready out of the box — Windows requires no extra privacy toggles</div>
          </div>
          <span class="badge badge-on">✓ Ready</span>
        </div>
      `;
    }

    const overlayStepHtml = inTauri ? `
      <div class="modal-divider"></div>
      <div class="modal-section-label">Visual Indicator &amp; Safety</div>
      <div class="setting-row static">
        <div>
          <div class="setting-label">Screen overlay &amp; global <code>Esc</code> cancel</div>
          <div class="setting-detail">Verify the orange edge vignette &amp; smooth Gatita cursor stay locked across Desktop, Mission Control, and Fullscreen apps</div>
        </div>
        <button class="btn" id="setupTestOverlayBtn" type="button">Test overlay</button>
      </div>` : '';

    const actionsHtml = `
      <div class="modal-divider"></div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:2px 4px;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${isMac && !ready ? '<button class="btn" id="setupGrantAllBtn" type="button">Open System Settings</button>' : ''}
          <button class="btn" id="setupRecheckBtn" type="button">Re-check</button>
        </div>
        <div style="display:flex;gap:8px;">
          ${!compOn && state.computerAvailable
            ? `<button class="btn btn-primary" id="setupEnableCompBtn" type="button">${ready ? 'Enable Computer Use' : 'Enable anyway'}</button>`
            : '<button class="btn btn-primary" id="setupDoneBtn" type="button">Done</button>'}
        </div>
      </div>
    `;

    const container = $('setupBodyContainer');
    if (container) {
      container.innerHTML = stepsHtml + overlayStepHtml + actionsHtml;
    }
    const subEl = $('modalSubtitle');
    if (subEl) {
      subEl.textContent = ready ? 'all permissions granted' : 'action needed';
    }
  };

  let currentPerm = null;
  let polling = false;
  const refreshPerm = async () => {
    if (polling) return;
    polling = true;
    try {
      const next = await api('/api/computer/permissions');
      const changed = JSON.stringify(next?.permissions) !== JSON.stringify(currentPerm?.permissions) || next?.ready !== currentPerm?.ready;
      currentPerm = next;
      if (changed) renderSetup(currentPerm);
    } catch {
      // Ignore transient check errors while modal is open.
    } finally {
      polling = false;
    }
  };

  openModal({
    title: 'App Setup & Permissions',
    subtitle: 'checking…',
    bodyHtml: '<div id="setupBodyContainer"><div class="setting-detail" style="padding:8px 4px;">Checking system permissions…</div></div>',
    footer: 'Updates automatically as you grant access · Esc to close',
    onBind: (body, signal) => {
      refreshPerm();
      const pollId = setInterval(() => {
        if (signal.aborted) {
          clearInterval(pollId);
          return;
        }
        refreshPerm();
      }, 1600);
      signal.addEventListener('abort', () => clearInterval(pollId), { once: true });

      body.addEventListener('click', async (e) => {
        const grantBtn = e.target.closest('[data-grant-perm]');
        if (grantBtn) {
          const permKey = grantBtn.dataset.grantPerm;
          grantBtn.disabled = true;
          grantBtn.textContent = 'Opening…';
          try {
            currentPerm = await api('/api/computer/permissions/request', { method: 'POST', body: { permission: permKey } });
            renderSetup(currentPerm);
            showToast('Opened System Settings — toggle Gatita Studio on.', 'warning');
          } catch (err) {
            showToast(err.message, 'danger');
            renderSetup(currentPerm);
          }
          return;
        }
        if (e.target.closest('#setupGrantAllBtn')) {
          try {
            currentPerm = await api('/api/computer/permissions/request', { method: 'POST', body: { permission: 'all' } });
            renderSetup(currentPerm);
            showToast('Opened System Settings Privacy pane.', 'warning');
          } catch (err) {
            showToast(err.message, 'danger');
          }
          return;
        }
        if (e.target.closest('#setupRecheckBtn')) {
          currentPerm = null;
          await refreshPerm();
          showToast(currentPerm?.ready ? 'All permissions granted!' : 'Permissions refreshed.');
          return;
        }
        if (e.target.closest('#setupTestOverlayBtn')) {
          previewComputerOverlay();
          return;
        }
        if (e.target.closest('#setupEnableCompBtn')) {
          try {
            await updateConfig({ computerUse: true });
            showToast('Computer use enabled.', 'success');
            closeModal();
          } catch (err) {
            showToast(err.message, 'danger');
          }
          return;
        }
        if (e.target.closest('#setupDoneBtn')) {
          closeModal();
        }
      }, { signal });
    },
  });
}

function openComputerModal() {
  const on = Boolean(state.config.computerUse);
  const avail = Boolean(state.computerAvailable);
  const inTauri = Boolean(tauriInvoke());
  const isMac = state.platform === 'darwin' || document.body.classList.contains('platform-macos');
  const isLinux = state.platform === 'linux' || document.body.classList.contains('platform-linux');
  const platformNote = isMac
    ? '<div class="setting-detail">• <b>Background &amp; window capture:</b> Captures specific app windows even behind other windows, and can target background apps via PID events without stealing focus.</div>'
    : isLinux
      ? '<div class="setting-detail">• <b>Linux tools:</b> Uses <code>maim</code>/<code>scrot</code> + <code>xdotool</code> on X11 (supports window capture &amp; background targeting), or <code>grim</code> + <code>ydotool</code> on Wayland.</div>'
      : '<div class="setting-detail">• <b>Background &amp; window capture:</b> Captures covered app windows via DWM <code>PrintWindow</code> and can target background windows via <code>PostMessage</code> without stealing focus.</div>';
  const overlayRowHtml = inTauri ? `
      <div class="modal-divider"></div>
      <div class="setting-row static">
        <div>
          <div class="setting-label">Screen overlay &amp; Gatita cursor</div>
          <div class="setting-detail">Preview the subtle orange edge vignette, smoothly interpolated Gatita pointer, and global <code>Esc</code> cancel</div>
        </div>
        <button class="btn" id="compTestOverlayBtn" type="button">Test overlay</button>
      </div>` : '';
  const setupRowHtml = avail ? `
      <div class="modal-divider"></div>
      <div class="setting-row" id="compSetupRow">
        <div>
          <div class="setting-label">App setup &amp; permissions</div>
          <div class="setting-detail" id="compPermSummary">Checking OS permissions…</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="badge badge-off" id="compPermBadge">Checking</span>
          <span class="kbd">Setup →</span>
        </div>
      </div>` : '';
  openModal({
    title: 'Computer Use',
    subtitle: avail ? (on ? 'enabled' : 'disabled') : 'unavailable',
    bodyHtml: `
      <div class="setting-row ${avail ? '' : 'static'}" id="compToggleRow">
        <div>
          <div class="setting-label">Desktop control</div>
          <div class="setting-detail">${avail ? 'Dedicated server computer-use specialist model orchestrating high-res screenshots, 0–1000 rulers, zoom regions, app targeting, and gestures' : 'Computer use helper is unavailable on this system'}</div>
        </div>
        ${avail ? `<span class="switch ${on ? 'on' : ''}"></span>` : '<span class="badge badge-off">Unavailable</span>'}
      </div>${setupRowHtml}${overlayRowHtml}
      <div class="modal-divider"></div>
      <div class="setting-row static" style="flex-direction:column;align-items:flex-start;gap:6px;">
        <div class="setting-label">Capabilities</div>
        <div class="setting-detail">• <b>Orchestrator &amp; specialist:</b> Your active model plans and communicates with the dedicated desktop specialist via <code>computer_use</code>.</div>
        <div class="setting-detail">• <b>All screen sizes &amp; DPI:</b> High-res screenshots with non-occluding <code>0–1000</code> 4-edge rulers, zoom regions, and per-app window screenshots.</div>
        <div class="setting-detail">• <b>App targeting &amp; gestures:</b> Focus/open or interact with apps in the background, plus smooth drag, swipe, and waypoint gestures with user cursor preservation.</div>
        ${platformNote}
      </div>
      <div class="modal-divider"></div>
      <div class="setting-row static" style="flex-direction:column;align-items:flex-start;gap:6px;">
        <div class="setting-label">Safety</div>
        <div class="setting-detail">Every computer action asks for your explicit approval before executing unless you allow the <code>computer</code> group in Tool Approvals. Press <code>Esc</code> anytime to cancel active control.</div>
      </div>
    `,
    footer: 'Click toggle to enable/disable · /setup for permissions · Esc to close',
    onBind: (body, signal) => {
      $('compTestOverlayBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        previewComputerOverlay();
      }, { signal });
      $('compSetupRow')?.addEventListener('click', () => openComputerSetupModal(), { signal });
      if (!avail) return;
      api('/api/computer/permissions').then((perm) => {
        if (signal.aborted) return;
        const badge = $('compPermBadge');
        const summary = $('compPermSummary');
        if (badge) {
          badge.className = `badge ${perm.ready ? 'badge-on' : 'badge-accent'}`;
          badge.textContent = perm.ready ? '✓ Ready' : 'Setup needed';
        }
        if (summary) {
          summary.textContent = perm.ready
            ? 'Screen capture & input permissions granted'
            : (isMac ? 'Grant Screen Recording & Accessibility in one click' : 'Install required desktop helper tools');
        }
      }).catch(() => {});
      $('compToggleRow')?.addEventListener('click', async () => {
        try {
          const next = !state.config.computerUse;
          await updateConfig({ computerUse: next });
          showToast(`Computer use ${next ? 'enabled' : 'disabled'}.`, next ? 'warning' : 'success');
          if (next) {
            const perm = await api('/api/computer/permissions').catch(() => null);
            if (perm && !perm.ready) {
              openComputerSetupModal();
              return;
            }
          }
          openComputerModal();
        } catch (err) {
          showToast(err.message, 'danger');
        }
      }, { signal });
    },
  });
}

async function openUpdatesModal() {
  openModal({
    title: 'Updates',
    subtitle: `Desktop v${state.version}`,
    bodyHtml: '<div class="setting-detail" style="padding:8px 4px;">Checking for Desktop and CLI updates…</div>',
    footer: 'Esc to close',
  });
  try {
    const info = await api('/api/update/check');
    state.updateStatus = info;
    renderHeader();

    const desk = info.desktopUpdate || {};
    const cli = info.cliUpdate || {};
    openModal({
      title: 'Updates',
      subtitle: `Desktop v${info.currentVersion} · CLI v${info.cliVersion}`,
      bodyHtml: `
        <div class="modal-section-label">Desktop App</div>
        <div class="setting-row static">
          <div>
            <div class="setting-label">${desk.available ? `Gatita Studio Desktop v${escapeHtml(desk.latestVersion)} available` : `Desktop is up to date (v${escapeHtml(info.currentVersion)})`}</div>
            <div class="setting-detail">${desk.available ? escapeHtml(desk.assetName || 'Download installer from GitHub Releases') : escapeHtml(desk.error || 'No newer release found on gatitotech/studio-desktop')}</div>
          </div>
          ${desk.available ? `<button class="btn btn-primary" id="installDesktopUpdateBtn">Download ↗</button>` : '<span class="badge badge-on">Latest</span>'}
        </div>

        <div class="modal-divider"></div>
        <div class="modal-section-label">Gatita Studio CLI</div>
        <div class="setting-row static">
          <div>
            <div class="setting-label">${cli.available ? `CLI v${escapeHtml(cli.latestVersion)} available` : `CLI is up to date (v${escapeHtml(info.cliVersion)})`}</div>
            <div class="setting-detail">${cli.available ? `Size: ${escapeHtml(cli.size || 'package')} · verifies SHA-256 checksum` : escapeHtml(cli.error || 'Latest CLI version installed')}</div>
          </div>
          ${cli.available ? `<button class="btn btn-primary" id="installCliUpdateBtn">Install</button>` : '<span class="badge badge-on">Latest</span>'}
        </div>
      `,
      footer: 'Updates check HTTPS releases cleanly · Esc to close',
      onBind: (body, signal) => {
        $('installDesktopUpdateBtn')?.addEventListener('click', async () => {
          try {
            await api('/api/update/install', { method: 'POST', body: { kind: 'desktop', url: desk.downloadUrl || desk.releaseUrl } });
            showToast('Opened installer download in browser.');
          } catch (err) {
            showToast(err.message, 'danger');
          }
        }, { signal });
        $('installCliUpdateBtn')?.addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.textContent = 'Installing…';
          try {
            const res = await api('/api/update/install', { method: 'POST', body: { kind: 'cli' } });
            showToast(`CLI updated to ${res.latestVersion || 'latest'}. Restart to use.`);
            openUpdatesModal();
          } catch (err) {
            btn.disabled = false;
            btn.textContent = 'Install';
            showToast(err.message, 'danger');
          }
        }, { signal });
      },
    });
  } catch (err) {
    openModal({
      title: 'Updates',
      bodyHtml: `<div class="setting-detail" style="color:var(--danger);">${escapeHtml(err.message)}</div>`,
      footer: 'Esc to close',
    });
  }
}

async function openMcpModal({ autoDiscover = false } = {}) {
  const renderMcp = async (discoveredList = null) => {
    const data = await api('/api/mcp').catch(() => state.mcp);
    state.mcp = data;
    renderSidebar();

    const serversHtml = data.servers?.length
      ? data.servers.map((srv) => `
        <div class="setting-row static">
          <div>
            <div class="setting-label">${escapeHtml(srv.name)}</div>
            <div class="setting-detail">${srv.tools?.length || 0} tool${srv.tools?.length === 1 ? '' : 's'} connected</div>
          </div>
          <button class="btn btn-danger" style="height:30px;padding:0 12px;font-size:12px;" data-mcp-rm="${escapeHtml(srv.name)}">Remove</button>
        </div>
      `).join('')
      : '<div class="empty-hint">No MCP servers connected yet.</div>';

    const errorsHtml = data.errors?.length
      ? data.errors.map((e) => `<div class="setting-detail" style="color:var(--danger);padding:4px 12px;">${escapeHtml(e.server)}: ${escapeHtml(e.message)}</div>`).join('')
      : '';

    const discHtml = Array.isArray(discoveredList)
      ? `<div class="modal-divider"></div><div class="modal-section-label">Discovered on localhost</div>${
        discoveredList.length
          ? discoveredList.map((d, i) => `
            <div class="setting-row static">
              <div>
                <div class="setting-label">${escapeHtml(d.serverName || d.name || d.url || d.command || 'Server')}</div>
                <div class="setting-detail">${escapeHtml(d.url || d.command || '')}</div>
              </div>
              ${d.url ? `<button class="btn" style="height:28px;font-size:12px;" data-mcp-pick="${i}">Connect</button>` : ''}
            </div>
          `).join('')
          : '<div class="empty-hint">No local HTTP MCP servers found.</div>'
      }`
      : '';

    openModal({
      title: 'MCP Servers',
      subtitle: `${data.servers?.length || 0} connected`,
      bodyHtml: `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:0 4px 4px;">
          <span class="modal-section-label" style="padding:0;">Connected</span>
          <button class="btn" id="mcpDiscoverBtn" style="height:30px;font-size:12px;">Discover localhost</button>
        </div>
        ${serversHtml}
        ${errorsHtml}
        ${discHtml}
        <div class="modal-divider"></div>
        <div class="modal-section-label">Add MCP Server</div>
        <input class="field-input" id="mcpNameInput" placeholder="Name (e.g. github, postgres)" />
        <input class="field-input" id="mcpTargetInput" placeholder="HTTP URL (https://…) OR stdio command (e.g. npx -y @modelcontextprotocol/server-github)" />
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
          <button class="btn btn-primary" id="mcpAddBtn">Connect server</button>
        </div>
      `,
      footer: 'Saves to ~/.gatita/mcp.json · Esc to close',
      onBind: (body, signal) => {
        $('mcpDiscoverBtn')?.addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.textContent = 'Scanning…';
          try {
            const res = await api('/api/mcp/discover', { method: 'POST' });
            const urls = Array.isArray(res.discovered?.urls) ? res.discovered.urls : Array.isArray(res.discovered) ? res.discovered : [];
            renderMcp(urls);
          } catch (err) {
            showToast(err.message, 'danger');
            renderMcp([]);
          }
        }, { signal });

        $('mcpAddBtn')?.addEventListener('click', async (e) => {
          const name = $('mcpNameInput').value.trim();
          const target = $('mcpTargetInput').value.trim();
          if (!name || !target) return showToast('Enter both a name and URL or command.', 'warning');
          const btn = e.currentTarget;
          btn.disabled = true;
          btn.textContent = 'Connecting…';
          try {
            const payload = /^https?:\/\//i.test(target)
              ? { name, url: target }
              : (() => {
                const parts = target.split(/\s+/);
                return { name, command: parts[0], args: parts.slice(1) };
              })();
            await api('/api/mcp/add', { method: 'POST', body: payload });
            showToast(`Connected MCP server "${name}".`);
            renderMcp();
          } catch (err) {
            btn.disabled = false;
            btn.textContent = 'Connect server';
            showToast(err.message, 'danger');
          }
        }, { signal });

        body.addEventListener('click', async (e) => {
          const rm = e.target.closest('[data-mcp-rm]');
          if (rm) {
            await api(`/api/mcp/${encodeURIComponent(rm.dataset.mcpRm)}`, { method: 'DELETE' });
            showToast(`Removed ${rm.dataset.mcpRm}.`, 'warning');
            renderMcp();
            return;
          }
          const pick = e.target.closest('[data-mcp-pick]');
          if (pick && discoveredList?.[Number(pick.dataset.mcpPick)]) {
            const d = discoveredList[Number(pick.dataset.mcpPick)];
            $('mcpNameInput').value = (d.serverName || 'local-mcp').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 30);
            $('mcpTargetInput').value = d.url || '';
          }
        }, { signal });
      },
    });
  };

  if (autoDiscover) {
    openModal({ title: 'MCP Servers', subtitle: 'scanning…', bodyHtml: '<div class="setting-detail">Scanning localhost for MCP servers…</div>' });
    const res = await api('/api/mcp/discover', { method: 'POST' }).catch(() => ({ discovered: { urls: [] } }));
    const urls = Array.isArray(res.discovered?.urls) ? res.discovered.urls : Array.isArray(res.discovered) ? res.discovered : [];
    await renderMcp(urls);
  } else {
    await renderMcp();
  }
}

function openSkillsModal(initialFilter = '') {
  const renderList = (query = '') => {
    const q = query.trim().toLowerCase();
    const list = q
      ? state.skills.filter((s) => s.name.toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q))
      : state.skills;
    const container = $('skillsList');
    if (!container) return;
    container.innerHTML = list.length
      ? list.map((s) => `
        <div class="skill-card">
          <div class="skill-card-head" data-toggle-next="1">
            <div>
              <div class="setting-label">@${escapeHtml(s.name)} <span class="badge badge-off" style="margin-left:6px;height:20px;font-size:10.5px;">${escapeHtml(s.source || 'skill')}</span></div>
              <div class="setting-detail">${escapeHtml(s.description || s.path || '')}</div>
            </div>
            <button class="btn" style="height:28px;padding:0 12px;font-size:12px;" data-insert-skill="${escapeHtml(s.name)}">Use</button>
          </div>
          <div class="skill-card-body ${list.length === 1 ? '' : 'hidden'}">${escapeHtml(s.content || '(No content)')}</div>
        </div>
      `).join('')
      : '<div class="empty-hint">No matching skills found.</div>';
  };

  openModal({
    title: 'Skills',
    subtitle: `${state.skills.length} loaded`,
    bodyHtml: `
      <div class="palette-search-bar">
        <svg class="palette-search-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.5" y2="16.5"/></svg>
        <input class="palette-input" id="skillSearchInput" placeholder="Filter skills…" value="${escapeHtml(initialFilter)}" autocomplete="off" />
      </div>
      <div id="skillsList" style="display:flex;flex-direction:column;gap:8px;"></div>
    `,
    footer: 'Click a skill to preview · Use to insert @skill · Esc to close',
    onBind: (body, signal) => {
      const inp = $('skillSearchInput');
      renderList(initialFilter);
      inp?.addEventListener('input', () => renderList(inp.value), { signal });
      body.addEventListener('click', (e) => {
        const useBtn = e.target.closest('[data-insert-skill]');
        if (useBtn) {
          e.stopPropagation();
          const name = useBtn.dataset.insertSkill;
          closeModal();
          const comp = $('composerInput');
          comp.value = `${comp.value}${comp.value && !comp.value.endsWith(' ') ? ' ' : ''}@${name} `;
          autoResizeComposer();
          comp.focus();
          return;
        }
        const toggle = e.target.closest('[data-toggle-next]');
        if (toggle && toggle.nextElementSibling) {
          toggle.nextElementSibling.classList.toggle('hidden');
        }
      }, { signal });
      setTimeout(() => inp?.focus(), 20);
    },
  });
}

function openPluginsModal() {
  const html = state.plugins?.length
    ? state.plugins.map((p) => `
      <div class="setting-row static" style="flex-direction:column;align-items:flex-start;gap:4px;">
        <div class="setting-label">${escapeHtml(p.name)} ${p.version ? `<span class="setting-detail">v${escapeHtml(p.version)}</span>` : ''}</div>
        <div class="setting-detail">${p.tools?.length || 0} tools · ${p.commands?.length || 0} commands</div>
      </div>
    `).join('')
    : '<div class="empty-hint">No plugins loaded in ~/.gatita/plugins or .gatita/plugins.</div>';
  openModal({
    title: 'Plugins',
    subtitle: `${state.plugins?.length || 0} loaded`,
    bodyHtml: html,
    footer: 'Esc to close',
  });
}

async function openTodosModal() {
  const bgTasks = await api('/api/tasks').then((r) => r.tasks).catch(() => state.tasks || []);
  state.tasks = bgTasks;
  const todosHtml = state.todos?.length
    ? state.todos.map((t) => {
      const mark = t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '◐' : '○';
      return `<div class="todo-item-row ${t.status === 'completed' ? 'completed' : ''}">
        <span style="color:${t.status === 'completed' ? 'var(--success)' : t.status === 'in_progress' ? 'var(--accent)' : 'var(--muted)'};">${mark}</span>
        <span style="flex:1;">${escapeHtml(t.content)}</span>
      </div>`;
    }).join('')
    : '<div class="empty-hint">No checklist items in this chat.</div>';

  const bgHtml = bgTasks.length
    ? `<div class="modal-divider"></div><div class="modal-section-label">Background Tasks</div>` + bgTasks.map((t) => `
      <div class="setting-row static">
        <div>
          <div class="setting-label">${escapeHtml(t.name)} <span class="badge badge-off">${escapeHtml(t.status)}</span></div>
          <div class="setting-detail">${escapeHtml(t.summary || t.id)}</div>
        </div>
        ${t.status === 'running' ? `<button class="btn btn-danger" style="height:28px;font-size:12px;" data-stop-task="${escapeHtml(t.id)}">Stop</button>` : ''}
      </div>
    `).join('')
    : '';

  openModal({
    title: 'Tasks & Progress',
    subtitle: `${state.todos.filter((t) => t.status === 'completed').length}/${state.todos.length} done`,
    bodyHtml: todosHtml + bgHtml,
    footer: 'Esc to close',
    onBind: (body, signal) => {
      body.addEventListener('click', async (e) => {
        const stopBtn = e.target.closest('[data-stop-task]');
        if (!stopBtn) return;
        await api(`/api/tasks/${encodeURIComponent(stopBtn.dataset.stopTask)}/stop`, { method: 'POST' });
        showToast('Task stopped.', 'warning');
        openTodosModal();
      }, { signal });
    },
  });
}

function openHelpModal() {
  openModal({
    title: 'Shortcuts & Commands',
    subtitle: `Gatita Studio v${state.version}`,
    bodyHtml: `
      <div class="modal-section-label">Keyboard Shortcuts</div>
      <div class="setting-row static"><span class="setting-label">Quick Actions Palette</span><span class="kbd">Ctrl P</span></div>
      <div class="setting-row static"><span class="setting-label">New Chat</span><span class="kbd">Ctrl N</span></div>
      <div class="setting-row static"><span class="setting-label">Settings</span><span class="kbd">Ctrl ,</span></div>
      <div class="setting-row static"><span class="setting-label">Switch Model</span><span class="kbd">Ctrl M</span></div>
      <div class="setting-row static"><span class="setting-label">Toggle Sidebar</span><span class="kbd">Ctrl B</span></div>
      <div class="setting-row static"><span class="setting-label">Toggle Plan / Build Mode</span><span class="kbd">Shift Tab</span></div>
      <div class="modal-divider"></div>
      <div class="modal-section-label">Slash Commands</div>
      <div class="setting-detail" style="padding:4px 12px;line-height:1.7;">
        <code>/creds</code> · <code>/claim</code> · <code>/computer</code> · <code>/update</code> · <code>/mcp</code> · <code>/skills</code> · <code>/plugins</code> · <code>/permissions</code> · <code>/init</code> · <code>/plan</code> · <code>/build</code> · <code>/goal</code> · <code>/timeout</code> · <code>/theme</code> · <code>/compact</code>
      </div>
    `,
    footer: 'Esc to close',
  });
}

function openWorkspaceModal() {
  openModal({
    title: 'workspace folder',
    subtitle: 'working directory for tools',
    bodyHtml: `
      <input class="field-input" id="cwdInput" value="${escapeHtml(state.cwd)}" placeholder="Enter full folder path…" />
      <div id="cwdError" class="setting-detail" style="color:var(--danger);"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px;">
        <button class="btn btn-primary" id="cwdSaveBtn">Set folder</button>
      </div>
    `,
    footer: 'enter confirm · esc close',
    onBind: () => {
      const save = async () => {
        try {
          const res = await api('/api/cwd', { method: 'POST', body: { cwd: $('cwdInput').value.trim() } });
          state.cwd = res.cwd;
          state.skills = res.skills || state.skills;
          renderAll();
          closeModal();
          showToast(`Workspace: ${state.cwd}`);
        } catch (err) {
          $('cwdError').textContent = err.message;
        }
      };
      $('cwdSaveBtn').addEventListener('click', save);
      $('cwdInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
      setTimeout(() => $('cwdInput').focus(), 30);
    },
  });
}

function openPaletteModal() {
  const allItems = [
    { tab: 'quick', ico: '+', label: 'New chat', hint: 'Ctrl N', run: () => createNewChat() },
    { tab: 'quick', ico: '◆', label: 'Switch model', hint: 'Ctrl M', run: () => openModelsModal() },
    { tab: 'quick', ico: '⚙', label: 'Settings', hint: 'Ctrl ,', run: () => openSettingsModal() },
    { tab: 'quick', ico: '◇', label: state.config.mode === 'plan' ? 'Switch to Build mode' : 'Switch to Plan mode', hint: 'Shift Tab', run: () => togglePlanMode() },
    { tab: 'quick', ico: '⌖', label: `Computer use (${state.config.computerUse ? 'on' : 'off'})`, hint: '/computer', run: () => openComputerModal() },
    { tab: 'quick', ico: '🛡', label: 'App setup & permissions', hint: '/setup', run: () => openComputerSetupModal() },
    { tab: 'quick', ico: '⏱', label: `Timeout (${state.config.chatTimeoutLabel || '180s'})`, hint: '/timeout', run: () => cycleTimeout() },
    { tab: 'workspace', ico: '⌂', label: 'Change workspace folder', hint: '/cwd', run: () => openWorkspaceModal() },
    { tab: 'workspace', ico: '🔌', label: `MCP servers (${state.mcp?.servers?.length || 0})`, hint: '/mcp', run: () => openMcpModal() },
    { tab: 'workspace', ico: '✦', label: `Browse skills (${state.skills.length})`, hint: '/skills', run: () => openSkillsModal() },
    { tab: 'workspace', ico: '◈', label: `Plugins (${state.plugins?.length || 0})`, hint: '/plugins', run: () => openPluginsModal() },
    { tab: 'workspace', ico: '✓', label: 'Tasks & progress', hint: '', run: () => openTodosModal() },
    { tab: 'workspace', ico: '📝', label: 'Create AGENTS.md', hint: '/init', run: () => handleSlashCommand('/init') },
    { tab: 'workspace', ico: '⇳', label: 'Compact conversation', hint: '/compact', run: () => compactChat() },
    { tab: 'workspace', ico: '◔', label: 'Creds & model passes', hint: '/creds', run: () => openUsageModal() },
    { tab: 'workspace', ico: '✦', label: 'Claim daily Creds', hint: '/claim', run: () => claimDailyCredsFromUi() },
    { tab: 'workspace', ico: '↑', label: 'Check for updates', hint: '/update', run: () => openUpdatesModal() },
    { tab: 'workspace', ico: '●', label: state.authenticated ? 'Account settings' : 'Sign in', hint: '/login', run: () => openLoginModal() },
    ...state.themeNames.map((t) => ({
      tab: 'appearance',
      ico: '◐',
      label: `${(THEME_SWATCHES[t]?.label || t)} theme`,
      hint: state.config.theme === t ? 'Active' : '',
      run: () => updateConfig({ theme: t }),
    })),
  ];

  let activeTab = 'quick';
  let selectedIdx = 0;

  const getFiltered = (query) => {
    const q = query.trim().toLowerCase();
    if (q) return allItems.filter((it) => it.label.toLowerCase().includes(q) || it.tab.includes(q));
    return allItems.filter((it) => it.tab === activeTab);
  };

  const renderList = (query = '') => {
    const matched = getFiltered(query);
    if (selectedIdx >= matched.length) selectedIdx = Math.max(0, matched.length - 1);
    const listEl = $('paletteList');
    if (!listEl) return;
    listEl.innerHTML = matched.map((it, idx) => `
      <div class="palette-item ${idx === selectedIdx ? 'selected' : ''}" data-pal-idx="${idx}">
        <div class="palette-left">
          <span class="palette-ico">${it.ico}</span>
          <span class="palette-name">${escapeHtml(it.label)}</span>
        </div>
        ${it.hint ? `<span class="kbd">${escapeHtml(it.hint)}</span>` : ''}
      </div>
    `).join('') || '<div class="empty-hint">No matching commands</div>';
    listEl._matched = matched;
  };

  openModal({
    title: 'Quick Actions',
    subtitle: '',
    bodyHtml: `
      <div class="palette-search-bar">
        <svg class="palette-search-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.5" y2="16.5"/></svg>
        <input class="palette-input" id="paletteSearch" placeholder="Type a command or search…" autocomplete="off" />
        <span class="kbd">ESC</span>
      </div>
      <div class="palette-tabs" id="paletteTabs">
        <button class="palette-tab active" data-ptab="quick">Quick</button>
        <button class="palette-tab" data-ptab="workspace">Workspace</button>
        <button class="palette-tab" data-ptab="appearance">Themes</button>
      </div>
      <div class="palette-list" id="paletteList"></div>
    `,
    footer: '↑↓ navigate · Enter run · Esc close',
    onBind: (body, signal) => {
      const inp = $('paletteSearch');
      const listEl = $('paletteList');
      const tabsEl = $('paletteTabs');
      renderList('');

      tabsEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-ptab]');
        if (!btn) return;
        activeTab = btn.dataset.ptab;
        selectedIdx = 0;
        tabsEl.querySelectorAll('.palette-tab').forEach((b) => b.classList.toggle('active', b === btn));
        renderList(inp.value);
      }, { signal });

      inp.addEventListener('input', () => {
        selectedIdx = 0;
        tabsEl.classList.toggle('hidden', Boolean(inp.value.trim()));
        renderList(inp.value);
      }, { signal });

      inp.addEventListener('keydown', (e) => {
        const matched = listEl._matched || [];
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (matched.length) {
            selectedIdx = (selectedIdx + 1) % matched.length;
            renderList(inp.value);
          }
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (matched.length) {
            selectedIdx = (selectedIdx - 1 + matched.length) % matched.length;
            renderList(inp.value);
          }
          return;
        }
        if (e.key === 'Enter' && matched[selectedIdx]) {
          e.preventDefault();
          closeModal();
          matched[selectedIdx].run();
        }
      }, { signal });

      listEl.addEventListener('click', (e) => {
        const row = e.target.closest('[data-pal-idx]');
        if (!row) return;
        const item = listEl._matched?.[Number(row.dataset.palIdx)];
        if (item) {
          closeModal();
          item.run();
        }
      }, { signal });

      setTimeout(() => inp.focus(), 20);
    },
  });
}

// Actions
function applyBootstrap(data) {
  Object.assign(state, data);
  renderAll({ scrollToBottom: true });
}

async function refreshBootstrap(chatId = state.activeChatId) {
  const query = chatId ? `?chatId=${encodeURIComponent(chatId)}` : '';
  const data = await api(`/api/bootstrap${query}`);
  applyBootstrap(data);
}

async function updateConfig(patch) {
  const res = await api('/api/config', { method: 'PATCH', body: patch });
  state.config = { ...state.config, ...res.config };
  renderAll();
}

async function togglePlanMode() {
  const next = state.config.mode === 'plan' ? 'build' : 'plan';
  await updateConfig({ mode: next });
  showToast(next === 'plan' ? 'Plan mode enabled.' : 'Build mode enabled.');
}

async function cycleTimeout() {
  const opts = state.timeoutOptions.map((o) => o.sec);
  const idx = opts.indexOf(Number(state.config.chatTimeoutSec));
  const next = opts[(idx + 1) % opts.length];
  await updateConfig({ chatTimeoutSec: next });
  showToast(`Gatita timeout: ${next === 0 ? 'unlimited' : `${next}s`}.`);
}

async function cycleTheme() {
  const idx = state.themeNames.indexOf(state.config.theme);
  const next = state.themeNames[(idx + 1) % state.themeNames.length];
  await updateConfig({ theme: next });
  showToast(`Theme: ${next}.`);
}

async function cycleReasoning() {
  const levels = currentModel().reasoningLevels?.length ? currentModel().reasoningLevels : ['off', 'low', 'max'];
  const cur = currentChat()?.reasoning || state.config.reasoning || 'off';
  const next = levels[(levels.indexOf(cur) + 1) % levels.length];
  await updateConfig({ reasoning: next });
  if (state.activeChatId) {
    await api(`/api/chats/${encodeURIComponent(state.activeChatId)}`, { method: 'PATCH', body: { reasoning: next } });
    await refreshBootstrap();
  }
  showToast(`Reasoning: ${next}.`);
}

async function createNewChat() {
  const res = await api('/api/chats', { method: 'POST', body: { folderId: state.activeFolderFilter } });
  if (res.chat?.id && !state.openTabIds.includes(res.chat.id)) {
    state.openTabIds.push(res.chat.id);
    saveOpenTabs();
  }
  applyBootstrap(res.bootstrap);
  $('composerInput').focus();
}

async function switchChat(id) {
  if (!state.openTabIds.includes(id)) {
    state.openTabIds.push(id);
    saveOpenTabs();
  }
  const data = await api(`/api/chats/${encodeURIComponent(id)}/messages`);
  applyBootstrap(data);
}

async function closeTab(id) {
  // Closing a tab only hides it from the tab bar (never deletes the chat).
  const idx = state.openTabIds.indexOf(id);
  if (idx === -1) return;
  if (state.openTabIds.length <= 1) {
    // Open a fresh chat tab if closing the only open tab, keeping the old chat in history.
    state.openTabIds = [];
    saveOpenTabs();
    await createNewChat();
    return;
  }
  state.openTabIds.splice(idx, 1);
  saveOpenTabs();
  if (state.activeChatId === id) {
    const nextId = state.openTabIds[Math.max(0, idx - 1)] || state.openTabIds[0];
    await switchChat(nextId);
  } else {
    renderTabs();
  }
}

async function deleteChat(id) {
  const chat = state.chats.find((c) => c.id === id);
  openConfirmModal({
    title: 'Delete chat',
    message: `Delete "${chat?.title || 'this chat'}" permanently? This cannot be undone.`,
    confirmLabel: 'Delete',
    danger: true,
    onConfirm: async () => {
      state.openTabIds = state.openTabIds.filter((tid) => tid !== id);
      saveOpenTabs();
      const data = await api(`/api/chats/${encodeURIComponent(id)}`, { method: 'DELETE' });
      applyBootstrap(data);
      showToast('Chat deleted.', 'warning');
    },
  });
}

function renameChatPrompt(id) {
  const chat = state.chats.find((c) => c.id === id);
  if (!chat) return;
  openPromptModal({
    title: 'Rename chat',
    placeholder: 'Chat title…',
    initialValue: chat.title || '',
    confirmLabel: 'Rename',
    onSubmit: async (title) => {
      const res = await api(`/api/chats/${encodeURIComponent(id)}`, { method: 'PATCH', body: { title } });
      state.chats = res.chats || state.chats;
      renderTabs();
      renderSidebar();
      showToast('Chat renamed.');
    },
  });
}

function renameFolderPrompt(id) {
  const folder = state.folders.find((f) => f.id === id);
  if (!folder) return;
  openPromptModal({
    title: 'Rename folder',
    placeholder: 'Folder name…',
    initialValue: folder.name || '',
    confirmLabel: 'Rename',
    onSubmit: async (name) => {
      const res = await api(`/api/folders/${encodeURIComponent(id)}`, { method: 'PATCH', body: { name } });
      state.folders = res.folders || state.folders;
      renderSidebar();
      showToast('Folder renamed.');
    },
  });
}

function deleteFolderPrompt(id) {
  const folder = state.folders.find((f) => f.id === id);
  if (!folder) return;
  openConfirmModal({
    title: 'Delete folder',
    message: `Delete folder "${folder.name}"? Chats inside will remain in All chats.`,
    confirmLabel: 'Delete',
    danger: true,
    onConfirm: async () => {
      const res = await api(`/api/folders/${encodeURIComponent(id)}`, { method: 'DELETE' });
      state.folders = res.folders || [];
      state.chats = res.chats || state.chats;
      if (state.activeFolderFilter === id) state.activeFolderFilter = null;
      renderSidebar();
      showToast('Folder deleted.', 'warning');
    },
  });
}

async function compactChat() {
  if (!state.activeChatId) return;
  setFlash('Compacting conversation…');
  try {
    const data = await api(`/api/chats/${encodeURIComponent(state.activeChatId)}/compact`, { method: 'POST' });
    applyBootstrap(data);
    showToast('Conversation compacted.');
  } catch (err) {
    showToast(err.message, 'danger');
  } finally {
    setFlash('ready');
  }
}

async function respondApproval(decision) {
  if (!state.pendingApproval) return;
  const id = state.pendingApproval.id;
  state.pendingApproval = null;
  renderHeader();
  renderApprovalDock();
  await api(`/api/approval/${encodeURIComponent(id)}`, { method: 'POST', body: { decision } });
}

async function respondAsk(payload) {
  if (!state.pendingAsk) return;
  const id = state.pendingAsk.id;
  state.pendingAsk = null;
  renderApprovalDock();
  await api(`/api/ask/${encodeURIComponent(id)}`, { method: 'POST', body: payload });
}

async function handleSlashCommand(raw) {
  const parts = raw.slice(1).trim().split(/\s+/);
  const cmd = (parts[0] || '').toLowerCase();
  const arg = parts.slice(1).join(' ').trim();
  const argLower = arg.toLowerCase();

  switch (cmd) {
    case 'help':
    case '?': openHelpModal(); return true;
    case 'settings':
    case 'options':
    case 'config': openSettingsModal(); return true;
    case 'palette':
    case 'cmd': openPaletteModal(); return true;
    case 'model':
    case 'm': openModelsModal(); return true;
    case 'permissions': openPermissionsModal(); return true;
    case 'usage':
    case 'creds': openUsageModal(); return true;
    case 'reset':
      showToast('Banked resets were replaced by Creds. Use /claim or /creds.');
      openUsageModal();
      return true;
    case 'claim': await claimDailyCredsFromUi(); return true;
    case 'admin': {
      const parts = arg.split(/\s+/).filter(Boolean);
      const sub = (parts.shift() || '').toLowerCase();
      if (sub === 'grant' || sub === 'grant-creds' || sub === 'creds' || sub === 'give') {
        const target = (parts.shift() || '').toLowerCase();
        const amount = Math.trunc(Number(parts.shift()));
        const reason = parts.join(' ').trim();
        const audiences = new Set(['all', 'paid', 'free', 'plus', 'pro']);
        if (!target || !Number.isFinite(amount) || amount < 1) {
          showToast('Usage: /admin grant <email|all|paid|free|plus|pro> <amount> [reason]');
          return true;
        }
        const body = audiences.has(target)
          ? { audience: target, amount, reason }
          : target.includes('@')
            ? { email: target, amount, reason }
            : null;
        if (!body) {
          showToast('Provide an email or audience (all, paid, free, plus, pro).');
          return true;
        }
        try {
          const res = await api('/api/admin/creds/grant', { method: 'POST', body });
          if (res.me) {
            state.me = res.me;
            state.creds = res.me.creds || state.creds;
          }
          renderTopbar();
          const r = res.result || {};
          if (body.audience) {
            showToast(`Granted +${amount} Creds (${r.totalCredited ?? amount} total) across ${r.creditedRecipients ?? r.recipients ?? '?'} ${body.audience} accounts.`);
          } else {
            showToast(`Granted +${r.credited ?? amount} Creds to ${target}. Balance: ${r.balance ?? '?'}.`);
          }
        } catch (err) {
          showToast(err.message || 'Could not grant Creds.');
        }
        return true;
      }
      showToast('Admin usage: /admin grant <email|all|paid|free|plus|pro> <amount> [reason]');
      return true;
    }
    case 'login':
    case 'account': openLoginModal(argLower === 'key' ? 'token' : 'credentials'); return true;
    case 'cwd': openWorkspaceModal(); return true;
    case 'new':
    case 'n': await createNewChat(); return true;
    case 'delete':
      if (state.activeChatId) await deleteChat(state.activeChatId);
      return true;
    case 'rename':
      if (state.activeChatId) {
        if (arg) {
          const res = await api(`/api/chats/${encodeURIComponent(state.activeChatId)}`, { method: 'PATCH', body: { title: arg } });
          state.chats = res.chats || state.chats;
          renderTabs();
          renderSidebar();
          showToast('Chat renamed.');
        } else {
          renameChatPrompt(state.activeChatId);
        }
      }
      return true;
    case 'folders':
      $('newFolderBtn')?.click();
      return true;
    case 'folder': {
      if (!arg) { $('newFolderBtn')?.click(); return true; }
      const folder = state.folders.find((f) => f.name.toLowerCase().includes(argLower));
      if (!folder) { showToast(`No folder named "${arg}".`, 'warning'); return true; }
      if (state.activeChatId) {
        await api(`/api/chats/${encodeURIComponent(state.activeChatId)}`, { method: 'PATCH', body: { folderId: folder.id } });
        await refreshBootstrap();
        showToast(`Moved to ${folder.name}.`);
      }
      return true;
    }
    case 'plan':
    case 'p':
      await updateConfig({ mode: 'plan' });
      showToast('Plan mode enabled.');
      if (arg) await sendPrompt(arg);
      return true;
    case 'build':
    case 'b':
      await updateConfig({ mode: 'build' });
      showToast('Build mode enabled.');
      if (arg) await sendPrompt(arg);
      return true;
    case 'reasoning':
    case 'think': {
      const aliases = { brief: 'low', short: 'low', deep: 'max', extensive: 'max', none: 'off', true: 'low' };
      const val = aliases[argLower] || argLower;
      if (!val) { await cycleReasoning(); return true; }
      await updateConfig({ reasoning: val });
      if (state.activeChatId) {
        await api(`/api/chats/${encodeURIComponent(state.activeChatId)}`, { method: 'PATCH', body: { reasoning: val } });
        await refreshBootstrap();
      }
      showToast(`Reasoning: ${val}.`);
      return true;
    }
    case 'thinking': {
      const next = argLower === 'on' ? true : argLower === 'off' ? false : !state.config.showReasoning;
      await updateConfig({ showReasoning: next });
      showToast(`Thinking blocks ${next ? 'expanded' : 'collapsed'}.`);
      return true;
    }
    case 'details': {
      const next = argLower === 'on' ? true : argLower === 'off' ? false : !state.config.showWork;
      await updateConfig({ showWork: next });
      showToast(`Tool call details ${next ? 'shown' : 'hidden'}.`);
      return true;
    }
    case 'sound': {
      const next = argLower === 'on' ? true : argLower === 'off' ? false : state.config.sounds === false;
      await updateConfig({ sounds: next });
      showToast(`Sounds ${next ? 'on' : 'off'}.`);
      return true;
    }
    case 'setup':
      await openComputerSetupModal();
      return true;
    case 'computer': {
      if (!argLower || argLower === 'status') {
        openComputerModal();
        return true;
      }
      if (argLower === 'setup' || argLower === 'permissions') {
        await openComputerSetupModal();
        return true;
      }
      if (argLower === 'test' || argLower === 'overlay') {
        await previewComputerOverlay();
        return true;
      }
      if (argLower !== 'on' && argLower !== 'off') {
        showToast('Use /computer on, /computer off, /computer setup, /computer test, or /computer status.', 'warning');
        return true;
      }
      try {
        const enable = argLower === 'on';
        await updateConfig({ computerUse: enable });
        showToast(`Computer use ${enable ? 'enabled' : 'disabled'}.`, enable ? 'warning' : 'success');
        if (enable) {
          const perm = await api('/api/computer/permissions').catch(() => null);
          if (perm && !perm.ready) openComputerSetupModal();
        }
      } catch (err) {
        showToast(err.message, 'danger');
      }
      return true;
    }
    case 'update':
      await openUpdatesModal();
      return true;
    case 'mcp':
      await openMcpModal({ autoDiscover: argLower === 'discover' });
      return true;
    case 'skills':
      openSkillsModal(arg);
      return true;
    case 'plugins':
      openPluginsModal();
      return true;
    case 'init': {
      try {
        await api('/api/init', { method: 'POST' });
        showToast('Created AGENTS.md in workspace.');
      } catch (err) {
        showToast(err.message, 'warning');
      }
      return true;
    }
    case 'version':
    case 'v':
      showToast(`Gatita Studio Desktop v${state.version} (CLI v${state.cliVersion || '1.3.0'})`);
      return true;
    case 'compact': await compactChat(); return true;
    case 'clear':
      if (state.activeChatId) {
        const data = await api(`/api/chats/${encodeURIComponent(state.activeChatId)}/clear`, { method: 'POST' });
        applyBootstrap(data);
        showToast('Chat cleared.');
      }
      return true;
    case 'copy': {
      const last = [...state.messages].reverse().find((m) => m.role === 'assistant' && m.content);
      if (last) await copyText(last.content);
      else showToast('No answer to copy yet.', 'warning');
      return true;
    }
    case 'theme':
      if (arg && state.themeNames.includes(argLower)) {
        await updateConfig({ theme: argLower });
        showToast(`Theme: ${argLower}.`);
      } else {
        await cycleTheme();
      }
      return true;
    case 'timeout': {
      if (!arg) { await cycleTimeout(); return true; }
      const map = { '60': 60, '60s': 60, '180': 180, '180s': 180, '240': 240, '240s': 240, '0': 0, unlimited: 0, off: 0, none: 0 };
      if (map[argLower] === undefined) {
        showToast('Choose: 60s, 180s, 240s, or unlimited.', 'warning');
        return true;
      }
      const sec = map[argLower];
      await updateConfig({ chatTimeoutSec: sec });
      showToast(`Gatita timeout: ${sec === 0 ? 'unlimited' : `${sec}s`}.`);
      return true;
    }
    case 'goal':
      if (!arg || ['stop', 'clear', 'off', 'cancel'].includes(argLower)) {
        state.activeGoal = '';
        renderComposerState();
        showToast('Goal cleared.');
      } else {
        state.activeGoal = arg;
        renderComposerState();
        await sendPrompt(arg, { goal: arg });
      }
      return true;
    case 'logout': {
      const boot = await api('/api/auth/logout', { method: 'POST' });
      applyBootstrap(boot);
      showToast('Signed out.', 'warning');
      return true;
    }
    default:
      showToast(`Unknown command: /${cmd}`, 'warning');
      return true;
  }
}

async function sendPrompt(textOverride, extra = {}) {
  const input = $('composerInput');
  const text = textOverride !== undefined ? textOverride : input.value.trim();
  if (!text && !state.attachments.length) return;

  if (text.startsWith('/') && !text.includes('\n') && textOverride === undefined) {
    input.value = '';
    autoResizeComposer();
    hideSuggestions();
    await handleSlashCommand(text);
    return;
  }

  if (!state.authenticated) {
    openLoginModal();
    return;
  }

  const activeModel = currentModel();
  const modelPassCost = Number(activeModel?.passCost ?? 0);
  const hasPass = modelPassCost === 0 || Boolean(activePassForModel(activeModel.id));
  if (!hasPass && !extra.skipPassPrompt) {
    const balance = getCredsInfo()?.balance ?? 0;
    if (!state.config.autoUnlockModels || balance < modelPassCost) {
      openUnlockPassModal({
        model: activeModel,
        cost: modelPassCost,
        balance,
        onUnlocked: () => sendPrompt(text, { ...extra, skipPassPrompt: true }),
      });
      return;
    }
  }

  const images = [...state.attachments];
  if (textOverride === undefined) {
    input.value = '';
    autoResizeComposer();
  }
  state.attachments = [];
  hideSuggestions();

  // Trigger expanding orange ring micro-feedback on the send button
  const sendBtn = $('sendBtn');
  if (sendBtn) {
    sendBtn.classList.remove('pulse-ring');
    void sendBtn.offsetWidth;
    sendBtn.classList.add('pulse-ring');
  }

  // Optimistically show user message
  state.messages.push({ role: 'user', content: text, images });
  state.stream = { text: '', reasoning: '', tools: [] };
  state.running = true;
  state.activeRunStartedAt = Date.now();
  startElapsedTimer();
  renderAll({ scrollToBottom: true });

  try {
    await api('/api/chat/send', {
      method: 'POST',
      body: {
        chatId: state.activeChatId,
        text,
        images,
        mode: state.config.mode,
        reasoning: currentChat()?.reasoning || state.config.reasoning || 'off',
        autoUnlock: Boolean(state.config.autoUnlockModels || extra.skipPassPrompt),
        goal: extra.goal !== undefined ? extra.goal : state.activeGoal,
      },
    });
  } catch (err) {
    state.running = false;
    stopElapsedTimer();
    if (err.status === 402 || err.code === 'pass_required' || err.code === 'insufficient_creds') {
      state.messages.pop();
      renderAll();
      const d = err.details || {};
      const mod = state.models.find((m) => m.id === d.modelId) || currentModel();
      openUnlockPassModal({
        model: mod,
        cost: d.cost ?? mod?.passCost ?? 0,
        balance: d.balance ?? getCredsInfo()?.balance ?? 0,
        onUnlocked: () => sendPrompt(text, { ...extra, skipPassPrompt: true }),
      });
      return;
    }
    renderAll();
    showToast(err.message, 'danger');
  }
}

async function stopRun() {
  await api('/api/chat/stop', { method: 'POST' });
  showToast('Stopped.', 'warning');
}

function startElapsedTimer() {
  stopElapsedTimer();
  state.elapsedTimer = setInterval(() => {
    if (!state.running) return;
    $('runningElapsed').textContent = formatDuration(Date.now() - (state.activeRunStartedAt || Date.now()));
  }, 500);
}

function stopElapsedTimer() {
  if (state.elapsedTimer) {
    clearInterval(state.elapsedTimer);
    state.elapsedTimer = null;
  }
}

// Autocomplete popover
function updateSuggestions() {
  const val = $('composerInput').value;
  const pop = $('suggestPopover');
  if (val.startsWith('/') && !val.includes('\n') && !val.includes(' ')) {
    const q = val.slice(1).toLowerCase();
    const matches = SLASH_COMMANDS.filter((c) => c.name.includes(q) || c.desc.toLowerCase().includes(q)).slice(0, 7);
    if (matches.length) {
      state.suggestItems = matches.map((m) => ({ insert: `/${m.name} `, name: `/${m.name}`, desc: m.desc }));
      state.suggestIndex = 0;
      renderSuggestions();
      return;
    }
  }
  const atMatch = /(?:^|\s)@([a-zA-Z0-9_-]*)$/.exec(val);
  if (atMatch && state.skills.length) {
    const q = atMatch[1].toLowerCase();
    const matches = state.skills.filter((s) => s.name.toLowerCase().includes(q)).slice(0, 7);
    if (matches.length) {
      state.suggestItems = matches.map((s) => ({
        insert: val.slice(0, val.length - atMatch[1].length - 1) + `@${s.name} `,
        name: `@${s.name}`,
        desc: s.description || 'skill',
      }));
      state.suggestIndex = 0;
      renderSuggestions();
      return;
    }
  }
  hideSuggestions();
}

function renderSuggestions() {
  const pop = $('suggestPopover');
  pop.classList.remove('hidden');
  pop.innerHTML = state.suggestItems.map((it, idx) => `
    <div class="suggest-item ${idx === state.suggestIndex ? 'selected' : ''}" data-suggest-idx="${idx}">
      <span class="suggest-name">${escapeHtml(it.name)}</span>
      <span class="suggest-desc">${escapeHtml(it.desc)}</span>
    </div>
  `).join('');
}

function hideSuggestions() {
  state.suggestItems = [];
  $('suggestPopover').classList.add('hidden');
}

function autoResizeComposer() {
  const el = $('composerInput');
  el.style.height = 'auto';
  el.style.height = `${Math.min(160, Math.max(24, el.scrollHeight))}px`;
}

function attachImageFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const reader = new FileReader();
  reader.onload = () => {
    state.attachments.push({ name: file.name || 'pasted-image.png', mediaType: file.type, dataUrl: reader.result });
    renderComposerState();
  };
  reader.readAsDataURL(file);
}

// SSE live event stream
function connectEvents() {
  const es = new EventSource(`/api/events?token=${encodeURIComponent(TOKEN)}`);
  const on = (type, fn) => es.addEventListener(type, (e) => {
    try { fn(JSON.parse(e.data)); } catch { /* ignore */ }
  });

  on('text_delta', (ev) => {
    const delta = String(ev.delta || '');
    if (!delta) return;
    state.stream.text += delta;
    appendStreamDelta(delta);
  });
  on('reasoning_delta', (ev) => {
    const delta = String(ev.delta || '');
    if (!delta) return;
    state.stream.reasoning += delta;
    updateLiveThinking();
  });
  on('tool_start', (ev) => {
    state.stream.tools.push({
      id: ev.call?.id || ev.id || String(Date.now()),
      name: ev.tool || ev.name || 'tool',
      summary: ev.summary || '',
      status: 'running',
      startedAt: Date.now(),
    });
    updateLiveTools();
  });
  const handleToolFinished = (ev) => {
    const callId = ev.call?.id || ev.id;
    const toolName = ev.tool || ev.name;
    const tool = [...state.stream.tools].reverse().find((t) => (callId && t.id === callId) || (t.name === toolName && t.status === 'running'));
    if (tool) {
      const isErr = Boolean(ev.error || ev.result?.isError || ev.result?.ok === false);
      tool.status = isErr ? 'error' : 'done';
      tool.elapsedMs = ev.durationMs || (Date.now() - (tool.startedAt || Date.now()));
      tool.output = typeof ev.result === 'string' ? ev.result : (ev.result?.output || ev.output || '');
      const imgs = Array.isArray(ev.images) && ev.images.length ? ev.images : (Array.isArray(ev.result?.images) ? ev.result.images : []);
      if (imgs.length) tool.images = imgs;
    }
    updateLiveTools();
  };
  on('tool_result', handleToolFinished);
  on('tool_end', handleToolFinished);
  on('assistant', (ev) => {
    if (ev.message) {
      state.messages.push(ev.message);
      state.stream.text = '';
      state.stream.reasoning = '';
      renderTranscript({ scrollToBottom: true });
    }
  });
  on('todos', (ev) => {
    if (Array.isArray(ev.todos)) {
      state.todos = ev.todos;
      renderHeader();
    }
  });
  on('mcp_updated', (ev) => {
    state.mcp = ev;
    renderSidebar();
  });
  on('plan_ready', (ev) => {
    state.pendingPlan = ev;
    playSoftChime(false);
    renderApprovalDock();
  });
  on('plan_cleared', () => {
    state.pendingPlan = null;
    renderApprovalDock();
  });
  on('steering_queued', (ev) => {
    state.steeringCount = Number(ev.count) || 0;
    renderComposerState();
  });
  on('ask_answered', () => {
    state.pendingAsk = null;
    renderApprovalDock();
  });
  on('approval_request', (ev) => {
    state.pendingApproval = ev;
    playSoftChime(false);
    renderHeader();
    renderComposerState();
    renderApprovalDock();
  });
  on('ask_request', (ev) => {
    state.pendingAsk = ev;
    playSoftChime(false);
    renderApprovalDock();
  });
  on('notice', (ev) => {
    if (ev.message) setFlash(ev.message);
  });
  on('computer_activity', (ev) => {
    const invoke = tauriInvoke();
    if (!invoke || !ev || typeof ev !== 'object') return;
    if (ev.type === 'active') {
      const nextActive = Boolean(ev.active);
      computerOverlayActive = nextActive;
      if (!nextActive) clearOverlayPreviewTimers();
      invoke(nextActive ? 'computer_overlay_start' : 'computer_overlay_stop').catch((err) => {
        console.error('computer_overlay state error:', err);
        if (nextActive) showToast(`Overlay error: ${err?.message || err}`, 'danger');
      });
      return;
    }
    if (ev.type === 'suppress_esc') {
      invoke('computer_overlay_suppress_esc', { durationMs: Number(ev.durationMs) || 500 }).catch((err) => {
        console.error('computer_overlay_suppress_esc error:', err);
      });
      return;
    }
    if (!computerOverlayActive) {
      computerOverlayActive = true;
      invoke('computer_overlay_start').catch((err) => {
        console.error('computer_overlay_start auto error:', err);
      });
    }
    invoke('computer_overlay_event', { payload: ev }).catch((err) => {
      console.error('computer_overlay_event error:', err);
    });
  });
  on('error', (ev) => {
    if (ev.code === 'update_required') {
      openRequiredUpdateModal(ev.details || ev);
      return;
    }
    if (ev.code === 'pass_required' || ev.code === 'insufficient_creds') {
      const d = ev.details || {};
      const mod = state.models.find((m) => m.id === d.modelId) || currentModel();
      openUnlockPassModal({
        model: mod,
        cost: d.cost ?? mod?.passCost ?? 0,
        balance: d.balance ?? getCredsInfo()?.balance ?? 0,
      });
      return;
    }
    showToast(ev.message || 'Gatita encountered an error.', 'danger');
    setFlash(ev.message || 'error');
  });
  on('run_end', async (ev) => {
    state.running = false;
    state.pendingApproval = null;
    state.pendingAsk = null;
    state.steeringCount = 0;
    if (computerOverlayActive) {
      computerOverlayActive = false;
      clearOverlayPreviewTimers();
      tauriInvoke()?.('computer_overlay_stop')?.catch?.(() => {});
    }
    if (ev?.me) state.me = ev.me;
    if (Array.isArray(ev?.models)) state.models = ev.models;
    if (ev?.pendingPlan !== undefined) state.pendingPlan = ev.pendingPlan;
    state.stream = { text: '', reasoning: '', tools: [] };
    stopElapsedTimer();
    playSoftChime(true);
    setFlash('ready');
    await refreshBootstrap();
  });
}

// Wire DOM events
function bindEvents() {
  $('sidebarToggle').addEventListener('click', () => $('sidebar').classList.toggle('collapsed'));
  $('cwdBtn').addEventListener('click', openWorkspaceModal);
  $('planBtn').addEventListener('click', () => openExternalUrl('https://gatita.tech/api#plan'));
  $('dailyClaimBtn')?.addEventListener('click', () => {
    const creds = getCredsInfo();
    if (creds?.canClaimDaily) claimDailyCredsFromUi();
    else openUsageModal();
  });
  $('usageBtn').addEventListener('click', openUsageModal);
  $('modelBtn').addEventListener('click', openModelsModal);
  $('settingsBtn').addEventListener('click', openSettingsModal);
  $('accountBtn').addEventListener('click', () => openLoginModal());
  $('newChatTabBtn').addEventListener('click', createNewChat);
  $('sidebarNewChatBtn').addEventListener('click', createNewChat);
  $('paletteBtn').addEventListener('click', openPaletteModal);
  $('sidebarTimeoutBtn').addEventListener('click', cycleTimeout);
  $('sidebarThemeBtn').addEventListener('click', cycleTheme);
  $('sidebarSkillsBtn')?.addEventListener('click', () => openSkillsModal());
  $('sidebarMcpBtn')?.addEventListener('click', () => openMcpModal());
  $('updatePill')?.addEventListener('click', openUpdatesModal);
  $('computerPill')?.addEventListener('click', openComputerModal);
  $('todosPill')?.addEventListener('click', openTodosModal);
  $('modeToggleBtn').addEventListener('click', togglePlanMode);
  $('reasoningBtn').addEventListener('click', cycleReasoning);
  $('contextBtn').addEventListener('click', compactChat);
  $('clearGoalBtn').addEventListener('click', () => { state.activeGoal = ''; renderComposerState(); });

  $('copyLastBtn').addEventListener('click', () => {
    const last = [...state.messages].reverse().find((m) => m.role === 'assistant' && m.content);
    if (last) copyText(last.content);
  });

  $('attachBtn').addEventListener('click', () => $('imageFileInput').click());
  $('imageFileInput').addEventListener('change', (e) => {
    for (const file of e.target.files || []) attachImageFile(file);
    e.target.value = '';
  });

  $('newFolderBtn').addEventListener('click', () => {
    openPromptModal({
      title: 'New folder',
      placeholder: 'Folder name…',
      confirmLabel: 'Create',
      onSubmit: async (name) => {
        const res = await api('/api/folders', { method: 'POST', body: { name } });
        state.folders = res.folders;
        renderSidebar();
        showToast(`Created folder "${name}".`);
      },
    });
  });

  $('chatSearchInput').addEventListener('input', (e) => {
    state.chatSearch = e.target.value;
    renderSidebar();
  });

  $('tabsList').addEventListener('click', (e) => {
    const closeBtn = e.target.closest('[data-close-tab]');
    if (closeBtn) {
      e.stopPropagation();
      closeTab(closeBtn.dataset.closeTab);
      return;
    }
    const tab = e.target.closest('[data-chat-id]');
    if (tab) switchChat(tab.dataset.chatId);
  });

  $('sidebarChatList').addEventListener('click', (e) => {
    const del = e.target.closest('[data-del-chat]');
    if (del) {
      e.stopPropagation();
      deleteChat(del.dataset.delChat);
      return;
    }
    const item = e.target.closest('[data-chat-id]');
    if (item) switchChat(item.dataset.chatId);
  });

  $('sidebarFolderList').addEventListener('click', (e) => {
    const item = e.target.closest('[data-folder-id]');
    if (!item) return;
    state.activeFolderFilter = item.dataset.folderId || null;
    renderSidebar();
  });

  $('transcript').addEventListener('click', (e) => {
    const link = e.target.closest('a[href]');
    if (link && /^https?:\/\//i.test(link.getAttribute('href') || '')) {
      e.preventDefault();
      openExternalUrl(link.getAttribute('href'));
      return;
    }
    const signIn = e.target.closest('#welcomeSignInBtn');
    if (signIn) { openLoginModal(); return; }

    const copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) {
      copyText(decodeURIComponent(copyBtn.dataset.copy));
      return;
    }
    const zoomImg = e.target.closest('[data-zoom-img]');
    if (zoomImg) {
      openModal({
        title: 'Screenshot',
        bodyHtml: `<img src="${escapeHtml(zoomImg.getAttribute('src') || '')}" style="width:100%;border-radius:10px;border:1px solid var(--line);" alt="Screenshot" />`,
        footer: 'Esc to close',
      });
      return;
    }
    const toggle = e.target.closest('[data-toggle-next]');
    if (toggle && toggle.nextElementSibling) {
      toggle.nextElementSibling.classList.toggle('hidden');
      return;
    }
    const card = e.target.closest('.welcome-card, .template-pill');
    if (card) {
      if (card.dataset.prompt) sendPrompt(card.dataset.prompt);
      else if (card.dataset.action === 'plan') togglePlanMode();
      else if (card.dataset.action === 'settings') openSettingsModal();
      else if (card.dataset.action === 'palette') openPaletteModal();
    }
  });

  $('approvalDock').addEventListener('click', async (e) => {
    const apr = e.target.closest('[data-approve]');
    if (apr) { respondApproval(apr.dataset.approve); return; }

    const askOpt = e.target.closest('[data-ask-qid]');
    if (askOpt && state.pendingAsk) {
      const qid = askOpt.dataset.askQid;
      const label = askOpt.dataset.askLabel;
      const multi = askOpt.dataset.askMulti === '1';
      if (!state.pendingAsk._answers) state.pendingAsk._answers = {};
      const cur = state.pendingAsk._answers[qid]?.selectedLabels || [];
      const next = multi
        ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label])
        : [label];
      state.pendingAsk._answers[qid] = { ...(state.pendingAsk._answers[qid] || {}), selectedLabels: next };
      if (!multi && (state.pendingAsk.questions?.length || 1) === 1) {
        await submitPendingAsk();
      } else {
        renderApprovalDock();
      }
      return;
    }

    if (e.target.closest('[data-ask-submit]')) {
      await submitPendingAsk();
      return;
    }
    if (e.target.closest('[data-ask-cancel]')) {
      await respondAsk({ cancelled: true });
      return;
    }
    if (e.target.closest('[data-plan-dismiss]')) {
      state.pendingPlan = null;
      renderApprovalDock();
      await api('/api/plan/dismiss', { method: 'POST' });
      return;
    }
    if (e.target.closest('[data-plan-approve]')) {
      const planText = state.pendingPlan?.plan || '';
      state.pendingPlan = null;
      renderApprovalDock();
      await api('/api/plan/dismiss', { method: 'POST' });
      await updateConfig({ mode: 'build' });
      await sendPrompt(`Build the approved plan:\n\n${planText}`);
    }
  });

  $('attachmentsStrip').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove-attach]');
    if (!rm) return;
    state.attachments.splice(Number(rm.dataset.removeAttach), 1);
    renderComposerState();
  });

  $('suggestPopover').addEventListener('click', (e) => {
    const item = e.target.closest('[data-suggest-idx]');
    if (!item) return;
    const picked = state.suggestItems[Number(item.dataset.suggestIdx)];
    if (picked) {
      $('composerInput').value = picked.insert;
      hideSuggestions();
      $('composerInput').focus();
    }
  });

  const composer = $('composerInput');
  composer.addEventListener('input', () => {
    autoResizeComposer();
    updateSuggestions();
  });
  composer.addEventListener('keydown', (e) => {
    if (state.suggestItems.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.suggestIndex = (state.suggestIndex + 1) % state.suggestItems.length;
        renderSuggestions();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.suggestIndex = (state.suggestIndex - 1 + state.suggestItems.length) % state.suggestItems.length;
        renderSuggestions();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        composer.value = state.suggestItems[state.suggestIndex].insert;
        hideSuggestions();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (state.running) {
        const steerText = composer.value.trim();
        if (!steerText) return;
        composer.value = '';
        autoResizeComposer();
        api('/api/chat/steer', { method: 'POST', body: { text: steerText } })
          .then((res) => {
            state.steeringCount = res.count || state.steeringCount + 1;
            renderComposerState();
            showToast('Queued steering message.');
          })
          .catch((err) => showToast(err.message, 'danger'));
        return;
      }
      sendPrompt();
    }
  });
  composer.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items || [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        attachImageFile(item.getAsFile());
      }
    }
  });

  $('sendBtn').addEventListener('click', () => {
    if (state.running) stopRun();
    else sendPrompt();
  });

  // Drag & drop images onto window
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    for (const file of e.dataTransfer?.files || []) {
      if (file.type.startsWith('image/')) attachImageFile(file);
    }
  });

  // Modal close
  $('modalCloseBtn').addEventListener('click', closeModal);
  $('modalBackdrop').addEventListener('click', (e) => {
    if (e.target === $('modalBackdrop')) closeModal();
  });

  // Custom Right-Click Context Menu (completely replaces browser menu)
  $('contextMenu')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-ctx-idx]');
    if (!btn) return;
    const item = $('contextMenu')._items?.[Number(btn.dataset.ctxIdx)];
    closeContextMenu();
    if (item?.run) await item.run();
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#contextMenu')) closeContextMenu();
  });
  window.addEventListener('blur', closeContextMenu);
  $('transcript')?.addEventListener('scroll', closeContextMenu, { passive: true });

  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const target = e.target;

    // 1. Right-click on a chat item (sidebar or tab)
    const chatEl = target.closest('[data-chat-id]');
    if (chatEl) {
      const id = chatEl.dataset.chatId;
      const isTab = Boolean(chatEl.classList.contains('chat-tab'));
      const items = [
        { ico: '▸', label: 'Open chat', run: () => switchChat(id) },
        { ico: '✎', label: 'Rename…', run: () => renameChatPrompt(id) },
        {
          ico: '⌫',
          label: 'Clear messages',
          run: () => openConfirmModal({
            title: 'Clear chat history',
            message: 'Remove all messages from this chat?',
            confirmLabel: 'Clear',
            danger: true,
            onConfirm: async () => {
              const data = await api(`/api/chats/${encodeURIComponent(id)}/clear`, { method: 'POST' });
              applyBootstrap(data);
              showToast('Chat cleared.');
            },
          }),
        },
      ];
      if (isTab) items.push({ ico: '×', label: 'Close tab', run: () => closeTab(id) });
      items.push({ sep: true }, { ico: '🗑', label: 'Delete chat', danger: true, run: () => deleteChat(id) });
      openContextMenu(e.clientX, e.clientY, items);
      return;
    }

    // 2. Right-click on a folder
    const folderEl = target.closest('[data-folder-id]');
    if (folderEl && folderEl.dataset.folderId) {
      const id = folderEl.dataset.folderId;
      openContextMenu(e.clientX, e.clientY, [
        { ico: '✎', label: 'Rename folder…', run: () => renameFolderPrompt(id) },
        { sep: true },
        { ico: '🗑', label: 'Delete folder', danger: true, run: () => deleteFolderPrompt(id) },
      ]);
      return;
    }

    // 3. Right-click inside an input / textarea
    const inputEl = target.closest('input, textarea');
    if (inputEl) {
      const hasSel = inputEl.selectionStart !== inputEl.selectionEnd;
      const selected = hasSel ? inputEl.value.slice(inputEl.selectionStart, inputEl.selectionEnd) : '';
      openContextMenu(e.clientX, e.clientY, [
        ...(hasSel ? [
          {
            ico: '✂',
            label: 'Cut',
            hint: 'Ctrl X',
            run: async () => {
              await copyText(selected);
              const start = inputEl.selectionStart;
              inputEl.value = inputEl.value.slice(0, start) + inputEl.value.slice(inputEl.selectionEnd);
              inputEl.setSelectionRange(start, start);
              inputEl.dispatchEvent(new Event('input'));
              inputEl.focus();
            },
          },
          { ico: '⎘', label: 'Copy', hint: 'Ctrl C', run: () => copyText(selected) },
        ] : []),
        {
          ico: '📋',
          label: 'Paste',
          hint: 'Ctrl V',
          run: async () => {
            const clip = await readClipboardText();
            if (!clip) return;
            const start = inputEl.selectionStart ?? inputEl.value.length;
            const end = inputEl.selectionEnd ?? inputEl.value.length;
            inputEl.value = inputEl.value.slice(0, start) + clip + inputEl.value.slice(end);
            inputEl.setSelectionRange(start + clip.length, start + clip.length);
            inputEl.dispatchEvent(new Event('input'));
            inputEl.focus();
          },
        },
        { sep: true },
        { ico: '▤', label: 'Select all', hint: 'Ctrl A', run: () => { inputEl.focus(); inputEl.select(); } },
      ]);
      return;
    }

    // 4. Right-click on selected text or inside a message
    const sel = String(window.getSelection?.()?.toString() || '').trim();
    const msgEl = target.closest('.msg');
    if (sel || msgEl) {
      const items = [];
      if (sel) items.push({ ico: '⎘', label: 'Copy selection', hint: 'Ctrl C', run: () => copyText(sel) });
      if (msgEl) {
        const text = msgEl.querySelector('.msg-body')?.innerText?.trim() || '';
        if (text) items.push({ ico: '⎘', label: 'Copy message', run: () => copyText(text) });
      }
      if (items.length) {
        openContextMenu(e.clientX, e.clientY, items);
        return;
      }
    }

    // 5. General workspace menu
    openContextMenu(e.clientX, e.clientY, [
      { ico: '+', label: 'New chat', hint: 'Ctrl N', run: () => createNewChat() },
      { ico: '⌘', label: 'Quick actions', hint: 'Ctrl P', run: () => openPaletteModal() },
      { ico: '⚙', label: 'Settings', hint: 'Ctrl ,', run: () => openSettingsModal() },
      { sep: true },
      { ico: '☰', label: 'Toggle sidebar', hint: 'Ctrl B', run: () => $('sidebar').classList.toggle('collapsed') },
    ]);
  });

  // Global keyboard shortcuts (and suppress browser-only shortcuts like F5 / Ctrl+R / F12 / Ctrl+U)
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const lower = e.key.toLowerCase();

    // Suppress browser giveaways (reload, view source, save page, devtools, browser history back/fwd)
    if (
      e.key === 'F5'
      || e.key === 'F12'
      || (mod && ['r', 'u', 's', 'g'].includes(lower))
      || (mod && e.shiftKey && ['i', 'j', 'c', 'r'].includes(lower))
      || (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'))
    ) {
      e.preventDefault();
      return;
    }

    if (e.key === 'Escape') {
      closeContextMenu();
      if (!$('modalBackdrop').classList.contains('hidden')) {
        closeModal();
      } else if (state.suggestItems.length) {
        hideSuggestions();
      } else if (state.running) {
        stopRun();
      }
      return;
    }
    if (mod && lower === 'p') { e.preventDefault(); openPaletteModal(); return; }
    if (mod && lower === 'n') { e.preventDefault(); createNewChat(); return; }
    if (mod && lower === 'b') { e.preventDefault(); $('sidebar').classList.toggle('collapsed'); return; }
    if (mod && e.key === ',') { e.preventDefault(); openSettingsModal(); return; }
    if (mod && lower === 'm') { e.preventDefault(); openModelsModal(); return; }
    if (e.shiftKey && e.key === 'Tab') { e.preventDefault(); togglePlanMode(); }
  });
}

function initWindowControls() {
  const tauriWin = window.__TAURI__?.window?.getCurrentWindow?.();
  const invoke = window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke;
  if (!tauriWin && !invoke) return;

  const controls = $('windowControls');
  const resizeHandles = $('windowResizeHandles');

  const applyPlatformClasses = (osName, decorated) => {
    const raw = String(osName || '').toLowerCase();
    const isMac = raw === 'macos' || raw === 'darwin' || /mac/i.test(navigator.platform || navigator.userAgent);
    const isLinux = raw === 'linux' || (!isMac && /linux/i.test(navigator.platform || navigator.userAgent));
    document.body.classList.toggle('platform-macos', isMac);
    document.body.classList.toggle('platform-linux', isLinux);
    document.body.classList.toggle('platform-windows', !isMac && !isLinux);
    const showCustomChrome = typeof decorated === 'boolean' ? !decorated : !isMac;
    if (controls) controls.classList.toggle('hidden', !showCustomChrome);
    if (resizeHandles) resizeHandles.classList.toggle('hidden', !showCustomChrome);
  };

  if (invoke) {
    invoke('get_window_platform')
      .then((info) => applyPlatformClasses(info?.os, info?.decorated))
      .catch(() => applyPlatformClasses('', undefined));
  } else {
    applyPlatformClasses('', undefined);
  }

  const syncWindowState = async () => {
    try {
      let st = null;
      if (invoke) {
        st = await invoke('get_window_state').catch(() => null);
      }
      if (!st && tauriWin) {
        const [maximized, fullscreen] = await Promise.all([
          tauriWin.isMaximized?.().catch(() => false),
          tauriWin.isFullscreen?.().catch(() => false),
        ]);
        st = { maximized: Boolean(maximized), fullscreen: Boolean(fullscreen) };
      }
      if (st) {
        document.body.classList.toggle('is-maximized', Boolean(st.maximized));
        document.body.classList.toggle('is-fullscreen', Boolean(st.fullscreen));
      }
    } catch {
      // Ignore state sync errors outside Tauri.
    }
  };
  syncWindowState();
  let stateTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(stateTimer);
    stateTimer = setTimeout(syncWindowState, 90);
  });

  const doDrag = () => {
    if (invoke) {
      invoke('drag_window').catch(() => tauriWin?.startDragging?.().catch(() => {}));
    } else {
      tauriWin?.startDragging?.().catch(() => {});
    }
  };
  const doFullscreen = () => {
    if (invoke) {
      invoke('toggle_fullscreen_window')
        .then(() => setTimeout(syncWindowState, 80))
        .catch(async () => {
          const cur = await tauriWin?.isFullscreen?.().catch(() => false);
          await tauriWin?.setFullscreen?.(!cur).catch(() => {});
          setTimeout(syncWindowState, 80);
        });
    } else if (tauriWin?.setFullscreen) {
      tauriWin.isFullscreen?.()
        .then((cur) => tauriWin.setFullscreen(!cur))
        .then(() => setTimeout(syncWindowState, 80))
        .catch(() => {});
    }
  };
  const doMin = () => {
    if (invoke) invoke('minimize_window').catch(() => tauriWin?.minimize?.());
    else tauriWin?.minimize?.();
  };
  const doMax = () => {
    if (invoke) {
      invoke('toggle_maximize_window')
        .then(() => setTimeout(syncWindowState, 60))
        .catch(() => tauriWin?.toggleMaximize?.());
    } else {
      tauriWin?.toggleMaximize?.();
    }
  };
  const doClose = () => {
    if (invoke) invoke('close_window').catch(() => tauriWin?.close?.());
    else tauriWin?.close?.();
  };

  $('winFullscreenBtn')?.addEventListener('click', doFullscreen);
  $('winMinBtn')?.addEventListener('click', doMin);
  $('winMaxBtn')?.addEventListener('click', doMax);
  $('winCloseBtn')?.addEventListener('click', doClose);

  // Wire 8-direction resize handles for undecorated Linux/Windows frameless mode.
  resizeHandles?.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const handle = e.target.closest('[data-resize]');
    if (!handle) return;
    const direction = handle.dataset.resize;
    if (!direction) return;
    if (tauriWin?.startResizeDragging) {
      tauriWin.startResizeDragging(direction).catch(() => {});
    } else if (invoke) {
      invoke('plugin:window|start_resize_dragging', { label: 'main', value: direction }).catch(() => {});
    }
  });

  // Never call e.preventDefault() on mousedown here: Tauri's native data-tauri-drag-region
  // listener needs the unmodified mousedown event on GTK/WebKitGTK and macOS WKWebView,
  // and double-click maximize needs the dblclick event intact.
  const isInteractiveTarget = (target) => Boolean(target?.closest?.('button, input, textarea, select, a, .chat-tab, .pill'));
  for (const el of [$('topHeader'), document.querySelector('.brand-row')]) {
    if (!el) continue;
    el.addEventListener('dblclick', (e) => {
      if (isInteractiveTarget(e.target)) return;
      doMax();
    });
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.detail !== 1) return;
      if (isInteractiveTarget(e.target)) return;
      if (e.target?.hasAttribute?.('data-tauri-drag-region')) return;
      doDrag();
    });
  }

  // Native fullscreen hotkeys: F11 (Windows/Linux) and Ctrl+Cmd+F (macOS).
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F11') {
      e.preventDefault();
      doFullscreen();
      return;
    }
    if (document.body.classList.contains('platform-macos') && e.ctrlKey && e.metaKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      doFullscreen();
    }
  });

  // Listen for global Esc cancellation from the Computer Use overlay.
  const tauriListen = window.__TAURI__?.event?.listen;
  if (tauriListen) {
    tauriListen('gatita-computer-cancel', () => {
      computerOverlayActive = false;
      clearOverlayPreviewTimers();
      if (state.running) {
        stopRun().catch(() => {});
        showToast('Computer use cancelled (Esc).', 'warning');
      } else {
        showToast('Overlay cancelled (Esc).', 'warning');
      }
      invoke?.('computer_overlay_stop')?.catch?.(() => {});
    });
  }
}

async function init() {
  initWindowControls();
  bindEvents();
  connectEvents();
  try {
    await refreshBootstrap();
    if (!state.authenticated) {
      openLoginModal();
    } else if (state.computerAvailable && !localStorage.getItem('gatita_setup_seen')) {
      api('/api/computer/permissions')
        .then((perm) => {
          if (perm && !perm.ready) openComputerSetupModal();
          else {
            try { localStorage.setItem('gatita_setup_seen', '1'); } catch { /* ignore */ }
          }
        })
        .catch(() => {});
    }
    setInterval(() => {
      if (state.authenticated) renderHeader();
    }, 15_000);
    setTimeout(async () => {
      try {
        const info = await api('/api/update/check');
        state.updateStatus = info;
        renderHeader();
        if (info?.required || info?.desktopUpdate?.required) {
          openRequiredUpdateModal(info.desktopUpdate || info);
        }
      } catch {
        // Silent background update check.
      }
    }, 2000);
  } catch (err) {
    showToast(`Failed to connect: ${err.message}`, 'danger');
  }
}

init();
