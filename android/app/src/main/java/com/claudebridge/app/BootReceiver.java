package com.claudebridge.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Volta a ouvir o "Ok Claudio" quando o celular liga e depois de uma atualizacao do app.
 *  O vigia (Watchdog) continua conferindo depois, caso o Android bloqueie o microfone nesse momento. */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        String a = i.getAction();
        if (a == null) return;
        switch (a) {
            case Intent.ACTION_BOOT_COMPLETED:
            case Intent.ACTION_MY_PACKAGE_REPLACED:
            case "android.intent.action.QUICKBOOT_POWERON":
            case "com.htc.intent.action.QUICKBOOT_POWERON":
                Watchdog.ensure(c);
                Watchdog.schedule(c, 60_000); // confere de novo 1 min depois (o celular ainda pode estar iniciando)
                break;
        }
    }
}
