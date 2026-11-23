const TOKEN = window.__GATITA_SESSION_TOKEN__ || '';

const SLASH_COMMANDS = [
  { name: 'settings', desc: 'Open settings (theme, timeout, sounds, animations)' },
  { name: 'model', desc: 'Switch the Gatita model' },
  { name: 'timeout', desc: 'Set Gatita timeout: 60s, 180s, 240s, unlimited' },
  { name: 'theme', desc: 'Switch theme: dark, paper, midnight, ember' },
  { name: 'plan', desc: 'Switch to Plan mode (read-only planning)' },
  { name: 'build', desc: 'Switch to Build mode' },
  { name: 'goal', desc: 'Set an active goal: /goal <task> or /goal stop' },
  { name: 'new', desc: 'Start a new chat' },
  { name: 'clear', desc: 'Clear current chat history' },
  { name: 'compact', desc: 'Summarize and compact this conversation' },
  { name: 'copy', desc: 'Copy the last answer to the clipboard' },
  { name: 'usage', desc: 'Show token usage and limits' },
  { name: 'cwd', desc: 'Change workspace folder' },
  { name: 'login', desc: 'Sign in or switch Gatita account' },
  { name: 'logout', desc: 'Sign out of Gatita' },
];

const state = {
  authenticated: false,
  online: false,
  savedEmail: '',
  version: '1.2.0',
  cwd: '',
  config: {
    theme: 'dark',
    animations: true,
    sounds: true,
    showReasoning: false,
    showWork: false,
    mode: 'build',
    reasoning: 'off',
    chatTimeoutSec: 180,
    chatTimeoutLabel: '180s',
    autoApprove: {},
  },
  me: null,
  models: [],
  defaultModel: 'gatita-fast',
  folders: [],
  chats: [],
  openTabIds: [],
  activeChatId: null,
  messages: [],
  todos: [],
  context: null,
  skills: [],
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
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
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

  // Usage remaining
  const windows = state.me?.quota?.windows || [];
  const worst = windows.reduce((acc, w) => (!acc || (w.percent || 0) > (acc.percent || 0) ? w : acc), null);
  if (worst) {
    $('usageBtn').classList.remove('hidden');
    $('usageLabel').textContent = formatTokens(worst.remaining);
  } else {
    $('usageBtn').classList.add('hidden');
  }

  $('modelLabel').textContent = currentModel().name || currentModel().id;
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
      ? `${plan?.displayName || 'Free'}${worst ? ` · ${formatTokens(worst.remaining)} left` : ''}`
      : 'Connect your Gatita account';
  }

  $('runningPill').classList.toggle('hidden', !state.running);
  $('statusVersion').textContent = `v${state.version}`;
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
  $('sidebarSkillsCount').textContent = `${state.skills.length} skill${state.skills.length === 1 ? '' : 's'}`;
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
    topLabel.textContent = 'working…';
    topLabel.classList.remove('hidden');
  } else if (isPlan) {
    topLabel.textContent = 'plan mode — read-only planning';
    topLabel.classList.remove('hidden');
  } else {
    topLabel.classList.add('hidden');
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
    const questions = Array.isArray(ask.questions) ? ask.questions : [];
    const q = questions[0] || { prompt: ask.prompt || 'Gatita has a question:', options: [] };
    dock.classList.remove('hidden');
    dock.innerHTML = `
      <div class="approval-title">
        <span>ᓚᘏᗢ gatita asks</span>
      </div>
      <div class="approval-detail">${escapeHtml(q.prompt || q.question || '')}</div>
      <div class="approval-actions">
        ${(q.options || []).map((opt) => `
          <button class="btn btn-primary" data-ask-opt="${escapeHtml(opt.label || opt)}">${escapeHtml(opt.label || opt)}</button>
        `).join('')}
        <input class="field-input" id="askOtherInput" placeholder="Or type a custom reply and press Enter…" style="flex:1;min-width:180px;" />
        <button class="btn btn-danger" data-ask-cancel="1">Cancel</button>
      </div>
    `;
    const otherInput = $('askOtherInput');
    if (otherInput) {
      otherInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && otherInput.value.trim()) {
          respondAsk({ answer: otherInput.value.trim() });
        }
      });
    }
    return;
  }

  dock.classList.add('hidden');
  dock.innerHTML = '';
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

      <div class="modal-divider"></div>
      <div class="modal-section-label">Safety &amp; Account</div>
      <div class="setting-row" data-open-sub="permissions">
        <div>
          <div class="setting-label">Tool approvals</div>
          <div class="setting-detail">Choose which actions run automatically</div>
        </div>
        <span class="kbd">Configure →</span>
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
          if (key === 'mode') await updateConfig({ mode: state.config.mode === 'plan' ? 'build' : 'plan' });
          else await updateConfig({ [key]: state.config[key] === false ? true : !state.config[key] });
          openSettingsModal();
          return;
        }
        const sub = e.target.closest('[data-open-sub]');
        if (sub) {
          if (sub.dataset.openSub === 'permissions') openPermissionsModal();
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
  const listHtml = state.models.length
    ? state.models.map((m) => `
      <div class="setting-row" data-pick-model="${escapeHtml(m.id)}">
        <div>
          <div class="setting-label">${escapeHtml(m.name || m.id)}</div>
          <div class="setting-detail">${escapeHtml(m.id)}${m.contextWindow ? ` · ${formatTokens(m.contextWindow)} context` : ''}${m.locked ? ' · Upgrade required' : ''}</div>
        </div>
        <span class="badge ${m.locked ? 'badge-off' : m.id === curId ? 'badge-accent' : 'badge-off'}">${m.locked ? 'Locked' : m.id === curId ? 'Active' : 'Use'}</span>
      </div>
    `).join('')
    : '<div class="setting-detail" style="padding:12px;">Sign in to load Gatita models.</div>';

  openModal({
    title: 'Models',
    subtitle: currentModel().name || curId,
    bodyHtml: listHtml,
    footer: 'Click a model to switch · Esc to close',
    onBind: (body, signal) => {
      body.addEventListener('click', async (e) => {
        const row = e.target.closest('[data-pick-model]');
        if (!row) return;
        const id = row.dataset.pickModel;
        await updateConfig({ defaultModel: id });
        if (state.activeChatId) {
          await api(`/api/chats/${encodeURIComponent(state.activeChatId)}`, { method: 'PATCH', body: { model: id } });
        }
        await refreshBootstrap();
        closeModal();
        showToast(`Model set to ${id}`);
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
    title: 'usage & limits',
    subtitle: 'loading…',
    bodyHtml: '<div class="setting-detail">Fetching current quota…</div>',
  });
  try {
    const data = await api('/api/usage');
    const windows = data.me?.quota?.windows || [];
    const rows = windows.length
      ? windows.map((w) => {
        const pct = Math.min(100, Math.round(w.percent || 0));
        return `<div class="setting-row" style="flex-direction:column;align-items:stretch;cursor:default;">
          <div style="display:flex;justify-content:space-between;">
            <span class="setting-label">${escapeHtml(w.label || w.name || 'Window')}</span>
            <span class="setting-detail">${formatTokens(w.used)} / ${formatTokens(w.limit)} (${pct}%)</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        </div>`;
      }).join('')
      : '<div class="setting-detail">No active quota windows reported.</div>';
    openModal({
      title: 'usage & limits',
      subtitle: data.me?.plan?.displayName || 'Free',
      bodyHtml: rows,
      footer: 'esc close',
    });
  } catch (err) {
    openModal({ title: 'usage & limits', bodyHtml: `<div class="setting-detail" style="color:var(--danger);">${escapeHtml(err.message)}</div>` });
  }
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
    { tab: 'quick', ico: '⚙', label: 'Open settings', hint: 'Ctrl ,', run: () => openSettingsModal() },
    { tab: 'quick', ico: '◇', label: state.config.mode === 'plan' ? 'Switch to Build mode' : 'Switch to Plan mode', hint: 'Shift Tab', run: () => togglePlanMode() },
    { tab: 'quick', ico: '⏱', label: `Timeout (${state.config.chatTimeoutLabel || '180s'})`, hint: 'Cycle', run: () => cycleTimeout() },
    { tab: 'quick', ico: '⌂', label: 'Change workspace folder', hint: '', run: () => openWorkspaceModal() },
    { tab: 'workspace', ico: '⇳', label: 'Compact conversation', hint: '', run: () => compactChat() },
    { tab: 'workspace', ico: '◔', label: 'Usage & limits', hint: '', run: () => openUsageModal() },
    { tab: 'workspace', ico: '●', label: state.authenticated ? 'Account settings' : 'Sign in', hint: '', run: () => openLoginModal() },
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

  switch (cmd) {
    case 'settings': openSettingsModal(); return true;
    case 'model': openModelsModal(); return true;
    case 'usage': openUsageModal(); return true;
    case 'login': openLoginModal(); return true;
    case 'cwd': openWorkspaceModal(); return true;
    case 'new': await createNewChat(); return true;
    case 'plan': await updateConfig({ mode: 'plan' }); showToast('Plan mode on.'); return true;
    case 'build': await updateConfig({ mode: 'build' }); showToast('Build mode on.'); return true;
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
      if (arg && state.themeNames.includes(arg)) {
        await updateConfig({ theme: arg });
        showToast(`Theme: ${arg}.`);
      } else {
        await cycleTheme();
      }
      return true;
    case 'timeout': {
      if (!arg) { await cycleTimeout(); return true; }
      const map = { '60': 60, '60s': 60, '180': 180, '180s': 180, '240': 240, '240s': 240, '0': 0, unlimited: 0, off: 0, none: 0 };
      if (map[arg.toLowerCase()] === undefined) {
        showToast('Choose: 60s, 180s, 240s, or unlimited.', 'warning');
        return true;
      }
      const sec = map[arg.toLowerCase()];
      await updateConfig({ chatTimeoutSec: sec });
      showToast(`Gatita timeout: ${sec === 0 ? 'unlimited' : `${sec}s`}.`);
      return true;
    }
    case 'goal':
      if (!arg || arg.toLowerCase() === 'stop' || arg.toLowerCase() === 'clear') {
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
        goal: extra.goal !== undefined ? extra.goal : state.activeGoal,
      },
    });
  } catch (err) {
    state.running = false;
    stopElapsedTimer();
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
  on('error', (ev) => {
    showToast(ev.message || 'Gatita encountered an error.', 'danger');
    setFlash(ev.message || 'error');
  });
  on('run_end', async () => {
    state.running = false;
    state.pendingApproval = null;
    state.pendingAsk = null;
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
  $('usageBtn').addEventListener('click', openUsageModal);
  $('modelBtn').addEventListener('click', openModelsModal);
  $('settingsBtn').addEventListener('click', openSettingsModal);
  $('accountBtn').addEventListener('click', () => openLoginModal());
  $('newChatTabBtn').addEventListener('click', createNewChat);
  $('sidebarNewChatBtn').addEventListener('click', createNewChat);
  $('paletteBtn').addEventListener('click', openPaletteModal);
  $('sidebarTimeoutBtn').addEventListener('click', cycleTimeout);
  $('sidebarThemeBtn').addEventListener('click', cycleTheme);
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

  $('approvalDock').addEventListener('click', (e) => {
    const apr = e.target.closest('[data-approve]');
    if (apr) { respondApproval(apr.dataset.approve); return; }
    const askOpt = e.target.closest('[data-ask-opt]');
    if (askOpt) { respondAsk({ answer: askOpt.dataset.askOpt }); return; }
    if (e.target.closest('[data-ask-cancel]')) respondAsk({ cancelled: true });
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
      if (state.running) return;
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
  if (controls) controls.classList.remove('hidden');

  const doDrag = () => {
    if (invoke) {
      invoke('drag_window').catch(() => tauriWin?.startDragging?.().catch(() => {}));
    } else {
      tauriWin?.startDragging?.().catch(() => {});
    }
  };
  const doMin = () => {
    if (invoke) invoke('minimize_window').catch(() => tauriWin?.minimize?.());
    else tauriWin?.minimize?.();
  };
  const doMax = () => {
    if (invoke) invoke('toggle_maximize_window').catch(() => tauriWin?.toggleMaximize?.());
    else tauriWin?.toggleMaximize?.();
  };
  const doClose = () => {
    if (invoke) invoke('close_window').catch(() => tauriWin?.close?.());
    else tauriWin?.close?.();
  };

  $('winMinBtn')?.addEventListener('click', doMin);
  $('winMaxBtn')?.addEventListener('click', doMax);
  $('winCloseBtn')?.addEventListener('click', doClose);

  // Make both the topbar and the sidebar brand header draggable on Linux, macOS, and Windows.
  for (const el of [$('topHeader'), document.querySelector('.brand-row')]) {
    if (!el) continue;
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('button, input, a, .chat-tab, .pill')) return;
      e.preventDefault();
      if (e.detail === 2) doMax();
      else doDrag();
    });
  }
}

async function init() {
  initWindowControls();
  bindEvents();
  connectEvents();
  try {
    await refreshBootstrap();
    if (!state.authenticated) openLoginModal();
  } catch (err) {
    showToast(`Failed to connect: ${err.message}`, 'danger');
  }
}

init();
