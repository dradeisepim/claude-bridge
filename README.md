# Claude Bridge

Um chat no estilo ChatGPT para o **Claude Code**, no navegador do computador e no celular. Funciona em **Windows, macOS e Linux**.

**Página de instalação:** https://dradeisepim.github.io/claude-bridge/

## Instalar

Requisito: [Claude Code](https://claude.com/claude-code) instalado e com login feito.

- **Windows** (PowerShell): `irm https://dradeisepim.github.io/claude-bridge/install.ps1 | iex`
- **Mac / Linux** (Terminal): `curl -fsSL https://dradeisepim.github.io/claude-bridge/install.sh | bash`

O instalador usa o Node.js do sistema (18+) ou baixa uma cópia só para o Claude Bridge. Não precisa de administrador.

## Usar

```
claude-bridge                  # abre o chat no navegador
claude-bridge --celular        # aceita conexões do celular (Wi-Fi ou Tailscale)
claude-bridge --codigo         # mostra o link de acesso com o código
claude-bridge --novo-codigo    # troca o código de acesso
```

### Celular

1. No chat, abra **Instalador → Celular** e leia o código QR com o celular.
2. No iPhone (Safari): **Compartilhar → Adicionar à Tela de Início**.
3. Fora de casa: instale o [Tailscale](https://tailscale.com/download) no computador e no celular e rode `tailscale serve --bg 8765` no computador. O endereço `https://…ts.net` também libera o microfone.
4. Siri: crie um atalho **Claude** (Ditar Texto → Codificar URL → Texto com o link + `&texto=` → Abrir URLs). Diga “E aí Siri, Claude”.

## Segurança

- O servidor escuta só em `127.0.0.1`, a menos que você use `--celular`.
- Toda conexão exige o código de acesso, que fica em `~/.claude-bridge/config.json`. Depois de 10 tentativas erradas, o endereço é bloqueado por 10 minutos.
- O Claude Code pede permissão antes de editar arquivos ou rodar comandos (configurável).

Projeto independente; não é um produto oficial da Anthropic.
