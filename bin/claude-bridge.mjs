#!/usr/bin/env node
// Claude Bridge - linha de comando.
//   claude-bridge             inicia (ou reabre) e abre o navegador
//   claude-bridge --celular   aceita conexoes da rede (celular na mesma rede Wi-Fi ou via Tailscale)
//   claude-bridge --sem-navegador   nao abre o navegador (uso em segundo plano)
//   claude-bridge --porta 8765
//   claude-bridge --codigo    mostra o link com o codigo de acesso
//   claude-bridge --novo-codigo     gera um novo codigo (desconecta aparelhos antigos)
import { startServer, loadConfig, saveConfig, openInBrowser, lanUrls, DATA } from '../server/server.mjs';
import crypto from 'node:crypto';

const argv = process.argv.slice(2);
const has = (...n) => n.some((x) => argv.includes(x));
const val = (...n) => { for (const x of n) { const i = argv.indexOf(x); if (i >= 0) return argv[i + 1]; } };

if (has('-h', '--help', '--ajuda')) {
  console.log(`Claude Bridge - chat para o Claude Code no navegador e no celular

  claude-bridge                  inicia e abre no navegador
  claude-bridge --celular        permite acesso pelo celular (rede local / Tailscale)
  claude-bridge --sem-navegador  nao abre o navegador
  claude-bridge --porta N        porta (padrao 8765)
  claude-bridge --codigo         mostra o link de acesso com o codigo
  claude-bridge --novo-codigo    troca o codigo de acesso

Dados: ${DATA}`);
  process.exit(0);
}

const cfg = loadConfig();
if (has('--novo-codigo')) { cfg.token = crypto.randomBytes(18).toString('base64url'); saveConfig(cfg); console.log('Novo codigo de acesso gerado.'); }
const port = Number(val('--porta', '--port')) || cfg.port;
const remote = has('--celular', '--remote', '--lan');
const host = remote ? '0.0.0.0' : '127.0.0.1';
const local = `http://localhost:${port}/#t=${cfg.token}`;

if (has('--codigo')) {
  console.log('Neste computador: ' + local);
  for (const u of lanUrls(port)) console.log(`${u.tailscale ? 'Tailscale' : 'Rede ' + u.name}: ${u.url}#t=${cfg.token}`);
  process.exit(0);
}

async function alreadyRunning() {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1500) });
    const j = await r.json(); return j.app === 'claude-bridge';
  } catch { return false; }
}

if (await alreadyRunning()) {
  console.log('O Claude Bridge ja esta rodando. Abrindo: http://localhost:' + port + '/');
  if (!has('--sem-navegador', '--no-open')) openInBrowser(local);
  process.exit(0);
}

try {
  const { url } = await startServer({ host, port });
  console.log(`\n  Claude Bridge rodando em ${url}`);
  if (remote) {
    console.log('  Acesso pelo celular ativado. Abra no celular:');
    for (const u of lanUrls(port)) console.log(`    ${u.tailscale ? 'Tailscale' : u.name}: ${u.url}#t=${cfg.token}`);
  }
  console.log('  Para encerrar: Ctrl+C\n');
  if (!has('--sem-navegador', '--no-open')) openInBrowser(local);
} catch (e) {
  if (e.code === 'EADDRINUSE') console.error(`A porta ${port} esta ocupada por outro programa. Use: claude-bridge --porta 8766`);
  else console.error('Falha ao iniciar: ' + (e.message || e));
  process.exit(1);
}
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
