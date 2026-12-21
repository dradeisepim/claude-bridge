# Claude Bridge para Android ("Ok Cláudio")

App que fica ouvindo **"Ok Cláudio" / "Oi Cláudio" / "Olá Cláudio"** o tempo todo, dentro do celular (Vosk, offline), e abre o Claude Bridge do computador **dentro do próprio app** (tela cheia, sem navegador), já com o seu pedido. Tocar no ícone abre o chat; segurar o dedo no ícone mostra as Configurações.

- Baixar: https://github.com/dradeisepim/claude-bridge/releases/latest/download/claude-bridge-android.apk
- Para compilar: coloque o modelo `vosk-model-small-pt-0.3` (https://alphacephei.com/vosk/models) em `app/src/main/assets/model-pt/` com um arquivo `uuid`, crie `keystore/release.jks` + `keystore/keystore.properties` (`password=...`) e rode `gradle assembleRelease`.
