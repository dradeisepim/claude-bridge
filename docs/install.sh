#!/usr/bin/env bash
# Claude Bridge - instalador para macOS e Linux
# Uso:  curl -fsSL https://dradeisepim.github.io/claude-bridge/install.sh | bash
# Instala so para o usuario atual (nao precisa de sudo).
set -euo pipefail
SITE="${CB_SITE:-https://dradeisepim.github.io/claude-bridge}"
ROOT="$HOME/.claude-bridge-app"
APP="$ROOT/app"
BIN="$HOME/.local/bin"

say()  { printf '  \033[36m%s\033[0m\n' "$*"; }
ok()   { printf '  \033[32m[ok]\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m[aviso]\033[0m %s\n' "$*"; }
die()  { printf '\n  \033[31m[ERRO]\033[0m %s\n  Tente de novo. Se continuar, mande esta mensagem para quem te passou o link.\n' "$*"; exit 1; }
dl()   { if command -v curl >/dev/null; then curl -fsSL "$1" -o "$2"; else wget -qO "$2" "$1"; fi; }

printf '\n  Claude Bridge - instalacao\n\n'
mkdir -p "$ROOT" "$APP" "$BIN"
OS="$(uname -s)"; ARCH="$(uname -m)"

# 1. Node.js 18+ (usa o do sistema; senao baixa uma copia so para o Claude Bridge)
NODE=""
if command -v node >/dev/null 2>&1; then
  V="$(node -v | sed 's/v//; s/\..*//')"; [ "${V:-0}" -ge 18 ] && NODE="$(command -v node)"
fi
if [ -z "$NODE" ]; then
  say "Baixando o Node.js (so para o Claude Bridge)..."
  case "$OS" in Darwin) P=darwin; EXT=tar.gz;; Linux) P=linux; EXT=tar.xz;; *) die "Sistema nao suportado: $OS";; esac
  case "$ARCH" in x86_64|amd64) A=x64;; arm64|aarch64) A=arm64;; armv7l) A=armv7l;; *) die "Processador nao suportado: $ARCH";; esac
  SUMS="$(mktemp)"; dl https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt "$SUMS"
  F="$(grep -o "node-v22[0-9.]*-$P-$A\.$EXT" "$SUMS" | head -1)"; rm -f "$SUMS"
  [ -n "$F" ] || die "Nao encontrei o Node.js para $P-$A."
  T="$(mktemp -d)"; dl "https://nodejs.org/dist/latest-v22.x/$F" "$T/$F"
  rm -rf "$ROOT/node"; mkdir -p "$ROOT/node"
  tar -xf "$T/$F" -C "$ROOT/node" --strip-components=1; rm -rf "$T"
  NODE="$ROOT/node/bin/node"
fi
NPM="$(dirname "$NODE")/npm"; [ -x "$NPM" ] || NPM="$(command -v npm || true)"
[ -n "$NPM" ] || die "npm nao encontrado."
ok "Node.js: $NODE ($("$NODE" -v))"

# 2. Claude Code
if command -v claude >/dev/null 2>&1 || [ -x "$HOME/.local/bin/claude" ] || [ -x "$HOME/.claude/local/claude" ]; then ok "Claude Code encontrado"
else warn 'Nao encontrei o comando "claude". Instale o Claude Code e faca login antes de usar: https://claude.com/claude-code'; fi

# 3. Claude Bridge
say "Baixando o Claude Bridge..."
TGZ="$(mktemp -d)/claude-bridge.tgz"; dl "$SITE/claude-bridge.tgz" "$TGZ"
[ -f "$APP/package.json" ] || echo '{"name":"claude-bridge-install","private":true}' > "$APP/package.json"
( cd "$APP" && PATH="$(dirname "$NODE"):$PATH" "$NPM" install --no-audit --no-fund --no-update-notifier --loglevel=error "$TGZ" ) || die "Falha no npm install."
rm -f "$TGZ"
ENTRY="$APP/node_modules/claude-bridge/bin/claude-bridge.mjs"
[ -f "$ENTRY" ] || die "Arquivos do Claude Bridge nao encontrados apos a instalacao."
ok "Claude Bridge instalado"

# 4. Comando "claude-bridge"
cat > "$BIN/claude-bridge" <<EOF
#!/bin/sh
exec "$NODE" "$ENTRY" "\$@"
EOF
chmod +x "$BIN/claude-bridge"
case ":$PATH:" in *":$BIN:"*) ;; *)
  for RC in "$HOME/.zshrc" "$HOME/.bashrc" "$HOME/.profile"; do
    [ -f "$RC" ] || [ "$RC" = "$HOME/.profile" ] || continue
    grep -q 'claude-bridge-path' "$RC" 2>/dev/null || printf '\nexport PATH="$HOME/.local/bin:$PATH" # claude-bridge-path\n' >> "$RC"
  done;;
esac
ok 'Comando "claude-bridge" criado'

# 5. Atalho
ICON="$APP/node_modules/claude-bridge/public/icon-512.png"
if [ "$OS" = "Darwin" ]; then
  A="$HOME/Applications/Claude Bridge.app"
  mkdir -p "$A/Contents/MacOS" "$A/Contents/Resources"
  cat > "$A/Contents/MacOS/claude-bridge" <<EOF
#!/bin/sh
exec "$NODE" "$ENTRY"
EOF
  chmod +x "$A/Contents/MacOS/claude-bridge"
  cat > "$A/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Claude Bridge</string>
<key>CFBundleIdentifier</key><string>io.github.claude-bridge</string>
<key>CFBundleExecutable</key><string>claude-bridge</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
EOF
  if command -v sips >/dev/null && command -v iconutil >/dev/null; then
    IS="$(mktemp -d)/icon.iconset"; mkdir -p "$IS"
    for s in 16 32 128 256 512; do sips -z $s $s "$ICON" --out "$IS/icon_${s}x${s}.png" >/dev/null 2>&1 || true; done
    iconutil -c icns "$IS" -o "$A/Contents/Resources/icon.icns" 2>/dev/null || true
  fi
  ln -sf "$A" "$HOME/Desktop/Claude Bridge.app" 2>/dev/null || true
  ok "App \"Claude Bridge\" criado em ~/Applications e na Mesa"
else
  D="$HOME/.local/share/applications"; mkdir -p "$D"
  cat > "$D/claude-bridge.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Claude Bridge
Comment=Chat para o Claude Code
Exec="$BIN/claude-bridge"
Icon=$ICON
Terminal=false
Categories=Development;
EOF
  chmod +x "$D/claude-bridge.desktop"
  DESK="$(command -v xdg-user-dir >/dev/null && xdg-user-dir DESKTOP || echo "$HOME/Desktop")"
  if [ -d "$DESK" ]; then cp "$D/claude-bridge.desktop" "$DESK/"; chmod +x "$DESK/claude-bridge.desktop"; command -v gio >/dev/null && gio set "$DESK/claude-bridge.desktop" metadata::trusted true 2>/dev/null || true; fi
  ok "Atalho \"Claude Bridge\" criado no menu de aplicativos"
fi

printf '\n  \033[32mPronto!\033[0m Abrindo o Claude Bridge no navegador...\n  Depois, use o atalho "Claude Bridge" ou digite: claude-bridge\n\n'
( nohup "$BIN/claude-bridge" >/dev/null 2>&1 & ) || true
