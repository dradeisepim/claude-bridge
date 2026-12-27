package com.claudebridge.app;

import android.content.Context;
import android.content.SharedPreferences;

/** Preferencias do app: link do computador (com o codigo de acesso) e se a escuta esta ligada. */
final class Config {
    private Config() {}
    private static SharedPreferences p(Context c) { return c.getSharedPreferences("cfg", Context.MODE_PRIVATE); }

    static String link(Context c) { return p(c).getString("link", ""); }
    static void setLink(Context c, String v) { p(c).edit().putString("link", v == null ? "" : v.trim()).apply(); }
    static boolean enabled(Context c) {
        SharedPreferences s = p(c);
        // a partir desta versao a escuta fica sempre ligada: liga uma vez, mesmo que antes estivesse desligada
        if (!s.getBoolean("sempreLigado", false)) { s.edit().putBoolean("sempreLigado", true).putBoolean("enabled", true).apply(); return true; }
        return s.getBoolean("enabled", true);
    }
    static void setEnabled(Context c, boolean v) { p(c).edit().putBoolean("enabled", v).apply(); }

    /** Aceita o link inteiro (https://...#t=CODIGO) mostrado no computador. */
    static boolean valid(String link) {
        return link != null && link.matches("^https?://[^\\s]+#t=[\\w-]{10,}.*$");
    }

    /** Link para abrir o Claude Bridge ja com um pedido (texto) ou ja ouvindo (voz). */
    static String withParam(String link, String key, String value) {
        String base = link;
        int amp = base.indexOf('&', base.indexOf('#'));
        if (amp > 0) base = base.substring(0, amp); // remove parametros antigos, mantem #t=CODIGO
        return base + "&" + key + "=" + value;
    }
}
