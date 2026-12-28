'use strict';
// Claude Bridge - interface (roda no WebView2 do cliente). Comunicacao com o host C# via chrome.webview.

const $ = (id) => document.getElementById(id);
const host = window.chrome && window.chrome.webview;
const pendingReplies = new Map();
let ridSeq = 0;
// Voz humana no app do Windows: toca em fluxo o MP3 neural do servidor local do Claude Bridge (127.0.0.1:8765).
// Se falhar, tenta de novo com a voz humana; a voz robotica do Windows so e usada se o usuario escolher 'aparelho'.
const winVoice = { gen: 0, audio: null, token: null };
function winStopVoice() { winVoice.gen++; if (winVoice.audio) { try { winVoice.audio.pause(); } catch {} winVoice.audio = null; } }
async function winTtsToken() {
  if (winVoice.token) return winVoice.token;
  const r = await fetch('http://127.0.0.1:8765/api/local-pair', { cache: 'no-store' });
  if (!r.ok) throw new Error('pair ' + r.status);
  return (winVoice.token = (await r.json()).token);
}
function winSpeak(text) {
  winStopVoice();
  const gen = winVoice.gen;
  const parts = []; let cur = '';
  for (const s of String(text || '').replace(/\s+/g, ' ').match(/[^.!?;:\n]+[.!?;:\n]*|[.!?;:\n]+/g) || []) {
    if (cur && (cur + s).length > (parts.length ? 1200 : 110)) { parts.push(cur.trim()); cur = ''; } // o audio vem em fluxo
    cur += s;
  }
  if (cur.trim()) parts.push(cur.trim());
  const chunks = parts.filter((c) => /[\p{L}\p{N}]/u.test(c));
  if (!chunks.length) { onHostMessage({ type: 'speak_done' }); return; }
  const els = [];
  const url = (t, i) => 'http://127.0.0.1:8765/api/tts?t=' + encodeURIComponent(t) + '&voz=' + encodeURIComponent(localStorage.getItem('cb_voz') || '') + '&text=' + encodeURIComponent(chunks[i]);
  const tries = [];
  let playAt = null;
  // deu erro: tenta de novo com a voz humana (nunca cai na voz robotica do Windows)
  const fallback = (i, err) => {
    if (gen !== winVoice.gen) return;
    tries[i] = (tries[i] || 0) + 1;
    if (!playAt || (err && err.name === 'NotAllowedError')) { winVoice.audio = null; onHostMessage({ type: 'speak_done' }); return; }
    if (tries[i] <= 2) { els[i] = null; setTimeout(() => playAt(i), 400 * tries[i]); return; }
    playAt(i + 1);
  };
  winTtsToken().then((t) => {
    const get = (i) => { if (!els[i]) { const a = new Audio(); a.preload = 'auto'; a.src = url(t, i) + (tries[i] ? '&r=' + tries[i] : ''); els[i] = a; } return els[i]; };
    playAt = (i) => {
      if (gen !== winVoice.gen) return;
      if (i >= chunks.length) { winVoice.audio = null; onHostMessage({ type: 'speak_done' }); return; }
      const a = get(i); winVoice.audio = a;
      let fim = false;
      a.onended = () => { if (fim) return; fim = true; playAt(i + 1); };
      a.onerror = () => { if (!fim && winVoice.audio === a) { fim = true; winVoice.token = null; fallback(i); } };
      a.onplaying = () => { if (i + 1 < chunks.length) get(i + 1); };
      a.play().catch((e) => { if (!fim && winVoice.audio === a) { fim = true; fallback(i, e); } });
    };
    playAt(0);
    if (chunks.length > 1) get(1); // a 2a parte (em fluxo) ja comeca a baixar
  }).catch(() => fallback(0));
}
// Botao flutuante "Parar voz": aparece enquanto a voz (Francisca etc.) le a resposta; um toque cala na hora.
let vozBtn = null;
function mostrarPararVoz(on) {
  if (!vozBtn) {
    if (!on || !document.body) return;
    vozBtn = document.createElement('button');
    vozBtn.id = 'stopVoiceBtn'; vozBtn.type = 'button';
    vozBtn.textContent = '⏹ Parar voz';
    vozBtn.title = 'Parar a leitura em voz alta';
    vozBtn.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:calc(120px + env(safe-area-inset-bottom,0px));z-index:9999;padding:12px 24px;border:0;border-radius:999px;background:#d93025;color:#fff;font-size:16px;font-weight:600;box-shadow:0 4px 16px rgba(0,0,0,.35);cursor:pointer;display:none';
    vozBtn.onclick = () => { call('stopSpeaking'); setListening(null); };
    document.body.appendChild(vozBtn);
  }
  vozBtn.style.display = on ? 'block' : 'none';
}
function call(cmd, args = {}) {
  if (cmd === 'speak') mostrarPararVoz(true);
  else if (cmd === 'stopSpeaking') mostrarPararVoz(false);
  if (host && !host.isWeb && localStorage.getItem('cb_voz') !== 'aparelho') {
    if (cmd === 'speak') { winSpeak(args.text); host.postMessage({ cmd: 'stopSpeaking', rid: 'v' + (++ridSeq) }); return Promise.resolve(true); }
    if (cmd === 'stopSpeaking') winStopVoice();
  }
  return new Promise((resolve, reject) => {
    const rid = 'r' + (++ridSeq);
    pendingReplies.set(rid, { resolve, reject });
    host.postMessage({ cmd, rid, ...args });
  });
}

const state = {
  init: null, settings: { workspace: '', permissionMode: 'default', model: '', speak: true, autoSend: true },
  index: [], open: new Map(), current: null, busyConv: null, connected: false, recording: false, dictBase: '',
  claudeActive: false
};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const newId = () => new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 8);

// ---------------- Markdown ----------------
const codeStore = [];
marked.use({
  gfm: true, breaks: false,
  renderer: {
    code(code, info) {
      let text = code, lang = info;
      if (code && typeof code === 'object') { text = code.text; lang = code.lang; }
      lang = (lang || '').trim().split(/\s+/)[0];
      let html;
      try { html = lang && hljs.getLanguage(lang) ? hljs.highlight(text, { language: lang }).value : hljs.highlightAuto(text).value; }
      catch { html = escapeHtml(text); }
      const idx = codeStore.push(text) - 1;
      return `<div class="codeblock"><div class="cb-head"><span>${escapeHtml(lang || 'código')}</span><button data-copy="${idx}">` +
        `<svg viewBox="0 0 24 24" width="14" height="14"><rect x="8" y="8" width="12" height="12" rx="2" stroke="currentColor" stroke-width="2" fill="none"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" stroke="currentColor" stroke-width="2" fill="none"/></svg>` +
        `<span>Copiar código</span></button></div><pre><code class="hljs">${html}</code></pre></div>`;
    }
  }
});
function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function renderMd(text) { return DOMPurify.sanitize(marked.parse(text || ''), { ADD_ATTR: ['data-copy'] }); }
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  copyText(codeStore[+b.dataset.copy] ?? '', b.querySelector('span'));
});
function copyText(t, labelEl) {
  navigator.clipboard.writeText(t).then(() => {
    if (labelEl) { const o = labelEl.textContent; labelEl.textContent = 'Copiado!'; setTimeout(() => (labelEl.textContent = o), 1500); }
    else toast('Copiado!');
  }).catch(() => toast('Não foi possível copiar.', true));
}
// Texto para a leitura em voz alta: so o que foi feito. Caminhos de pastas, nomes de arquivos, links e codigo
// nao sao lidos (ficam na tela, para ler depois) — o usuario nao quer ouvir "barra invertida barra invertida...".
const SPEECH_EXT = 'js|mjs|cjs|ts|tsx|jsx|json|java|kt|py|ps1|psm1|bat|cmd|sh|md|html?|css|xml|gradle|apk|aab|exe|msi|txt|log|ya?ml|toml|ini|cfg|conf|png|jpe?g|gif|svg|webp|ico|mp3|mp4|wav|ogg|zip|7z|rar|dll|jar|properties|lock|env|csv|xlsx?|docx?|pdf|pptx?|sql|db|jks|mdl';
const SPEECH_FILE = new RegExp('(^|[\\s(\\[\'"])[\\w.%~-]+\\.(?:' + SPEECH_EXT + ')(?=$|[\\s),.;:!?\\]\'"])', 'gi');
const SPEECH_PATH = /(?:\b[A-Za-z]:[\\/]|%\w+%[\\/]?|\\\\|~[\\/]|\.{1,2}[\\/]|(?<![\w/])\/(?:c|d|mnt|usr|home|tmp|etc|var|opt|data|sdcard|storage)\/)[^\s`'"<>|*?,;()]*/gi;
const SPEECH_TECH = new RegExp('[\\\\/]|[=(){}<>;$%@]|^\\.|^--?\\w|^[\\w-]+(\\.[\\w-]+)+$|\\.(?:' + SPEECH_EXT + ')$', 'i');
function plainForSpeech(md) {
  const lines = (md || '').replace(/```[\s\S]*?```/g, '\n').split('\n');
  const out = [];
  for (const line of lines) {
    let t = line
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, (m, txt) => (SPEECH_TECH.test(txt.trim()) ? ' ' : txt))
      .replace(/`([^`\n]+)`/g, (m, c) => (SPEECH_TECH.test(c.trim()) ? ' ' : c))
      .replace(/<?https?:\/\/[^\s>)]+>?/g, ' ')
      .replace(SPEECH_PATH, ' ')
      .replace(SPEECH_FILE, '$1 ');
    const removed = t !== line;
    t = t.replace(/\(\s*[,.;:]?\s*\)/g, ' ').replace(/\s+([,.;:!?])/g, '$1').replace(/([,;:])(?:\s*[,;:])+/g, '$1');
    const words = t.replace(/[#*_>|~`\-]/g, ' ').trim();
    const isList = /^\s*(?:[-*+]|\d+[.)])\s/.test(line);
    // linha que era so arquivo/caminho, ou "Instalador gerado: <caminho>": pula inteira
    const drop = (!/\p{L}{2,}/u.test(words) && (isList || removed)) || (removed && /:\s*$/.test(words));
    out.push({ t, drop, colon: /:\s*$/.test(words), blank: !drop && !words });
  }
  // "Arquivos alterados:" seguido so de arquivos (ja tirados): pula o titulo tambem
  const keep = out.filter((o, i) => {
    if (o.drop) return false;
    if (!o.colon) return true;
    const next = out.slice(i + 1).find((x) => !x.blank);
    return !!next && !next.drop;
  });
  return keep.map((o) => o.t).join('\n')
    .replace(/[#*_>|~-]{1,3}/g, ' ').replace(/\s+([,.;:!?])/g, '$1').replace(/\s+/g, ' ').trim();
}

// ---------------- Toast ----------------
let toastTimer;
function toast(msg, err, action) {
  const t = $('toast');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = msg;
  if (action) { const b = document.createElement('button'); b.className = 'btn'; b.style.marginLeft = '10px'; b.textContent = action.label; b.onclick = () => { action.fn(); t.classList.add('hidden'); }; t.appendChild(b); }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), action ? 12000 : 4500);
}

// ---------------- Conversas ----------------
async function refreshIndex() {
  const list = await call('listConversations');
  state.index = (list || []).filter((c) => c.id).sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  renderSidebar();
}
function renderSidebar() {
  const nav = $('convList'); nav.innerHTML = '';
  const q = $('search').value.trim().toLowerCase();
  const today = new Date().toDateString();
  const week = Date.now() - 7 * 864e5;
  const groups = { 'Hoje': [], 'Últimos 7 dias': [], 'Mais antigas': [] };
  for (const c of state.index) {
    if (q && !(c.title || '').toLowerCase().includes(q)) continue;
    const d = new Date(c.updatedAt || 0);
    (d.toDateString() === today ? groups['Hoje'] : d.getTime() > week ? groups['Últimos 7 dias'] : groups['Mais antigas']).push(c);
  }
  for (const [g, items] of Object.entries(groups)) {
    if (!items.length) continue;
    const l = document.createElement('div'); l.className = 'group-label'; l.textContent = g; nav.appendChild(l);
    for (const c of items) nav.appendChild(convRow(c));
  }
  if (!state.index.length) nav.innerHTML = '<div class="group-label">Nenhuma conversa ainda</div>';
}
function convRow(c) {
  const row = document.createElement('div');
  row.className = 'conv' + (state.current && state.current.id === c.id ? ' active' : '');
  row.innerHTML = (state.busyConv === c.id ? '<span class="busy-dot"></span>' : '') + `<span class="name"></span><span class="acts">
    <button data-a="ren" title="Renomear"><svg viewBox="0 0 24 24" width="14" height="14"><path d="M4 20h4L19 9l-4-4L4 16v4z" stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round"/></svg></button>
    <button data-a="del" title="Excluir"><svg viewBox="0 0 24 24" width="14" height="14"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round"/></svg></button></span>`;
  row.querySelector('.name').textContent = c.title || 'Nova conversa';
  row.onclick = (e) => {
    const a = e.target.closest('[data-a]');
    if (a && a.dataset.a === 'ren') return startRename(row, c);
    if (a && a.dataset.a === 'del') return deleteConv(c, row);
    openConversation(c.id);
  };
  return row;
}
function startRename(row, c) {
  const name = row.querySelector('.name');
  const inp = document.createElement('input'); inp.value = c.title || '';
  name.replaceWith(inp); inp.focus(); inp.select();
  let done = false;
  const finish = async (save) => {
    if (done) return; done = true;
    const t = inp.value.trim();
    if (save && t) {
      const conv = await getConv(c.id);
      conv.title = t; conv.titleManual = true; await saveConv(conv, true);
      if (state.current && state.current.id === c.id) $('convTitle').textContent = t;
    }
    refreshIndex();
  };
  inp.onkeydown = (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); e.stopPropagation(); };
  inp.onblur = () => finish(true);
  inp.onclick = (e) => e.stopPropagation();
}
async function deleteConv(c, row) {
  if (row.dataset.confirm !== '1') {
    row.dataset.confirm = '1';
    const name = row.querySelector('.name'); const old = name.textContent;
    name.textContent = 'Clique de novo para excluir'; name.style.color = 'var(--err)';
    setTimeout(() => { row.dataset.confirm = ''; name.textContent = old; name.style.color = ''; }, 3000);
    return;
  }
  if (state.busyConv === c.id) { send({ type: 'interrupt' }); }
  await call('deleteConversation', { id: c.id });
  state.open.delete(c.id);
  if (state.current && state.current.id === c.id) newConversation();
  refreshIndex();
}
async function getConv(id) {
  if (state.open.has(id)) return state.open.get(id);
  const raw = await call('loadConversation', { id });
  if (!raw) return null;
  const conv = JSON.parse(raw);
  state.open.set(id, conv);
  return conv;
}
const saveTimers = new Map();
async function saveConv(conv, now) {
  if (!conv.items.length && !conv.title) return;
  const doSave = () => { saveTimers.delete(conv.id); return call('saveConversation', { id: conv.id, data: JSON.stringify(conv) }).catch((e) => toast('Falha ao salvar: ' + e, true)); };
  clearTimeout(saveTimers.get(conv.id));
  if (now) return doSave();
  saveTimers.set(conv.id, setTimeout(doSave, 1500));
}
function newConversation() {
  state.current = { id: newId(), title: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), sessionId: null, cwd: state.settings.workspace || (state.init && state.init.workspace) || '', items: [] };
  state.open.set(state.current.id, state.current);
  renderConversation();
  renderSidebar();
  $('input').focus();
  warmSession();
}
// Sessao nova ja aberta: assim que o aplicativo (ou o celular) abre e conecta, o Claude Code e iniciado
// do zero para a conversa nova, sem esperar a primeira mensagem.
function warmSession() {
  const conv = state.current;
  if (!state.connected || !conv || conv.items.length || conv.sessionId || state.busyConv || state.warmedConv === conv.id) return;
  state.warmedConv = conv.id;
  send({ type: 'start_session', convId: conv.id, cwd: conv.cwd, permissionMode: state.settings.permissionMode, model: state.settings.model || undefined });
}
async function openConversation(id) {
  const conv = await getConv(id);
  if (!conv) { toast('Conversa não encontrada.', true); return refreshIndex(); }
  state.current = conv;
  renderConversation();
  renderSidebar();
}

// ---------------- Renderizacao das mensagens ----------------
const elByUid = new Map();
let renderQueued = new Set(), rafPending = false;
function renderConversation() {
  const conv = state.current;
  $('messages').innerHTML = ''; elByUid.clear(); codeStore.length = 0;
  $('welcome').classList.toggle('hidden', conv.items.length > 0);
  $('convTitle').textContent = conv.title || 'Nova conversa';
  $('convFolder').textContent = conv.cwd ? '📁 ' + conv.cwd : '';
  for (const it of conv.items) appendItemEl(it);
  updateBusyUI();
  scrollBottom(true);
}
function appendItemEl(it) {
  const el = buildItem(it);
  if (!el) return;
  $('messages').appendChild(el);
  elByUid.set(it.uid, el);
}
function scheduleRender(it) {
  renderQueued.add(it);
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    const nearBottom = isNearBottom();
    for (const x of renderQueued) {
      const old = elByUid.get(x.uid);
      const el = buildItem(x);
      if (old) old.replaceWith(el); else $('messages').appendChild(el);
      elByUid.set(x.uid, el);
    }
    renderQueued.clear();
    if (nearBottom) scrollBottom();
  });
}
function isNearBottom() { const s = $('scroller'); return s.scrollHeight - s.scrollTop - s.clientHeight < 160; }
function scrollBottom(force) { const s = $('scroller'); if (force || isNearBottom()) s.scrollTop = s.scrollHeight; }

const TOOL_NAMES = { Bash: 'Terminal', PowerShell: 'PowerShell', Write: 'Criar arquivo', Edit: 'Editar arquivo', MultiEdit: 'Editar arquivo', Read: 'Ler arquivo', Glob: 'Buscar arquivos', Grep: 'Buscar texto', WebFetch: 'Abrir página', WebSearch: 'Pesquisar na web', Task: 'Subagente', Agent: 'Subagente', TodoWrite: 'Lista de tarefas', NotebookEdit: 'Editar notebook' };
function parseInput(s) { try { return JSON.parse(s); } catch { return null; } }
function toolSummary(name, inputStr) {
  const i = parseInput(inputStr) || {};
  return i.command || i.file_path || i.path || i.pattern || i.url || i.query || i.description || i.prompt || (inputStr || '').slice(0, 120);
}
function buildItem(it) {
  const d = document.createElement('div');
  switch (it.k) {
    case 'user':
      d.className = 'msg user';
      d.innerHTML = '<div class="bubble"></div>'; d.firstChild.textContent = it.text;
      return d;
    case 'assistant': {
      d.className = 'msg assistant';
      d.innerHTML = '<div class="avatar">✳</div><div class="body"><div class="md"></div></div>';
      const md = d.querySelector('.md');
      md.innerHTML = renderMd(it.text);
      if (!it.final && state.busyConv === state.current.id) md.classList.add('cursor');
      if (it.meta) {
        const m = document.createElement('div'); m.className = 'meta';
        m.innerHTML = `<span>${escapeHtml(it.meta)}</span><button title="Copiar resposta"><svg viewBox="0 0 24 24" width="14" height="14"><rect x="8" y="8" width="12" height="12" rx="2" stroke="currentColor" stroke-width="2" fill="none"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" stroke="currentColor" stroke-width="2" fill="none"/></svg></button><button title="Ler em voz alta"><svg viewBox="0 0 24 24" width="14" height="14"><path d="M4 9v6h4l5 4V5L8 9H4zM16 9a4 4 0 0 1 0 6" stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round"/></svg></button>`;
        const [bc, bs] = m.querySelectorAll('button');
        bc.onclick = () => copyText(it.text);
        bs.onclick = () => call('speak', { text: plainForSpeech(it.text) });
        d.querySelector('.body').appendChild(m);
      }
      return d;
    }
    case 'tool': {
      const det = document.createElement('details');
      det.className = 'tool' + (it.output != null ? (it.isError ? ' err' : ' done') : '');
      const st = it.output == null ? '<span class="spinner" style="width:11px;height:11px"></span>' : it.isError ? '✗ erro' : '✓';
      det.innerHTML = `<summary><span>🔧</span><span class="tname"></span><span class="tdesc"></span><span class="tstate">${st}</span></summary><div class="label">Entrada</div><pre class="tin"></pre>`;
      det.querySelector('.tname').textContent = (it.sub ? '↳ ' : '') + (TOOL_NAMES[it.name] || it.name);
      det.querySelector('.tdesc').textContent = toolSummary(it.name, it.input);
      det.querySelector('.tin').textContent = it.input;
      if (it.output != null) { const l = document.createElement('div'); l.className = 'label'; l.textContent = 'Resultado'; const p = document.createElement('pre'); p.textContent = it.output || '(vazio)'; det.append(l, p); }
      if (it.openState) det.open = true;
      det.ontoggle = () => (it.openState = det.open);
      return det;
    }
    case 'perm': {
      d.className = 'perm';
      const i = parseInput(it.input);
      const titles = { Bash: 'executar um comando', PowerShell: 'executar um comando PowerShell', Write: 'criar/sobrescrever um arquivo', Edit: 'editar um arquivo', MultiEdit: 'editar um arquivo', WebFetch: 'acessar uma página', ExitPlanMode: 'sair do modo de planejamento e executar o plano' };
      d.innerHTML = `<div class="ptitle">⚠ O Claude quer ${escapeHtml(titles[it.toolName] || 'usar a ferramenta ' + it.toolName)}</div><pre></pre>`;
      let body = it.input;
      if (i) {
        if (i.command) body = i.command + (i.description ? '\n\n# ' + i.description : '');
        else if (i.file_path && i.content != null) body = i.file_path + '\n\n' + String(i.content).slice(0, 3000);
        else if (i.file_path && i.old_string != null) body = i.file_path + '\n\n- ' + String(i.old_string).slice(0, 1500) + '\n+ ' + String(i.new_string).slice(0, 1500);
        else if (i.plan) body = i.plan;
      }
      if (it.blockedPath) body += '\n\n(caminho fora das pastas permitidas: ' + it.blockedPath + ')';
      d.querySelector('pre').textContent = body;
      if (it.decision) {
        const s = document.createElement('div'); s.className = 'decided';
        s.textContent = { allow: '✓ Permitido', always: '✓ Permitido (sempre nesta sessão)', deny: '✗ Negado', cancel: '— Cancelado' }[it.decision] || it.decision;
        d.appendChild(s);
      } else {
        const b = document.createElement('div'); b.className = 'pbtns';
        b.innerHTML = '<button class="btn">Permitir</button><button class="btn ghost">Permitir sempre nesta sessão</button><button class="btn danger">Negar</button>';
        const [ba, bal, bd] = b.querySelectorAll('button');
        ba.onclick = () => decide(it, 'allow'); bal.onclick = () => decide(it, 'always'); bd.onclick = () => decide(it, 'deny');
        d.appendChild(b);
      }
      return d;
    }
    case 'notice':
      d.className = 'notice' + (it.err ? ' err' : '');
      d.textContent = it.text;
      return d;
  }
  return null;
}
function decide(it, decision) {
  it.decision = decision;
  send({ type: 'permission_response', id: it.id, allow: decision !== 'deny', always: decision === 'always' });
  const conv = convOf(it.convId); if (conv) { saveConv(conv); if (conv === state.current) scheduleRender(it); }
}

// ---------------- Envio ----------------
function send(msg) { return call('send', { msg: JSON.stringify(msg) }); }
function convOf(id) { return id ? state.open.get(id) : null; }
function pushItem(conv, it) {
  it.uid = it.uid || uid();
  conv.items.push(it);
  conv.updatedAt = new Date().toISOString();
  if (conv === state.current) { $('welcome').classList.add('hidden'); appendItemEl(it); scrollBottom(); }
  return it;
}
async function sendMessage(text) {
  text = (text ?? $('input').value).trim();
  if (!text) return;
  const conv = state.current;
  if (state.busyConv && state.busyConv !== conv.id) {
    toast('O Claude ainda está trabalhando em outra conversa. Interrompa-a ou aguarde.', true); return;
  }
  if (state.recording) await call('speechStop');
  for (let i = pendingAudio.length - 1; i >= 0; i--) if (pendingAudio[i].kind === 'speak') pendingAudio.splice(i, 1); // resposta antiga: nao le mais
  $('input').value = ''; autoGrow();
  if (!conv.title) { conv.title = text.replace(/\s+/g, ' ').slice(0, 48) + (text.length > 48 ? '…' : ''); $('convTitle').textContent = conv.title; }
  pushItem(conv, { k: 'user', text, ts: Date.now() });
  conv.turnStart = Date.now();
  setBusy(conv.id);
  await saveConv(conv, true);
  refreshIndex();
  const r = await send({ type: 'user', convId: conv.id, text, sessionId: conv.sessionId, cwd: conv.cwd, permissionMode: state.settings.permissionMode, model: state.settings.model || undefined });
  if (r === false) { pushItem(conv, { k: 'notice', err: true, text: 'Não foi possível enviar: sem conexão.' }); setBusy(null); }
}
function setBusy(convId) {
  state.busyConv = convId;
  updateBusyUI(); renderSidebar();
}
function updateBusyUI() {
  const busyHere = state.current && state.busyConv === state.current.id;
  $('activity').classList.toggle('hidden', !state.busyConv);
  $('activityText').textContent = busyHere ? 'Claude está trabalhando…' : 'Claude trabalhando em outra conversa…';
  $('stopBtn').classList.toggle('hidden', !busyHere);
  $('sendBtn').classList.toggle('hidden', busyHere);
  $('sendBtn').disabled = !$('input').value.trim();
}

// ---------------- Eventos vindos do host / agente ----------------
const streamItems = new Map(); // "convId|msgId:index" -> item
function lastOpenAssistant(conv) { return null; }
function onHostMessage(m) {
  if (m.type === 'reply') {
    const p = pendingReplies.get(m.rid); if (!p) return; pendingReplies.delete(m.rid);
    return m.error ? p.reject(m.error) : p.resolve(m.result);
  }
  const conv = convOf(m.convId);
  switch (m.type) {
    case 'conn': return onConn(m);
    case 'agent_ready': setConn('on', 'Conectado', 'Claude Code pronto para iniciar'); break;
    case 'claude_starting': state.claudeActive = true; setConnDetail(); break;
    case 'session':
      if (conv) { conv.sessionId = m.sessionId; conv.model = m.model; saveConv(conv); }
      state.claudeActive = true; state.model = m.model; setConnDetail();
      break;
    case 'status':
      if (m.busy) setBusy(m.convId); else if (state.busyConv === m.convId) { setBusy(null); finalizeStreams(conv); }
      break;
    case 'delta': {
      if (!conv) break;
      const key = conv.id + '|' + m.msgId + ':' + m.index;
      let it = streamItems.get(key);
      if (!it) { it = pushItem(conv, { k: 'assistant', text: '', final: false, key: m.msgId + ':' + m.index }); streamItems.set(key, it); }
      it.text += m.text;
      if (conv === state.current) scheduleRender(it);
      break;
    }
    case 'assistant_text': {
      if (!conv) break;
      // O indice do bloco no streaming pode diferir do indice na mensagem final (ex.: bloco de raciocinio antes);
      // por isso procura o item em streaming da mesma mensagem cujo texto corresponde.
      let key = conv.id + '|' + m.msgId + ':' + m.index;
      let it = streamItems.get(key);
      if (!it || !m.text.startsWith(it.text.slice(0, 40))) {
        const norm = (s) => s.replace(/\s+/g, ' ').trim();
        const cands = [...streamItems].filter(([k]) => k.startsWith(conv.id + '|' + m.msgId + ':'));
        const hit = cands.find(([, x]) => norm(m.text).startsWith(norm(x.text).slice(0, 40))) || cands[0];
        if (hit) { key = hit[0]; it = hit[1]; }
      }
      if (!it) {
        // sem streaming correspondente: evita duplicar um texto identico ja exibido
        it = conv.items.find((x) => x.k === 'assistant' && x.key && x.key.startsWith(m.msgId + ':') && x.text === m.text);
        if (!it) it = pushItem(conv, { k: 'assistant', text: m.text, final: true, key: m.msgId + ':' + m.index });
      }
      else { it.text = m.text; it.final = true; streamItems.delete(key); }
      if (conv === state.current) scheduleRender(it);
      saveConv(conv);
      break;
    }
    case 'tool_use':
      if (conv) { pushItem(conv, { k: 'tool', id: m.id, name: m.name, input: m.input, sub: m.sub }); saveConv(conv); }
      break;
    case 'tool_result':
      if (conv) {
        const it = conv.items.find((x) => x.k === 'tool' && x.id === m.id);
        if (it) { it.output = m.output; it.isError = m.isError; if (conv === state.current) scheduleRender(it); saveConv(conv); }
      }
      break;
    case 'permission_request':
      if (conv) {
        pushItem(conv, { k: 'perm', id: m.id, convId: conv.id, toolName: m.toolName, input: m.input, blockedPath: m.blockedPath });
        quandoLivre('alert', () => call('alert'));
        if (conv !== state.current) toast('O Claude pede permissão na conversa "' + conv.title + '"', false, { label: 'Abrir', fn: () => openConversation(conv.id) });
        saveConv(conv);
      }
      break;
    case 'permission_cancel':
      for (const c of state.open.values()) { const it = c.items.find((x) => x.k === 'perm' && x.id === m.id); if (it && !it.decision) { it.decision = 'cancel'; if (c === state.current) scheduleRender(it); } }
      break;
    case 'result':
      if (conv) {
        finalizeStreams(conv);
        const last = [...conv.items].reverse().find((x) => x.k === 'assistant');
        const secs = conv.turnStart ? ((Date.now() - conv.turnStart) / 1000).toFixed(1) : (m.durationMs / 1000).toFixed(1);
        if (m.subtype !== 'success' || m.isError) {
          const errs = (m.errors || []).join('; ');
          pushItem(conv, { k: 'notice', err: m.subtype !== 'error_during_execution' || !!errs, text: m.subtype === 'error_during_execution' ? 'Tarefa interrompida.' + (errs ? ' ' + errs : '') : 'O Claude terminou com erro: ' + (errs || m.text || m.subtype) });
        } else if (last) {
          last.meta = secs + ' s' + (m.numTurns > 1 ? ' · ' + m.numTurns + ' etapas' : '');
          if (conv === state.current) scheduleRender(last);
          if (state.settings.speak && last.text) { const t = plainForSpeech(last.text); quandoLivre('speak', () => call('speak', { text: t })); }
        }
        delete conv.turnStart;
        saveConv(conv, true); refreshIndex();
      }
      if (state.busyConv === m.convId) setBusy(null);
      break;
    case 'interrupted':
      break;
    case 'session_closed':
      state.claudeActive = false; setConnDetail();
      if (state.busyConv === m.convId) setBusy(null);
      break;
    case 'agent_exit':
      state.claudeActive = false; state.warmedConv = null; setConnDetail();
      if (state.busyConv) { const c = convOf(state.busyConv); if (c) pushItem(c, { k: 'notice', err: true, text: 'O processo do Claude Code terminou.' }); setBusy(null); }
      break;
    case 'error':
      if (conv) pushItem(conv, { k: 'notice', err: true, text: m.message }); else toast(m.message, true);
      break;
    case 'worker_info':
      toast(`Componente administrador: ${m.processes} processo(s), ~${m.workingSetMB} MB de RAM` + (m.agentRunning ? '' : ' (Claude Code parado)'));
      break;
    case 'pong': break;
    case 'conv_changed': // outro aparelho (ex.: celular) alterou uma conversa
      if (!(state.current && state.current.id === m.id) && state.busyConv !== m.id) state.open.delete(m.id);
      clearTimeout(state.idxTimer); state.idxTimer = setTimeout(refreshIndex, 800);
      break;
    case 'speech_level':
      if (state.recording === true) { $('micBar').style.width = m.level + '%'; $('micDot').classList.toggle('on', m.speaking); }
      break;
    case 'speech_status':
      setRecording('transcribing');
      break;
    case 'speak_done':
      setListening(null); mostrarPararVoz(false);
      break;
    case 'speech_final': {
      setRecording(false);
      const t = ((state.dictBase ? state.dictBase + ' ' : '') + (m.text || '')).trim();
      $('input').value = t; autoGrow();
      if (!m.text) toast('Nenhuma fala reconhecida.');
      else if (state.settings.autoSend && t) sendMessage(t);
      break;
    }
    case 'speech_error':
      setRecording(false);
      if (/PRIVACIDADE/.test(m.message)) toast(m.message, true, { label: 'Abrir configurações', fn: () => call('openSettings', { uri: 'speech' }) });
      else if (/MICROFONE/.test(m.message)) toast(m.message, true, { label: 'Abrir configurações', fn: () => call('openSettings', { uri: 'mic' }) });
      else toast(m.message, true);
      break;
  }
}
function finalizeStreams(conv) {
  if (!conv) return;
  for (const [k, it] of streamItems) if (k.startsWith(conv.id + '|')) { it.final = true; streamItems.delete(k); if (conv === state.current) scheduleRender(it); }
}

// ---------------- Conexao ----------------
function setConn(cls, label, detail) {
  $('connDot').className = 'dot ' + cls; $('connLabel').textContent = label;
  if (detail != null) $('connDetail').textContent = detail;
}
function setConnDetail() {
  if (!state.connected) return;
  $('connDetail').textContent = (state.claudeActive ? 'Claude Code ativo' : 'Claude Code ocioso') + ' · conta ' + (state.adminUser || '') + (state.mode === 'segundo-plano' ? ' (2º plano)' : '');
}
// Depois que a conexao volta (ex.: o celular ficou com a tela apagada), recarrega do computador a conversa
// aberta: o computador continuou gravando as respostas enquanto o aparelho estava desligado.
async function resyncAfterReconnect() {
  try {
    const cur = state.current;
    for (const id of [...state.open.keys()]) if (!cur || id !== cur.id) state.open.delete(id);
    if (cur && cur.items.length) {
      const raw = await call('loadConversation', { id: cur.id });
      if (raw && state.current === cur) {
        const fresh = JSON.parse(raw);
        if (Array.isArray(fresh.items)) {
          for (const k of [...streamItems.keys()]) if (k.startsWith(cur.id + '|')) streamItems.delete(k);
          state.open.set(fresh.id, fresh); state.current = fresh; renderConversation();
        }
      }
    }
    refreshIndex();
  } catch (e) { console.error(e); }
}
function onConn(m) {
  if (m.state === 'conectando') { state.connected = false; setConn('wait', 'Conectando…', m.detail); }
  else if (m.state === 'conectado') {
    const d = parseInput(m.detail) || {};
    state.connected = true; state.adminUser = d.adminUser; state.mode = d.mode;
    setConn('on', 'Conectado', ''); setConnDetail();
    if (state.wasConnected) resyncAfterReconnect();
    state.wasConnected = true;
    warmSession();
  } else if (m.state === 'desconectado') {
    state.connected = false; state.claudeActive = false; state.warmedConv = null;
    setConn('off', 'Desconectado', 'Reconecta ao enviar uma mensagem');
    if (state.busyConv) { const c = convOf(state.busyConv); if (c) pushItem(c, { k: 'notice', err: true, text: m.detail }); setBusy(null); }
  } else if (m.state === 'erro') {
    state.connected = false;
    setConn('err', 'Erro de conexão', m.detail);
    toast(m.detail, true);
    if (state.busyConv) { const c = convOf(state.busyConv); if (c) pushItem(c, { k: 'notice', err: true, text: 'Falha na conexão: ' + m.detail }); setBusy(null); }
  }
}

// ---------------- Voz ----------------
// on: true (gravando), 'transcribing' (Whisper trabalhando) ou false
// Enquanto o usuario dita, nada pode cortar a fala: o computador e avisado (o Claude Code espera antes de cada
// acao) e a voz/alerta do Claude ficam guardados para depois que ele terminar.
let dictTimer = null;
const pendingAudio = [];
function avisaDitando(on) {
  if (!host || !host.isWeb) return;
  clearInterval(dictTimer); dictTimer = null;
  call('dictating', { on: !!on }).catch(() => {});
  if (on) dictTimer = setInterval(() => { if (state.recording) call('dictating', { on: true }).catch(() => {}); }, 15000);
}
function quandoLivre(kind, fn) { if (state.recording) pendingAudio.push({ kind, fn }); else fn(); }
function setRecording(on) {
  const was = !!state.recording;
  state.recording = on;
  if (was !== !!on) {
    avisaDitando(on);
    if (!on && pendingAudio.length) { const q = pendingAudio.splice(0); setTimeout(() => { if (!state.recording) q.forEach((x) => x.fn()); else pendingAudio.push(...q); }, 700); }
  }
  const rec = on === true, tr = on === 'transcribing';
  $('micBtn').classList.toggle('recording', rec);
  $('micBtn').classList.toggle('transcribing', tr);
  $('micBtn').title = rec ? 'Parar de gravar agora (Ctrl+M)' : 'Falar (Ctrl+M)';
  $('micMeter').classList.toggle('hidden', !on);
  $('micStop').classList.toggle('hidden', !rec);
  $('micBar').style.width = '0%'; $('micDot').classList.remove('on');
  $('micText').textContent = tr ? 'Transcrevendo sua fala… (no seu computador)' : 'Ouvindo… fale normalmente; paro sozinho quando você terminar';
  $('input').placeholder = rec ? 'Ouvindo…' : tr ? 'Transcrevendo…' : window.innerWidth <= 760 ? 'Mensagem para o Claude' : 'Envie uma mensagem para o Claude Code';
}
async function toggleMic() {
  if (state.recording === 'transcribing') return;
  if (state.recording) { await call('speechStop'); return; }
  call('stopSpeaking');
  state.dictBase = $('input').value.trim();
  setRecording(true);
  await call('speechStart');
}

// ---------------- Manual (dentro do app, com audio) ----------------
function setListening(btn) {
  document.querySelectorAll('.listen.playing, #manualListenAll.playing').forEach((b) => {
    b.classList.remove('playing');
    b.textContent = b.id === 'manualListenAll' ? '🔊 Ouvir tudo' : '🔊 Ouvir';
  });
  if (btn) { btn.classList.add('playing'); btn.textContent = '■ Parar'; }
  $('manualStop').classList.toggle('hidden', !btn);
}
function speakText(text, btn) {
  if (!text) return;
  setListening(btn);
  call('speak', { text });
}
async function openManual(doc) {
  call('stopSpeaking'); setListening(null);
  $('tabManual').classList.toggle('active', doc === 'manual');
  $('tabRecup').classList.toggle('active', doc !== 'manual');
  const md = await call('manual', { doc });
  state.manualText = md;
  const body = $('manualBody');
  body.innerHTML = renderMd(md);
  // um botao "Ouvir" em cada titulo: le o titulo e o conteudo ate o proximo titulo do mesmo nivel
  body.querySelectorAll('h1, h2').forEach((h) => {
    const parts = [h.textContent];
    for (let n = h.nextElementSibling; n && !/^H[12]$/.test(n.tagName); n = n.nextElementSibling) {
      if (n.classList.contains('codeblock')) continue;
      parts.push(n.innerText);
    }
    const b = document.createElement('button');
    b.className = 'listen'; b.textContent = '🔊 Ouvir';
    b.title = 'Ouvir esta parte em voz alta';
    b.onclick = () => (b.classList.contains('playing') ? (call('stopSpeaking'), setListening(null)) : speakText(parts.join('. \n').replace(/[│▼►─]/g, ' '), b));
    h.appendChild(b);
  });
  body.scrollTop = 0;
  $('manualModal').classList.remove('hidden');
}
function closeManual() { call('stopSpeaking'); setListening(null); $('manualModal').classList.add('hidden'); }

// ---------------- Instalador (link para outras pessoas) e Celular ----------------
const SITE_URL = 'https://dradeisepim.github.io/claude-bridge/';
const INSTALL_CMDS = [
  { os: 'Windows', where: 'no PowerShell', cmd: `irm ${SITE_URL}install.ps1 | iex` },
  { os: 'Mac e Linux', where: 'no Terminal', cmd: `curl -fsSL ${SITE_URL}install.sh | bash` }
];
const isWeb = !!(host && host.isWeb);
const ANDROID_APK = 'https://github.com/dradeisepim/claude-bridge/releases/latest/download/claude-bridge-android.apk';
function copyRow(label, text) {
  const d = document.createElement('div'); d.className = 'inst-row';
  d.innerHTML = '<div class="inst-label"></div><div class="inst-line"><code></code><button class="btn">Copiar</button></div>';
  d.querySelector('.inst-label').innerHTML = label;
  d.querySelector('code').textContent = text;
  d.querySelector('button').onclick = (e) => copyText(text, e.currentTarget);
  return d;
}
async function openInstaller(tab) {
  $('tabShare').classList.toggle('active', tab === 'share');
  $('tabPhone').classList.toggle('active', tab !== 'share');
  const body = $('instBody'); body.innerHTML = '';
  $('instModal').classList.remove('hidden');
  if (tab === 'share') return renderShare(body);
  return renderPhone(body);
}
function renderShare(body) {
  body.insertAdjacentHTML('beforeend', `<h2>Compartilhar o Claude Bridge</h2>
    <p>Mande o link abaixo para quem quiser usar o Claude Bridge. Funciona em <b>Windows, Mac e Linux</b>. A pessoa precisa já ter o <b>Claude Code</b> instalado e com login feito.</p>
    <p class="muted small">A página do link reconhece o sistema da pessoa e mostra o passo a passo. A instalação leva cerca de 1 minuto e cria um atalho “Claude Bridge”.</p>`);
  body.appendChild(copyRow('🔗 <b>Link para mandar</b>', SITE_URL));
  const msg = `Instale o Claude Bridge, um chat no estilo ChatGPT para o Claude Code (Windows, Mac e Linux): ${SITE_URL}`;
  body.appendChild(copyRow('💬 <b>Mensagem pronta</b> (para WhatsApp ou e-mail)', msg));
  body.insertAdjacentHTML('beforeend', '<h3>Ou instale direto com um comando</h3>');
  for (const c of INSTALL_CMDS) body.appendChild(copyRow(`<b>${c.os}</b> <span class="muted small">(cole ${c.where} e aperte Enter)</span>`, c.cmd));
  body.insertAdjacentHTML('beforeend', `<p class="muted small">Depois de instalado, é só abrir o atalho <b>Claude Bridge</b> ou digitar <code>claude-bridge</code> no terminal. O chat abre no navegador.</p>`);
  if (!isWeb) body.insertAdjacentHTML('beforeend', `<h3>Instalador completo deste computador (Windows, duas contas)</h3>
    <p class="muted small">A versão com duas contas do Windows (esta que você está usando) tem um instalador próprio, em <code>C:\\Users\\${escapeHtml(state.init?.adminUser || 'desenvolvedor')}\\ClaudeBridge\\installer\\output</code> na conta administradora.</p>`);
}
async function phoneData() {
  if (isWeb) return call('phoneInfo', { base: location.protocol === 'https:' ? location.origin + '/' : '' });
  const r = await fetch('http://127.0.0.1:8765/api/local-pair', { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
async function renderPhone(body) {
  body.innerHTML = '<p class="muted">Carregando…</p>';
  let info;
  try { info = await phoneData(); }
  catch (e) {
    body.innerHTML = `<h2>Celular</h2><p>O serviço do celular não está rodando neste computador agora.</p>
      <p class="muted small">Ele deveria iniciar sozinho com o Windows. Peça ao Claude: “ligue o serviço do Claude Bridge para o celular”.</p>`;
    return;
  }
  const https = /^https:/.test(info.link || '');
  body.innerHTML = `<h2>Programar pelo celular</h2>
    <p>Aponte a câmera do celular para o código abaixo, ou abra o link no celular. O celular conversa com o Claude Code <b>deste computador</b>, mesmo de longe, desde que o computador esteja ligado.</p>
    <div class="inst-qr">${info.qr || ''}</div>`;
  if (info.link) body.appendChild(copyRow('🔗 <b>Link do celular</b> (já tem o código de acesso, não compartilhe)', info.link));
  body.appendChild(copyRow('🔑 <b>Código de acesso</b>', info.token));
  body.insertAdjacentHTML('beforeend', https ? '' : `<p class="notice err">Este link só funciona com o celular no mesmo Wi-Fi do computador, e sem microfone. Para usar da rua (e com voz), o Tailscale precisa estar ligado — veja abaixo.</p>`);
  body.insertAdjacentHTML('beforeend', `
    <h3>📱 Android</h3>
    <ol><li>Instale o app <b>Tailscale</b> (Play Store) e entre com a <b>mesma conta</b> do computador.</li>
      <li>Leia o código QR acima com a câmera e abra o link no <b>Chrome</b>.</li>
      <li>No Chrome, toque em <b>⋮</b> → <b>Instalar app</b> (ou <b>Adicionar à tela inicial</b>).</li>
      <li>Pronto: o ícone <b>Claude Bridge</b> aparece junto dos seus apps.</li></ol>
    <h3>🎙️ “Ok Cláudio” — sempre ouvindo (Android)</h3>
    <p>Com o app <b>Claude Bridge para Android</b>, o celular fica ouvindo o tempo todo. Diga <b>“Ok Cláudio”</b> (ou “Oi Cláudio”), fale o pedido, e ele abre aqui já mandando para o Claude. A escuta acontece só dentro do celular, sem internet e sem Google.</p>
    <ol><li>No celular, baixe e instale: <a href="${ANDROID_APK}" target="_blank" rel="noopener">claude-bridge-android.apk</a> (o Android vai pedir para permitir “instalar apps desconhecidos” do navegador).</li>
      <li>Abra este Claude Bridge <b>no celular</b> e toque no botão abaixo; o app fica configurado sozinho. Ou copie o “Link do celular” acima e cole no app.</li>
      <li>No app, toque em cada permissão até todas ficarem com ✓ e em <b>Ligar a escuta</b>.</li></ol>
    <div id="androidSetup"></div>
    <p class="muted small">Sem o app: diga “Ok Google, abrir Claude Bridge” — ele abre já ouvindo. Segurando o dedo no ícone aparecem os atalhos <b>Falar com o Claude</b> e <b>Nova conversa</b>.</p>
    <h3 style="margin-top:22px">🍎 iPhone</h3>
    <ol><li>Instale o app <b>Tailscale</b> (App Store) e entre com a mesma conta.</li><li>Abra o link no <b>Safari</b>.</li><li>Toque em <b>Compartilhar</b> (quadrado com a seta) → <b>Adicionar à Tela de Início</b>.</li></ol>
    <p><b>Por voz com a Siri</b> (“E aí Siri, Claude”): crie um atalho:</p>
    <ol><li>Abra o app <b>Atalhos</b> → <b>+</b> (novo atalho).</li>
      <li>Adicione a ação <b>Ditar Texto</b> (idioma: Português (Brasil)).</li>
      <li>Adicione a ação <b>Codificar URL</b> (ela usa o Texto Ditado sozinha).</li>
      <li>Adicione a ação <b>Texto</b>, cole o endereço abaixo e, logo no final dele, insira a variável <b>Texto Codificado em URL</b>.</li>
      <li>Adicione a ação <b>Abrir URLs</b> (ela usa o Texto).</li>
      <li>Dê o nome <b>Claude</b> ao atalho.</li></ol>`);
  if (info.link) body.appendChild(copyRow('Endereço para o atalho (termina em <code>texto=</code>)', info.link + '&texto='));
  const as = $('androidSetup');
  if (as && info.link) {
    const a = document.createElement('a'); a.className = 'btn'; a.style.display = 'inline-block'; a.style.margin = '6px 0 4px';
    a.href = 'claudebridge://setup?u=' + encodeURIComponent(info.link); a.textContent = '🎙️ Ativar “Ok Cláudio” neste celular';
    if (!/Android/i.test(navigator.userAgent)) { a.removeAttribute('href'); a.style.opacity = '.5'; a.title = 'Toque neste botão abrindo o Claude Bridge no celular Android'; }
    as.appendChild(a);
  }
  body.insertAdjacentHTML('beforeend', `<p class="muted small">Depois diga <b>“E aí Siri, Claude”</b>, fale o que quer, e o Claude começa a trabalhar no computador.</p>
    <h3>🔒 Por que o Tailscale?</h3>
    <p class="muted small">Ele cria uma ligação particular e criptografada entre o celular e o computador, para você programar da rua sem abrir o computador para a internet. Também libera o microfone no navegador. ${info.tailscale ? '✅ Já está ligado neste computador.' : '⏳ Ainda não está ligado neste computador.'}</p>
    <p class="muted small">Dica: em Configurações, ligue <b>Ler respostas em voz alta</b> para ouvir o que o Claude fez sem olhar a tela.</p>`);
}

// ---------------- Configuracoes ----------------
const MODE_HINT = { default: 'Pede confirmação para ações sensíveis', acceptEdits: 'Edições aceitas automaticamente', auto: 'Permissões automáticas (classificador)', plan: 'Somente planejamento' };
function applySettingsUI() { $('modeHint').textContent = MODE_HINT[state.settings.permissionMode] || ''; }
function openSettingsModal() {
  const s = state.settings;
  $('setWorkspace').value = s.workspace || (state.init && state.init.workspace) || '';
  $('setMode').value = s.permissionMode; $('setModel').value = s.model || '';
  $('setSpeak').checked = !!s.speak; $('setAutoSend').checked = !!s.autoSend;
  $('setVoz').value = localStorage.getItem('cb_voz') || '';
  $('setAutoListenWrap').classList.toggle('hidden', !isWeb);
  $('setAutoListen').checked = localStorage.getItem('cb_ouvir_ao_abrir') !== '0';
  $('setInfo').textContent = `Você: ${state.init?.clientUser} · Claude Code roda como: ${state.init?.adminUser} · Histórico salvo em %APPDATA%\\ClaudeBridge\\conversas`;
  $('modal').classList.remove('hidden');
}
async function saveSettings() {
  const s = state.settings;
  s.workspace = $('setWorkspace').value.trim(); s.permissionMode = $('setMode').value; s.model = $('setModel').value;
  s.speak = $('setSpeak').checked; s.autoSend = $('setAutoSend').checked;
  const vozAntes = localStorage.getItem('cb_voz') || '';
  localStorage.setItem('cb_voz', $('setVoz').value);
  if ($('setVoz').value !== vozAntes && s.speak) call('speak', { text: 'Oi! Esta é a voz que vou usar para ler as respostas.' });
  if (isWeb) localStorage.setItem('cb_ouvir_ao_abrir', $('setAutoListen').checked ? '1' : '0');
  await call('saveSettings', { data: JSON.stringify(s) });
  if (state.current && !state.current.items.length) { state.current.cwd = s.workspace; $('convFolder').textContent = s.workspace ? '📁 ' + s.workspace : ''; }
  $('modal').classList.add('hidden'); applySettingsUI();
  toast('Configurações salvas.');
}

// ---------------- UI ----------------
function autoGrow() { const t = $('input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 220) + 'px'; $('sendBtn').disabled = !t.value.trim(); }
function bindUI() {
  $('input').addEventListener('input', autoGrow);
  $('input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!(state.current && state.busyConv === state.current.id)) sendMessage(); }
  });
  $('sendBtn').onclick = () => sendMessage();
  $('stopBtn').onclick = () => { send({ type: 'interrupt' }); $('activityText').textContent = 'Interrompendo…'; };
  $('micBtn').onclick = toggleMic;
  $('newChat').onclick = newConversation;
  $('search').oninput = renderSidebar;
  $('collapse').onclick = () => { $('sidebar').classList.add('collapsed'); $('expand').classList.remove('hidden'); };
  $('expand').onclick = () => { $('sidebar').classList.remove('collapsed'); $('expand').classList.add('hidden'); };
  $('openSettings').onclick = openSettingsModal;
  $('micStop').onclick = () => call('speechStop');
  $('openManual').onclick = () => openManual('manual');
  $('tabManual').onclick = () => openManual('manual');
  $('tabRecup').onclick = () => openManual('recuperacao');
  $('manualClose').onclick = closeManual;
  $('openInstaller').onclick = () => openInstaller('share');
  $('tabShare').onclick = () => openInstaller('share');
  $('tabPhone').onclick = () => openInstaller('phone');
  $('instClose').onclick = () => $('instModal').classList.add('hidden');
  $('manualStop').onclick = () => { call('stopSpeaking'); setListening(null); };
  $('manualListenAll').onclick = () => {
    const el = $('manualListenAll');
    if (el.classList.contains('playing')) { call('stopSpeaking'); setListening(null); return; }
    speakText(plainForSpeech(state.manualText || ''), el);
  };
  $('cancelSettings').onclick = () => $('modal').classList.add('hidden');
  $('saveSettings').onclick = saveSettings;
  $('openLogs').onclick = () => call('openLogs');
  $('convFolder').onclick = () => state.current?.cwd && call('openFolder', { path: state.current.cwd }).then((ok) => ok || toast('Pasta não acessível a partir desta conta.', true));
  $('endSession').onclick = async () => {
    if (state.busyConv) send({ type: 'interrupt' });
    await call('disconnect');
    state.connected = false; state.claudeActive = false; setBusy(null);
    setConn('off', 'Desconectado', 'Memória liberada. Reconecta ao enviar.');
    toast('Sessão do Claude Code encerrada e memória liberada.');
  };
  $('connBox').onclick = async () => {
    const s = await call('status');
    if (!s.connected) { toast(`Sessão de ${state.init?.adminUser}: ${s.adminSession}. Conectando…`); call('connect'); }
    else toast(`Sessão de ${state.init?.adminUser}: ${s.adminSession}`);
  };
  document.querySelectorAll('.sugg').forEach((b) => (b.onclick = () => sendMessage(b.textContent)));
  // celular: barra lateral recolhida por padrao e fecha ao escolher uma conversa
  const small = () => window.innerWidth <= 760;
  if (small()) { $('sidebar').classList.add('collapsed'); $('expand').classList.remove('hidden'); $('input').placeholder = 'Mensagem para o Claude'; }
  $('sidebar').addEventListener('click', (e) => {
    if (small() && ((e.target.closest('.conv') && !e.target.closest('[data-a]') && !e.target.closest('input')) || e.target.closest('#newChat') || e.target.closest('.side-btn'))) { $('sidebar').classList.add('collapsed'); $('expand').classList.remove('hidden'); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('manualModal').classList.contains('hidden')) { closeManual(); return; }
    if (e.key === 'Escape' && !$('instModal').classList.contains('hidden')) { $('instModal').classList.add('hidden'); return; }
    if (e.key === 'Escape' && state.current && state.busyConv === state.current.id) { send({ type: 'interrupt' }); }
    if (e.ctrlKey && (e.key === 'm' || e.key === 'M')) { e.preventDefault(); toggleMic(); }
    if (e.ctrlKey && e.shiftKey && (e.key === 'o' || e.key === 'O')) { e.preventDefault(); newConversation(); }
  });
}

async function main() {
  if (!host) { document.body.innerHTML = '<p style="padding:40px">Abra pelo aplicativo Claude Bridge.</p>'; return; }
  host.addEventListener('message', (e) => { try { onHostMessage(e.data); } catch (err) { console.error(err); } });
  bindUI();
  const raw = await call('loadSettings');
  if (raw) try { Object.assign(state.settings, JSON.parse(raw)); } catch {}
  state.init = await call('init');
  if (!state.init.ok) { setConn('err', 'Não configurado', state.init.error); toast(state.init.error, true); }
  else { $('adminName').textContent = state.init.adminUser; if (!state.settings.workspace) state.settings.workspace = state.init.workspace; if (!state.connected) setConn('wait', 'Conectando…', ''); }
  applySettingsUI();
  await refreshIndex();
  newConversation();
}
main();

