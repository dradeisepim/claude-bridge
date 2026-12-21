package com.claudebridge.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Tenta voltar a ouvir depois que o celular liga. Alguns Androids bloqueiam o microfone nesse momento;
 *  nesse caso basta abrir o app uma vez. */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        String a = i.getAction();
        // volta a ouvir quando o celular liga e tambem depois de uma atualizacao do app
        if (!(Intent.ACTION_BOOT_COMPLETED.equals(a) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) || !Config.enabled(c)) return;
        // o microfone nao pode ser ligado em segundo plano: abre a tela invisivel que religa a escuta
        try { c.startActivity(new Intent(c, StartActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION)); }
        catch (Exception e) { WakeService.notifyTapToResume(c); }
    }
}
