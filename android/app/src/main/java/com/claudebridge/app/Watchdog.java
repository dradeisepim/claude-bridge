package com.claudebridge.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.SystemClock;
import android.util.Log;

/**
 * Vigia do "Ok Claudio": de tempos em tempos confere se a escuta esta ligada e, se o Android (ou a
 * economia de bateria) tiver desligado, religa sozinho. So para quando o usuario desliga nas Configuracoes.
 */
public class Watchdog extends BroadcastReceiver {
    static final long INTERVAL = 5 * 60_000L;

    /** Agenda a proxima conferencia (funciona mesmo com o celular em repouso). */
    static void schedule(Context c, long delayMs) {
        try {
            AlarmManager am = c.getSystemService(AlarmManager.class);
            PendingIntent pi = PendingIntent.getBroadcast(c, 10, new Intent(c, Watchdog.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + delayMs, pi);
        } catch (Exception e) { Log.w(WakeService.TAG, "vigia: " + e.getMessage()); }
    }

    /** Se a escuta devia estar ligada e nao esta, religa. Sempre deixa a proxima conferencia agendada. */
    static void ensure(Context c) {
        if (!Config.enabled(c)) return;
        schedule(c, INTERVAL);
        if (WakeService.running) return;
        Log.i(WakeService.TAG, "vigia: escuta desligada, religando");
        // o microfone nao pode ser ligado em segundo plano: abre a tela invisivel que religa a escuta
        try {
            c.startActivity(new Intent(c, StartActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION));
        } catch (Exception e) { WakeService.notifyTapToResume(c); }
    }

    @Override public void onReceive(Context c, Intent i) { ensure(c); }
}
