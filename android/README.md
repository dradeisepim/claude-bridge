# Claude Bridge para Android ("Ok Cláudio")

App que fica ouvindo **"Ok Cláudio" / "Oi Cláudio" / "Olá Cláudio"** o tempo todo, dentro do celular (Vosk, offline), e abre o Claude Bridge do computador já com o seu pedido.

- Baixar: https://github.com/dradeisepim/claude-bridge/releases/latest/download/claude-bridge-android.apk
- Para compilar: coloque o modelo `vosk-model-small-pt-0.3` (https://alphacephei.com/vosk/models) em `app/src/main/assets/model-pt/` com um arquivo `uuid`, crie `keystore/release.jks` + `keystore/keystore.properties` (`password=...`) e rode `gradle assembleRelease`.
