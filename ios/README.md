# Claude Bridge para iPhone (protótipo)

App nativo simples que abre o Claude Bridge do computador, com a **voz humana tocando sozinha** e o microfone liberado.
Feito no Windows, **ainda não compilado** — precisa de um Mac.

## Enquanto isso, sem app: use pelo Safari
1. No computador: Claude Bridge → **Instalador → Celular**, leia o QR com o iPhone (Tailscale ligado).
2. No Safari: **Compartilhar → Adicionar à Tela de Início**.
3. Toque uma vez na tela depois de abrir: isso libera o som e a voz humana passa a ler as respostas.

## Compilar o app (Mac com Xcode 15+, iPhone com iOS 16+)
1. Xcode → **File → New → Project → iOS → App** (Interface: SwiftUI, Language: Swift), nome `ClaudeBridge`.
2. Apague o `ContentView.swift` e o `ClaudeBridgeApp.swift` gerados; arraste `ClaudeBridge/ClaudeBridgeApp.swift` daqui.
3. Em **Info** do alvo, adicione:
   - `NSMicrophoneUsageDescription` = "Para você falar com o Claude."
   - `NSSpeechRecognitionUsageDescription` = "Para transformar sua fala em texto."
4. **Signing & Capabilities**: escolha seu Apple ID (time pessoal grátis serve para instalar no seu iPhone por 7 dias).
5. Conecte o iPhone e aperte ▶︎.

## O que falta para a versão completa
- "Ok Cláudio" com o app fechado (o iOS não deixa ouvir o microfone em segundo plano; alternativa: atalho da Siri).
- Ditado nativo (`SFSpeechRecognizer`) no lugar do ditado da página.
- Ícone e publicação na App Store (conta de desenvolvedor Apple, US$ 99/ano).
