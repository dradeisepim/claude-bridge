// Claude Bridge (versao web) - servidor local: serve a interface e liga o navegador/celular ao agente do Claude Code.
// Funciona em Windows, macOS e Linux. Toda a comunicacao exige o codigo de acesso (token).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { synthesize, streamTo } from './tts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PUBLIC = path.join(ROOT, 'public');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
export const SITE_URL = 'https://dradeisepim.github.io/claude-bridge/';

export const DATA = process.env.CLAUDE_BRIDGE_HOME || path.join(os.homedir(), '.claude-bridge');
// Todas as conversas ficam numa pasta unica, compartilhada com o app do Windows.
const IS_WIN = process.platform === 'win32';
const DRIVE = path.parse(process.env.SystemRoot || 'C:\\').root;
export const CONV = process.env.CLAUDE_BRIDGE_CONVERSAS || (IS_WIN ? path.join(DRIVE, 'Conversas com Claude') : path.join(os.homedir(), 'Conversas com Claude'));
const PROJ_HOME = process.env.CLAUDE_BRIDGE_PROJETOS || (IS_WIN ? path.join(DRIVE, 'ClaudeBridgeProjetos') : path.join(os.homedir(), 'ClaudeBridgeProjetos'));
const LOGS = path.join(DATA, 'logs');
for (const d of [DATA, CONV, LOGS]) fs.mkdirSync(d, { recursive: true });
// Traz para a pasta unica as conversas que estavam nos lugares antigos (copia; nada e apagado).
for (const old of [path.join(DATA, 'conversas'), IS_WIN && process.env.APPDATA && path.join(process.env.APPDATA, 'ClaudeBridge', 'conversas')]) {
  if (!old || path.resolve(old) === path.resolve(CONV) || !fs.existsSync(old) || fs.existsSync(path.join(old, '.migrado'))) continue;
  for (const f of fs.readdirSync(old).filter((x) => x.endsWith('.json'))) {
    const dst = path.join(CONV, f);
    try {
      if (!fs.existsSync(dst)) { fs.copyFileSync(path.join(old, f), dst); continue; }
      const a = JSON.parse(fs.readFileSync(path.join(old, f), 'utf8')), b = JSON.parse(fs.readFileSync(dst, 'utf8'));
      if (String(a.updatedAt || '') > String(b.updatedAt || '')) fs.copyFileSync(path.join(old, f), dst);
    } catch {}
  }
  try { fs.writeFileSync(path.join(old, '.migrado'), 'Conversas copiadas para ' + CONV + '\n'); } catch {}
}
const logFile = path.join(LOGS, 'servidor.log');
export function log(s) {
  const line = '[' + new Date().toISOString() + '] ' + s + '\n';
  try { if (fs.existsSync(logFile) && fs.statSync(logFile).size > 5e6) fs.renameSync(logFile, logFile + '.old'); fs.appendFileSync(logFile, line); } catch {}
  if (process.env.CLAUDE_BRIDGE_VERBOSE) process.stderr.write(line);
}

// ---------------- Configuracao ----------------
const CFG_FILE = path.join(DATA, 'config.json');
export function loadConfig() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')); } catch {}
  let changed = false;
  if (!c.token || c.token.length < 20) { c.token = crypto.randomBytes(18).toString('base64url'); changed = true; }
  if (!c.workspace || (!c.pastasUnificadas && c.workspace === path.join(os.homedir(), 'ClaudeBridgeProjetos'))) { c.workspace = PROJ_HOME; changed = true; }
  if (!c.pastasUnificadas) { c.pastasUnificadas = true; changed = true; }
  if (!c.port) { c.port = 8765; changed = true; }
  if (changed) saveConfig(c);
  try { fs.mkdirSync(c.workspace, { recursive: true }); } catch {}
  return c;
}
export function saveConfig(c) {
  fs.writeFileSync(CFG_FILE, JSON.stringify(c, null, 2), { mode: 0o600 });
  try { fs.chmodSync(CFG_FILE, 0o600); } catch {}
}

function writeAtomic(file, text) { const tmp = file + '.tmp'; fs.writeFileSync(tmp, text, 'utf8'); fs.renameSync(tmp, file); }
const safeId = (id) => typeof id === 'string' && /^[\w-]{1,80}$/.test(id) ? id : null;
function tokenOk(cfg, t) {
  if (typeof t !== 'string') return false;
  const a = Buffer.from(t), b = Buffer.from(cfg.token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Enderecos pelos quais o celular pode chegar a este computador
export function lanUrls(port) {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) for (const a of list || []) {
    if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
    out.push({ name, url: `http://${a.address}:${port}/`, tailscale: a.address.startsWith('100.') });
  }
  return out;
}

export function openInBrowser(url) {
  const p = process.platform;
  const [cmd, args] = p === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] : p === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { const c = spawn(cmd, args, { detached: true, stdio: 'ignore' }); c.on('error', () => {}); c.unref(); } catch {}
}
function openPath(p) {
  const pl = process.platform;
  const cmd = pl === 'win32' ? 'explorer.exe' : pl === 'darwin' ? 'open' : 'xdg-open';
  try { const c = spawn(cmd, [p], { detached: true, stdio: 'ignore' }); c.on('error', () => {}); c.unref(); return true; } catch { return false; }
}

// ---------------- Agente (Claude Code) ----------------
class Agent {
  constructor(cfg, broadcast) { this.cfg = cfg; this.broadcast = broadcast; this.proc = null; this.ready = false; this.queue = []; this.busy = false; this.lastUse = Date.now(); }
  get running() { return !!this.proc; }
  ensure() {
    if (this.proc) return;
    this.ready = false;
    const p = spawn(process.execPath, [path.join(HERE, 'agent.mjs')], { cwd: this.cfg.workspace, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env } });
    this.proc = p;
    log('agente iniciado pid ' + p.pid);
    let buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.type === 'agent_ready') { this.ready = true; for (const q of this.queue.splice(0)) this.write(q); }
        if (m.type === 'status') this.busy = !!m.busy;
        this.lastUse = Date.now();
        this.broadcast(m);
      }
    });
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (d) => log(String(d).trimEnd()));
    p.on('exit', (code) => {
      log('agente terminou, codigo ' + code);
      if (this.proc === p) { this.proc = null; this.ready = false; this.busy = false; this.broadcast({ type: 'agent_exit', code }); }
    });
    p.on('error', (e) => log('falha ao iniciar agente: ' + e.message));
  }
  write(obj) { try { this.proc.stdin.write(JSON.stringify(obj) + '\n'); return true; } catch (e) { log('write: ' + e.message); return false; } }
  send(obj) {
    this.lastUse = Date.now();
    this.ensure();
    if (!this.ready) { this.queue.push(obj); return 'queued'; }
    return this.write(obj);
  }
  stop() {
    const p = this.proc; if (!p) return;
    this.write({ type: 'shutdown' });
    setTimeout(() => { try { p.kill(); } catch {} }, 3000);
  }
}

// ---------------- Gravador de conversas ----------------
// O proprio servidor grava as respostas do Claude no arquivo da conversa. Assim nada se perde quando o
// celular fecha o app, apaga a tela ou fica sem internet no meio de uma resposta: o Claude continua
// trabalhando no computador e tudo fica salvo em "Conversas com Claude".
const normTxt = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const ruid = () => 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const msgOf = (key) => String(key || '').replace(/:[^:]*$/, '');
function sameItem(a, b) {
  if (!a || !b || a.k !== b.k) return false;
  if (a.uid && a.uid === b.uid) return true;
  switch (a.k) {
    case 'tool': case 'perm': return !!a.id && a.id === b.id;
    case 'assistant': {
      if (!a.key || !b.key) return false;
      if (a.key === b.key) return true;
      if (msgOf(a.key) !== msgOf(b.key)) return false;
      const ta = normTxt(a.text), tb = normTxt(b.text);
      return !!ta && !!tb && (ta.startsWith(tb.slice(0, 40)) || tb.startsWith(ta.slice(0, 40)));
    }
    case 'user': return a.text === b.text && (!a.ts || !b.ts || a.ts === b.ts);
    case 'notice': return a.text === b.text;
  }
  return false;
}
function fillItem(a, b) {
  if (a.k === 'tool' && a.output == null && b.output != null) { a.output = b.output; a.isError = b.isError; }
  if (a.k === 'perm' && !a.decision && b.decision) a.decision = b.decision;
  if (a.k === 'assistant') {
    if (!a.final && b.final) { a.text = b.text; a.final = true; }
    else if (!a.final && String(b.text || '').length > String(a.text || '').length) a.text = b.text;
    if (!a.meta && b.meta) a.meta = b.meta;
  }
}
// junta em "base" os itens de "extra" que faltam, mantendo a ordem
function mergeConv(base, extra) {
  if (!extra) return base;
  const items = base.items = Array.isArray(base.items) ? base.items : [];
  let pos = -1;
  for (const it of extra.items || []) {
    let j = items.findIndex((x, i) => i > pos && sameItem(x, it));
    if (j < 0) j = items.findIndex((x) => sameItem(x, it));
    if (j < 0) { items.splice(pos + 1, 0, it); pos++; continue; }
    fillItem(items[j], it);
    if (j > pos) pos = j;
  }
  if (extra.sessionId) base.sessionId = extra.sessionId;
  if (!base.model && extra.model) base.model = extra.model;
  if (!base.title && extra.title) base.title = extra.title;
  if (String(extra.updatedAt || '') > String(base.updatedAt || '')) base.updatedAt = extra.updatedAt;
  return base;
}

class Recorder {
  constructor(onSaved) { this.cache = new Map(); this.timers = new Map(); this.busyConv = null; this.onSaved = onSaved; }
  file(id) { return path.join(CONV, id + '.json'); }
  get(id, create) {
    id = safeId(id); if (!id) return null;
    let c = this.cache.get(id);
    if (!c) {
      try { c = JSON.parse(fs.readFileSync(this.file(id), 'utf8')); } catch { c = null; }
      if (!c) {
        if (!create) return null;
        const now = new Date().toISOString();
        c = { id, title: '', createdAt: now, updatedAt: now, sessionId: null, cwd: '', items: [] };
      }
      if (!Array.isArray(c.items)) c.items = [];
      this.cache.set(id, c);
    }
    return c;
  }
  touch(c) {
    c.updatedAt = new Date().toISOString();
    clearTimeout(this.timers.get(c.id));
    this.timers.set(c.id, setTimeout(() => this.flush(c.id), 1000));
  }
  flush(id) {
    clearTimeout(this.timers.get(id)); this.timers.delete(id);
    const c = this.cache.get(id);
    if (!c || (!c.items.length && !c.title)) return;
    try { writeAtomic(this.file(id), JSON.stringify(c)); } catch (e) { log('gravador: ' + e.message); }
  }
  finish(c) {
    c.updatedAt = new Date().toISOString();
    this.flush(c.id); this.cache.delete(c.id);
    if (this.onSaved) this.onSaved(c.id);
  }
  forget(id) { clearTimeout(this.timers.get(id)); this.timers.delete(id); this.cache.delete(id); }
  flushAll() { for (const id of [...this.cache.keys()]) this.flush(id); }
  // um aparelho salvou a conversa: junta com o que o servidor gravou e que o aparelho pode nao ter recebido
  clientSave(id, data) {
    const c = this.cache.get(id);
    if (!c) return data;
    let incoming; try { incoming = JSON.parse(data); } catch { return data; }
    if (!incoming || typeof incoming !== 'object') return data;
    const merged = mergeConv(incoming, c);
    this.cache.set(id, merged);
    clearTimeout(this.timers.get(id)); this.timers.delete(id);
    return JSON.stringify(merged);
  }
  userSent(msg) {
    if (!msg || msg.type !== 'user' || !msg.text) return;
    const c = this.get(msg.convId, true); if (!c) return;
    const lastUser = [...c.items].reverse().find((x) => x.k === 'user');
    if (!lastUser || lastUser.text !== msg.text) c.items.push({ k: 'user', text: msg.text, ts: Date.now(), uid: ruid() });
    if (!c.title) c.title = normTxt(msg.text).slice(0, 48) + (normTxt(msg.text).length > 48 ? '…' : '');
    if (!c.cwd && msg.cwd) c.cwd = msg.cwd;
    if (!c.turnStart) c.turnStart = Date.now();
    this.busyConv = c.id;
    this.touch(c);
  }
  onEvent(m) { try { this.apply(m); } catch (e) { log('gravador: ' + (e && e.stack || e)); } }
  apply(m) {
    if (!m || !m.type) return;
    if (m.type === 'status' && m.busy && m.convId) this.busyConv = m.convId;
    if (m.type === 'permission_cancel') {
      for (const c of this.cache.values()) { const it = c.items.find((x) => x.k === 'perm' && x.id === m.id); if (it && !it.decision) { it.decision = 'cancel'; this.touch(c); } }
      return;
    }
    if (m.type === 'agent_exit') {
      const c = this.busyConv && this.cache.get(this.busyConv);
      if (c) { c.items.push({ k: 'notice', err: true, text: 'O processo do Claude Code terminou.', uid: ruid() }); this.finish(c); }
      this.busyConv = null; return;
    }
    if (!['session', 'assistant_text', 'tool_use', 'tool_result', 'permission_request', 'error', 'result', 'session_closed'].includes(m.type)) return;
    const c = m.convId ? (m.type === 'session_closed' ? this.cache.get(m.convId) : this.get(m.convId, false)) : null;
    if (!c) return;
    switch (m.type) {
      case 'session':
        if (m.sessionId) c.sessionId = m.sessionId;
        if (m.model) c.model = m.model;
        this.touch(c); break;
      case 'assistant_text': {
        const key = m.msgId + ':' + m.index, t = normTxt(m.text);
        const cands = c.items.filter((x) => x.k === 'assistant' && x.key && x.key.startsWith(m.msgId + ':'));
        const it = cands.find((x) => x.key === key && (!normTxt(x.text) || t.startsWith(normTxt(x.text).slice(0, 40))))
          || cands.find((x) => normTxt(x.text) && t.startsWith(normTxt(x.text).slice(0, 40)));
        if (it) { it.text = m.text; it.final = true; }
        else c.items.push({ k: 'assistant', text: m.text, final: true, key, uid: ruid() });
        this.touch(c); break;
      }
      case 'tool_use':
        if (!c.items.some((x) => x.k === 'tool' && x.id === m.id)) { c.items.push({ k: 'tool', id: m.id, name: m.name, input: m.input, sub: m.sub, uid: ruid() }); this.touch(c); }
        break;
      case 'tool_result': {
        const it = c.items.find((x) => x.k === 'tool' && x.id === m.id);
        if (it) { it.output = m.output; it.isError = m.isError; this.touch(c); }
        break;
      }
      case 'permission_request':
        if (!c.items.some((x) => x.k === 'perm' && x.id === m.id)) { c.items.push({ k: 'perm', id: m.id, convId: c.id, toolName: m.toolName, input: m.input, blockedPath: m.blockedPath, uid: ruid() }); this.touch(c); }
        break;
      case 'error':
        c.items.push({ k: 'notice', err: true, text: m.message, uid: ruid() }); this.touch(c); break;
      case 'result': {
        for (const x of c.items) if (x.k === 'assistant' && !x.final) x.final = true;
        if (m.subtype !== 'success' || m.isError) {
          const errs = (m.errors || []).join('; ');
          const text = m.subtype === 'error_during_execution' ? 'Tarefa interrompida.' + (errs ? ' ' + errs : '') : 'O Claude terminou com erro: ' + (errs || m.text || m.subtype);
          const last = c.items[c.items.length - 1];
          if (!(last && last.k === 'notice' && last.text === text)) c.items.push({ k: 'notice', err: m.subtype !== 'error_during_execution' || !!errs, text, uid: ruid() });
        } else {
          const last = [...c.items].reverse().find((x) => x.k === 'assistant');
          if (last && !last.meta) {
            const secs = c.turnStart ? ((Date.now() - c.turnStart) / 1000).toFixed(1) : ((m.durationMs || 0) / 1000).toFixed(1);
            last.meta = secs + ' s' + (m.numTurns > 1 ? ' · ' + m.numTurns + ' etapas' : '');
          }
        }
        delete c.turnStart;
        if (this.busyConv === c.id) this.busyConv = null;
        this.finish(c); break;
      }
      case 'session_closed':
        if (this.busyConv === c.id) this.busyConv = null;
        this.finish(c); break;
    }
  }
}

export { Recorder, mergeConv };

// ---------------- Servidor ----------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wav': 'audio/wav', '.md': 'text/markdown; charset=utf-8' };

export function startServer({ host = '127.0.0.1', port, quiet = false } = {}) {
  const cfg = loadConfig();
  port = port || cfg.port;
  const clients = new Set();
  const broadcast = (m) => { const s = JSON.stringify(m); for (const c of clients) if (c.readyState === 1) c.send(s); };
  const recorder = new Recorder((id) => broadcast({ type: 'conv_changed', id, from: 'servidor' }));
  const agent = new Agent(cfg, (m) => { recorder.onEvent(m); broadcast(m); });
  process.on('exit', () => { try { recorder.flushAll(); } catch {} });
  const failures = new Map();

  async function phoneInfo(base) {
    const p = server.address().port;
    const urls = host === '127.0.0.1' ? [] : lanUrls(p);
    const c = loadConfig();
    const ts = urls.find((x) => x.tailscale);
    const b = (c.publicUrl || (base && /^https:\/\//.test(base) ? base : '') || (ts || urls[0] || {}).url) || '';
    const link = b ? b.replace(/\/?$/, '/') + '#t=' + cfg.token : '';
    const qr = link ? await QRCode.toString(link, { type: 'svg', margin: 1, color: { dark: '#000', light: '#fff' } }) : '';
    return { token: cfg.token, urls, link, qr, https: /^https:/.test(link), tailscale: !!(c.publicUrl || ts), siteUrl: SITE_URL };
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (u.pathname === '/api/ping') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ app: 'claude-bridge', version: PKG.version })); }
    // Aplicativo Windows (WebView2, mesma maquina) busca o link do celular. So aceita a propria maquina,
    // sem cabecalhos de proxy (o Tailscale Serve os adiciona) e somente da origem do app.
    if (u.pathname === '/api/local-pair') {
      const ip = req.socket.remoteAddress || '';
      const origin = req.headers.origin || '';
      const viaProxy = req.headers['x-forwarded-for'] || req.headers['tailscale-user-login'];
      if (!/^(::1|127\.|::ffff:127\.)/.test(ip) || viaProxy || origin !== 'https://app.claudebridge') { res.statusCode = 403; return res.end(); }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify(await phoneInfo()));
    }
    // Voz humana (neural): devolve MP3. Exige o codigo de acesso. GET ?t=&text=&voz=  ou  POST {t,text,voz}
    if (u.pathname === '/api/tts') {
      if (req.headers.origin === 'https://app.claudebridge') res.setHeader('Access-Control-Allow-Origin', 'https://app.claudebridge'); // app do Windows
      let q = { t: u.searchParams.get('t'), text: u.searchParams.get('text'), voz: u.searchParams.get('voz'), rate: u.searchParams.get('rate') };
      if (req.method === 'POST') {
        let body = '';
        for await (const ch of req) { body += ch; if (body.length > 64 * 1024) break; }
        try { q = { ...q, ...JSON.parse(body) }; } catch {}
      }
      if (!tokenOk(cfg, q.t || req.headers['x-cb-token'])) { res.statusCode = 401; return res.end(); }
      if (req.method === 'GET') { // em fluxo: o <audio> do aparelho toca enquanto chega
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        try { await streamTo(res, q.text, { voice: q.voz || undefined, rate: q.rate || undefined }); }
        catch (e) { log('voz neural falhou: ' + e.message); if (!res.headersSent) { res.statusCode = 502; } res.end(); }
        return;
      }
      try {
        const mp3 = await synthesize(q.text, { voice: q.voz || undefined, rate: q.rate || undefined });
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', mp3.length);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        return res.end(mp3);
      } catch (e) {
        log('voz neural falhou: ' + e.message);
        res.statusCode = 502; return res.end('tts');
      }
    }
    let rel = decodeURIComponent(u.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.statusCode = 404; return res.end('Nao encontrado'); }
    res.setHeader('Content-Type', MIME[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-cache');
    fs.createReadStream(file).pipe(res);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 20 * 1024 * 1024 });
  server.on('upgrade', (req, sock, head) => {
    const u = new URL(req.url, 'http://x');
    const ip = req.socket.remoteAddress || '';
    const f = failures.get(ip) || { n: 0, t: 0 };
    if (f.n >= 10 && Date.now() - f.t < 10 * 60e3) { sock.destroy(); return; }
    if (u.pathname !== '/ws' || !tokenOk(cfg, u.searchParams.get('t'))) {
      failures.set(ip, { n: f.n + 1, t: Date.now() });
      log('acesso recusado de ' + ip);
      sock.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); sock.destroy(); return;
    }
    failures.delete(ip);
    wss.handleUpgrade(req, sock, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws, req) => {
    const ip = req.socket.remoteAddress || '';
    const local = /^(::1|127\.|::ffff:127\.)/.test(ip) && !req.headers['x-forwarded-for'] && !req.headers['tailscale-user-login'];
    clients.add(ws);
    log('cliente conectado ' + ip + ' (' + clients.size + ')');
    ws.isAlive = true; ws.on('pong', () => (ws.isAlive = true));
    const conn = () => ws.send(JSON.stringify({ type: 'conn', state: 'conectado', detail: JSON.stringify({ adminUser: os.userInfo().username, mode: 'web' }) }));
    conn();
    if (agent.ready) ws.send(JSON.stringify({ type: 'agent_ready' }));
    ws.on('close', () => { clients.delete(ws); log('cliente saiu (' + clients.size + ')'); });
    ws.on('message', async (data) => {
      let m; try { m = JSON.parse(data); } catch { return; }
      const reply = (result, error) => ws.send(JSON.stringify({ type: 'reply', rid: m.rid, result, error }));
      try {
        switch (m.cmd) {
          case 'init': reply({ ok: true, web: true, adminUser: os.userInfo().username, clientUser: local ? 'este computador' : 'celular/outro aparelho', host: os.hostname(), platform: process.platform, workspace: cfg.workspace, version: PKG.version, local, siteUrl: SITE_URL }); break;
          case 'connect': agent.ensure(); reply(true); break;
          case 'disconnect': agent.stop(); reply(true); break;
          case 'send': { let msg = JSON.parse(m.msg); recorder.userSent(msg); reply(agent.send(msg)); break; }
          case 'listConversations': {
            const list = [];
            for (const f of fs.readdirSync(CONV).filter((x) => x.endsWith('.json'))) {
              try { const d = JSON.parse(fs.readFileSync(path.join(CONV, f), 'utf8')); list.push({ id: d.id, title: d.title, updatedAt: d.updatedAt }); } catch {}
            }
            reply(list); break;
          }
          case 'loadConversation': { const id = safeId(m.id); if (id) recorder.flush(id); const f = id && path.join(CONV, id + '.json'); reply(f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null); break; }
          case 'saveConversation': { const id = safeId(m.id); if (!id) throw new Error('id invalido'); writeAtomic(path.join(CONV, id + '.json'), recorder.clientSave(id, m.data)); broadcast({ type: 'conv_changed', id, from: m.client }); reply(true); break; }
          case 'deleteConversation': { const id = safeId(m.id); if (id) { recorder.forget(id); fs.rmSync(path.join(CONV, id + '.json'), { force: true }); } reply(true); break; }
          case 'loadSettings': { const f = path.join(DATA, 'settings.json'); reply(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null); break; }
          case 'saveSettings': {
            writeAtomic(path.join(DATA, 'settings.json'), m.data);
            try { const s = JSON.parse(m.data); if (s.workspace && s.workspace !== cfg.workspace) { cfg.workspace = s.workspace; saveConfig(cfg); } } catch {}
            reply(true); break;
          }
          case 'status': reply({ connected: true, adminSession: 'computador ' + os.hostname() + (agent.running ? ' · Claude Code ativo' : ' · Claude Code ocioso'), mode: 'web' }); break;
          case 'manual': {
            const f = path.join(PUBLIC, 'docs', m.doc === 'recuperacao' ? 'RECUPERACAO.md' : 'MANUAL.md');
            reply(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '# Manual nao encontrado'); break;
          }
          case 'openLogs': reply(local ? openPath(LOGS) : false); break;
          case 'openFolder': reply(local && typeof m.path === 'string' && fs.existsSync(m.path) ? openPath(m.path) : false); break;
          case 'openSettings': reply(false); break;
          // o usuario esta ditando por voz: o Claude Code espera (gancho PreToolUse le este arquivo) para nao cortar a fala
          case 'dictating': {
            const f = path.join(os.homedir(), '.claude', 'cb-ditando.flag');
            try { if (m.on) fs.writeFileSync(f, String(Date.now())); else fs.rmSync(f, { force: true }); } catch {}
            reply(true); break;
          }
          case 'phoneInfo': reply(await phoneInfo(m.base)); break;
          case 'qr': reply(await QRCode.toString(String(m.text || ''), { type: 'svg', margin: 1 })); break;
          default: reply(null, 'comando desconhecido: ' + m.cmd);
        }
      } catch (e) { log('cmd ' + m.cmd + ': ' + (e && e.stack || e)); reply(null, String(e && e.message || e)); }
    });
  });

  // mantem conexoes vivas e desliga o Claude Code se ninguem estiver usando ha 20 min
  setInterval(() => {
    for (const ws of clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; try { ws.ping(); } catch {} }
    if (agent.running && !agent.busy && clients.size === 0 && Date.now() - agent.lastUse > 20 * 60e3) { log('ocioso: encerrando Claude Code'); agent.stop(); }
  }, 30e3).unref();

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const url = `http://localhost:${server.address().port}/`;
      log(`servidor em ${host}:${server.address().port} (v${PKG.version})`);
      resolve({ server, cfg, url, port: server.address().port, agent });
    });
  });
}
