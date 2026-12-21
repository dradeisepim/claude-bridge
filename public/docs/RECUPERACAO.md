# Se algo der errado

## O chat não abre

Abra o terminal e digite `claude-bridge`. Se aparecer “porta ocupada”, use `claude-bridge --porta 8766`.

## “Desconectado” ou “Erro de conexão”

O programa do Claude Bridge parou no computador. Feche a aba e abra o atalho **Claude Bridge** de novo.

## O Claude não responde ou dá erro de login

O Claude Code precisa estar com login feito. No terminal, digite `claude` e siga as instruções de login. Depois tente de novo.

## O celular não conecta

- Confira se o computador está **ligado** e com o Claude Bridge rodando.
- Fora de casa, o **Tailscale** precisa estar ligado no celular e no computador, com a mesma conta.
- Se o código de acesso mudou, leia o código QR de novo em **Instalador → Celular**.

## O microfone não funciona no celular

O ditado do navegador só funciona com endereço **https** (pelo Tailscale). Enquanto isso, use o microfone do teclado do celular.

## Trocar o código de acesso

Se perdeu o celular ou acha que alguém viu o código, digite no terminal do computador `claude-bridge --novo-codigo` e reinicie o Claude Bridge. Os aparelhos antigos são desconectados.

## Desinstalar

No terminal: `npm uninstall -g claude-bridge`. As conversas ficam na pasta `.claude-bridge` da sua pasta pessoal; apague-a se quiser.
