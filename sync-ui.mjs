// Copia a interface do aplicativo Windows (src/ui) para a versao web (public), com os ajustes da web.
// Uso (desenvolvimento): node sync-ui.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..', 'src', 'ui');
const PUB = path.join(HERE, 'public');

for (const f of ['app.js', 'styles.css']) fs.copyFileSync(path.join(SRC, f), path.join(PUB, f));
for (const f of fs.readdirSync(path.join(SRC, 'vendor'))) fs.copyFileSync(path.join(SRC, 'vendor', f), path.join(PUB, 'vendor', f));

let html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
const rep = (a, b) => { if (!html.includes(a)) throw new Error('trecho nao encontrado: ' + a); html = html.replace(a, b); };
rep('<title>Claude Bridge</title>', `<title>Claude Bridge</title>
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="icon-180.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Claude Bridge">
<meta name="theme-color" content="#212121">`);
rep('content="width=device-width, initial-scale=1"', 'content="width=device-width, initial-scale=1, viewport-fit=cover"');
rep('<script src="app.js"></script>', '<script src="webhost.js"></script>\n<script src="app.js"></script>');
rep(/Converse por texto ou voz com o Claude Code, que roda na conta <b id="adminName">administradora<\/b>\./.source.replace(/\\/g, ''),
  'Converse por texto ou voz com o Claude Code, que roda no computador (usuário <b id="adminName">—</b>).');
fs.writeFileSync(path.join(PUB, 'index.html'), html);

let docs = path.resolve(HERE, 'docs-web');
for (const f of fs.readdirSync(docs)) fs.copyFileSync(path.join(docs, f), path.join(PUB, 'docs', f));
console.log('interface sincronizada');
