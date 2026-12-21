package com.claudebridge.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Tenta voltar a ouvir depois que o celular liga. Alguns Androids bloqueiam o microfone nesse momento;
 *  nesse caso basta abrir o app uma vez. */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(i.getAction()) || !Config.enabled(c)) return;
        try { c.startForegroundService(new Intent(c, WakeService.class)); } catch (Exception ignored) {}
    }
}
