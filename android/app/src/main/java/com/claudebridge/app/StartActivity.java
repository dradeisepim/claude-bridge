package com.claudebridge.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

/**
 * Tela invisivel que so religa a escuta do "Ok Claudio".
 * O Android 14 nao deixa ligar o microfone em segundo plano (depois de reiniciar ou atualizar o app);
 * com esta tela aberta por um instante o app conta como "em uso" e a escuta pode voltar.
 */
public class StartActivity extends Activity {
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        setShowWhenLocked(true); // precisa ficar "na frente" mesmo com o celular bloqueado
    }

    @Override protected void onResume() {
        super.onResume();
        if (Config.enabled(this)) {
            try { startForegroundService(new Intent(this, WakeService.class)); } catch (Exception ignored) {}
        }
        new Handler(Looper.getMainLooper()).postDelayed(this::finish, 600);
    }
}
