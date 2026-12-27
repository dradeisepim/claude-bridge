// Claude Bridge - agente (roda na conta administradora, iniciado sob demanda pelo Worker).
// Protocolo: JSON por linha em stdin/stdout. stdout e exclusivo do protocolo; logs vao para stderr.
import { query } from '@anthropic-ai/claude-agent-sdk';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Pasta unica das conversas: o Claude Code sempre roda nela, entao todo o historico fica junto.
// Os arquivos de cada projeto vao para uma pasta propria dentro da pasta de projetos.
const IS_WIN = process.platform === 'win32';
const CONV_HOME = process.env.CLAUDE_BRIDGE_CONVERSAS || (IS_WIN ? path.join(path.parse(process.env.SystemRoot || 'C:\\').root, 'Conversas com Claude') : path.join(os.homedir(), 'Conversas com Claude'));
const PROJ_HOME = process.env.CLAUDE_BRIDGE_PROJETOS || (IS_WIN ? path.join(path.parse(process.env.SystemRoot || 'C:\\').root, 'ClaudeBridgeProjetos') : path.join(os.homedir(), 'ClaudeBridgeProjetos'));
for (const d of [CONV_HOME, PROJ_HOME]) { try { fs.mkdirSync(d, { recursive: true }); } catch {} }

const send = (o) => { try { process.stdout.write(JSON.stringify(o) + '\n'); } catch (e) { log('send fail ' + e); } };
const log = (s) => { try { process.stderr.write('[agent ' + new Date().toISOString() + '] ' + s + '\n'); } catch {} };

const SYSTEM_APPEND = [
  'Voce esta sendo usado pelo aplicativo Claude Bridge: o usuario conversa por uma interface de chat semelhante ao ChatGPT,',
  'aberta no navegador deste computador ou no celular dele (talvez longe do computador). Voce roda neste computador.',
  'Responda em portugues do Brasil, salvo pedido em contrario. Use Markdown. O usuario nao ve o terminal:',
  'ao executar comandos ou editar arquivos, resuma o que foi feito e informe os caminhos completos dos arquivos.',
  'Quando precisar de uma decisao do usuario, pergunte em texto normal na sua resposta.',
  'REGRA DE PASTAS (obrigatoria): voce roda na pasta "' + CONV_HOME + '", que e reservada para guardar as conversas.',
  'Nunca crie nem salve arquivos de projeto nela. Todo arquivo que voce criar vai para uma pasta propria do projeto,',
  'dentro de "' + PROJ_HOME + '", com um nome que descreva o projeto (ex.: um mod de Minecraft sobre uma garrafa d\'agua vai em',
  '"' + path.join(PROJ_HOME, 'garrafa-dagua') + '"). Continue usando a mesma pasta nas mensagens seguintes do mesmo projeto.',
  'Se o usuario indicar outra pasta, use a que ele indicar. Informe sempre o caminho completo da pasta do projeto.'
].join(' ');

// Pasta em que o Claude Code roda: sempre a pasta das conversas (se nao der para cria-la, a antiga da conversa).
const effectiveCwd = (msg) => fs.existsSync(CONV_HOME) ? CONV_HOME : (msg.cwd && fs.existsSync(msg.cwd) ? msg.cwd : process.cwd());

class InputQueue {
  constructor() { this.items = []; this.waiters = []; this.done = false; }
  push(v) { const w = this.waiters.shift(); if (w) w({ value: v, done: false }); else this.items.push(v); }
  end() { this.done = true; let w; while ((w = this.waiters.shift())) w({ value: undefined, done: true }); }
  [Symbol.asyncIterator]() {
    return {
      next: () => {
        if (this.items.length) return Promise.resolve({ value: this.items.shift(), done: false });
        if (this.done) return Promise.resolve({ value: undefined, done: true });
        return new Promise((r) => this.waiters.push(r));
      },
      return: () => { this.end(); return Promise.resolve({ value: undefined, done: true }); }
    };
  }
}

let cur = null; // sessao ativa do Claude Code

function truncate(s, n) { s = typeof s === 'string' ? s : JSON.stringify(s, null, 2); if (s == null) return ''; return s.length > n ? s.slice(0, n) + '\n... (' + (s.length - n) + ' caracteres omitidos)' : s; }

function closeSession(reason) {
  if (!cur) return;
  const c = cur; cur = null;
  log('fechando sessao ' + c.convId + ' (' + reason + ')');
  for (const [, p] of c.pending) p.resolve({ behavior: 'deny', message: 'Sessao encerrada.' });
  c.pending.clear();
  try { c.queue.end(); } catch {}
  try { c.q.close(); } catch {}
  send({ type: 'session_closed', convId: c.convId, reason });
}

function startSession(msg) {
  const convId = msg.convId;
  const cwd = effectiveCwd(msg);
  const extraDirs = [...new Set([PROJ_HOME, msg.cwd].filter((d) => d && d !== cwd && fs.existsSync(d)))];
  const queue = new InputQueue();
  const s = { convId, queue, pending: new Map(), allowAlways: new Set(), cwd, mode: msg.permissionMode || 'default', busy: false, sessionId: msg.sessionId || null };
  const options = {
    cwd,
    additionalDirectories: extraDirs,
    includePartialMessages: true,
    permissionMode: s.mode,
    settingSources: ['user', 'project', 'local'],
    systemPrompt: { type: 'preset', preset: 'claude_code', append: SYSTEM_APPEND },
    disallowedTools: ['AskUserQuestion'],
    stderr: (d) => log('[claude] ' + String(d).trimEnd()),
    canUseTool: (toolName, input, opts) => askPermission(s, toolName, input, opts)
  };
  if (msg.sessionId) options.resume = msg.sessionId;
  if (msg.model) options.model = msg.model;
  if (process.env.CLAUDE_BRIDGE_CLAUDE_EXE) options.pathToClaudeCodeExecutable = process.env.CLAUDE_BRIDGE_CLAUDE_EXE;
  log('iniciando Claude Code: conv=' + convId + ' resume=' + (msg.sessionId || '-') + ' cwd=' + cwd + ' mode=' + s.mode);
  s.q = query({ prompt: queue, options });
  cur = s;
  send({ type: 'claude_starting', convId, cwd });
  consume(s);
  return s;
}

async function askPermission(s, toolName, input, opts) {
  if (s.allowAlways.has(toolName)) return { behavior: 'allow', updatedInput: input };
  const id = randomUUID();
  return await new Promise((resolve) => {
    s.pending.set(id, { resolve, toolName, suggestions: opts && opts.suggestions, input });
    if (opts && opts.signal) opts.signal.addEventListener('abort', () => {
      if (s.pending.has(id)) { s.pending.delete(id); resolve({ behavior: 'deny', message: 'Cancelado.' }); send({ type: 'permission_cancel', id }); }
    });
    send({ type: 'permission_request', convId: s.convId, id, toolName, input: truncate(input, 6000), blockedPath: opts && opts.blockedPath });
  });
}

function permissionResponse(msg) {
  if (!cur) return;
  const p = cur.pending.get(msg.id);
  if (!p) return;
  cur.pending.delete(msg.id);
  if (msg.allow) {
    if (msg.always) cur.allowAlways.add(p.toolName);
    p.resolve({ behavior: 'allow', updatedInput: p.input });
  } else {
    p.resolve({ behavior: 'deny', message: msg.message || 'O usuario negou esta acao pelo Claude Bridge.' });
  }
}

async function consume(s) {
  try {
    for await (const m of s.q) {
      if (cur !== s) break;
      handleMessage(s, m);
    }
  } catch (e) {
    log('erro na sessao: ' + (e && e.stack || e));
    if (cur === s) send({ type: 'error', convId: s.convId, message: 'Erro no Claude Code: ' + (e && e.message || e) });
  }
  if (cur === s) { cur = null; send({ type: 'session_closed', convId: s.convId, reason: 'fim' }); }
  if (s.busy) send({ type: 'status', convId: s.convId, busy: false });
}

function handleMessage(s, m) {
  switch (m.type) {
    case 'system':
      if (m.subtype === 'init') {
        s.sessionId = m.session_id;
        send({ type: 'session', convId: s.convId, sessionId: m.session_id, model: m.model, cwd: m.cwd, permissionMode: m.permissionMode });
      }
      break;
    case 'stream_event': {
      const ev = m.event;
      if (m.parent_tool_use_id) break; // texto de subagentes nao e mostrado como resposta
      if (ev.type === 'message_start') s.streamMsgId = ev.message && ev.message.id;
      else if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta')
        send({ type: 'delta', convId: s.convId, msgId: s.streamMsgId, index: ev.index, text: ev.delta.text });
      break;
    }
    case 'assistant': {
      const content = (m.message && m.message.content) || [];
      content.forEach((b, i) => {
        if (b.type === 'text' && !m.parent_tool_use_id) send({ type: 'assistant_text', convId: s.convId, msgId: m.message.id, index: i, text: b.text });
        else if (b.type === 'tool_use') send({ type: 'tool_use', convId: s.convId, id: b.id, name: b.name, input: truncate(b.input, 4000), sub: !!m.parent_tool_use_id });
      });
      break;
    }
    case 'user': {
      const content = m.message && m.message.content;
      if (Array.isArray(content)) for (const b of content) {
        if (b.type === 'tool_result') {
          let text = b.content;
          if (Array.isArray(text)) text = text.map((x) => (x.type === 'text' ? x.text : '[' + x.type + ']')).join('\n');
          send({ type: 'tool_result', convId: s.convId, id: b.tool_use_id, isError: !!b.is_error, output: truncate(text || '', 3000) });
        }
      }
      break;
    }
    case 'result':
      s.busy = false;
      send({ type: 'result', convId: s.convId, subtype: m.subtype, isError: !!m.is_error, durationMs: m.duration_ms, costUsd: m.total_cost_usd, numTurns: m.num_turns, text: typeof m.result === 'string' ? m.result : '', errors: m.errors });
      send({ type: 'status', convId: s.convId, busy: false });
      break;
  }
}

function userMessage(msg) {
  const needNew = !cur || cur.convId !== msg.convId || cur.cwd !== effectiveCwd(msg) || (msg.permissionMode && cur.mode !== msg.permissionMode && cur.busy);
  if (cur && cur.convId === msg.convId && msg.permissionMode && cur.mode !== msg.permissionMode && !cur.busy) {
    cur.mode = msg.permissionMode;
    cur.q.setPermissionMode(msg.permissionMode).catch((e) => log('setPermissionMode: ' + e));
  }
  if (needNew) { closeSession('troca de conversa'); startSession(msg); }
  cur.busy = true;
  send({ type: 'status', convId: cur.convId, busy: true });
  cur.queue.push({ type: 'user', message: { role: 'user', content: msg.text }, parent_tool_use_id: null });
}

// Abre ja uma sessao nova e vazia do Claude Code (pedido feito quando o aplicativo ou o celular abre,
// ou quando o usuario clica em "Nova conversa"), para que a primeira mensagem encontre o Claude Code pronto.
// Nunca derruba uma sessao que esta trabalhando.
function startFresh(msg) {
  if (!msg.convId) return;
  if (cur && cur.convId === msg.convId) { send({ type: 'claude_starting', convId: cur.convId, cwd: cur.cwd }); return; }
  if (cur && cur.busy) { log('sessao nova adiada: ' + cur.convId + ' ainda esta trabalhando'); return; }
  closeSession('nova sessao');
  startSession({ convId: msg.convId, cwd: msg.cwd, permissionMode: msg.permissionMode, model: msg.model });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  try {
    switch (msg.type) {
      case 'user': userMessage(msg); break;
      case 'start_session': startFresh(msg); break;
      case 'interrupt':
        if (cur) {
          for (const [, p] of cur.pending) p.resolve({ behavior: 'deny', message: 'Interrompido pelo usuario.', interrupt: true });
          cur.pending.clear();
          cur.q.interrupt().then(() => send({ type: 'interrupted', convId: cur && cur.convId })).catch((e) => { log('interrupt: ' + e); send({ type: 'error', message: 'Falha ao interromper: ' + e.message }); });
        }
        break;
      case 'permission_response': permissionResponse(msg); break;
      case 'stop_session': closeSession('pedido do usuario'); break;
      case 'ping': send({ type: 'pong', t: msg.t, claudeRunning: !!cur, convId: cur && cur.convId, busy: !!(cur && cur.busy) }); break;
      case 'shutdown': closeSession('desligamento'); setTimeout(() => process.exit(0), 300); break;
    }
  } catch (e) { log('erro processando ' + msg.type + ': ' + (e && e.stack || e)); send({ type: 'error', message: String(e && e.message || e) }); }
});
rl.on('close', () => { closeSession('stdin fechado'); setTimeout(() => process.exit(0), 300); });
process.on('uncaughtException', (e) => log('uncaught: ' + (e && e.stack || e)));
process.on('unhandledRejection', (e) => log('unhandled: ' + (e && e.stack || e)));
send({ type: 'agent_ready', pid: process.pid, node: process.version });
log('agente pronto, pid ' + process.pid);
