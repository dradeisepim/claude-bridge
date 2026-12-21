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

// ---------------- Servidor ----------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wav': 'audio/wav', '.md': 'text/markdown; charset=utf-8' };

export function startServer({ host = '127.0.0.1', port, quiet = false } = {}) {
  const cfg = loadConfig();
  port = port || cfg.port;
  const clients = new Set();
  const broadcast = (m) => { const s = JSON.stringify(m); for (const c of clients) if (c.readyState === 1) c.send(s); };
  const agent = new Agent(cfg, broadcast);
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
          case 'send': { let msg = JSON.parse(m.msg); reply(agent.send(msg)); break; }
          case 'listConversations': {
            const list = [];
            for (const f of fs.readdirSync(CONV).filter((x) => x.endsWith('.json'))) {
              try { const d = JSON.parse(fs.readFileSync(path.join(CONV, f), 'utf8')); list.push({ id: d.id, title: d.title, updatedAt: d.updatedAt }); } catch {}
            }
            reply(list); break;
          }
          case 'loadConversation': { const id = safeId(m.id); const f = id && path.join(CONV, id + '.json'); reply(f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null); break; }
          case 'saveConversation': { const id = safeId(m.id); if (!id) throw new Error('id invalido'); writeAtomic(path.join(CONV, id + '.json'), m.data); broadcast({ type: 'conv_changed', id, from: m.client }); reply(true); break; }
          case 'deleteConversation': { const id = safeId(m.id); if (id) fs.rmSync(path.join(CONV, id + '.json'), { force: true }); reply(true); break; }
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
