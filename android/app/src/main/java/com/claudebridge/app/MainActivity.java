package com.claudebridge.app;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/** Configuracao: link do computador, permissoes e ligar/desligar a escuta do "Ok Claudio". */
public class MainActivity extends Activity {
    private TextView status, heard, linkInfo;
    private Button toggle, bMic, bNotif, bOverlay, bBattery;
    private EditText linkEdit;
    private final Handler h = new Handler(Looper.getMainLooper());
    private final Runnable tick = new Runnable() { public void run() { refresh(); h.postDelayed(this, 1000); } };

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().setStatusBarColor(0xFF212121);
        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(0xFF212121);
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        int p = dp(20); c.setPadding(p, dp(28), p, dp(40));
        sv.addView(c);

        TextView logo = text("✳", 40, 0xFFD97757, true); c.addView(logo);
        c.addView(text("Claude Bridge", 26, Color.WHITE, true));
        c.addView(text("Diga “Ok Cláudio” (ou “Oi Cláudio”) e fale o que quer programar. O pedido vai para o Claude Code do seu computador.", 15, 0xFFB0B0B0, false));

        status = text("", 17, Color.WHITE, true); status.setPadding(0, dp(18), 0, dp(4)); c.addView(status);
        heard = text("", 13, 0xFF9B9B9B, false); c.addView(heard);
        toggle = button(""); toggle.setOnClickListener(v -> toggle()); c.addView(toggle);

        c.addView(section("1. Ligar ao seu computador"));
        linkInfo = text("No computador, abra o Claude Bridge → Instalador → Celular, copie o “Link do celular” e cole aqui. (Ou, no celular, toque em “Ativar Ok Cláudio” dentro do Claude Bridge.)", 14, 0xFFB0B0B0, false); c.addView(linkInfo);
        linkEdit = new EditText(this);
        linkEdit.setHint("https://…#t=…");
        linkEdit.setTextColor(Color.WHITE); linkEdit.setHintTextColor(0xFF777777); linkEdit.setTextSize(14);
        linkEdit.setInputType(InputType.TYPE_TEXT_VARIATION_URI | InputType.TYPE_CLASS_TEXT);
        linkEdit.setText(Config.link(this));
        c.addView(linkEdit);
        LinearLayout row = new LinearLayout(this); row.setOrientation(LinearLayout.HORIZONTAL);
        Button paste = button("Colar"); paste.setOnClickListener(v -> paste());
        Button save = button("Salvar"); save.setOnClickListener(v -> saveLink(linkEdit.getText().toString()));
        row.addView(paste, new LinearLayout.LayoutParams(0, -2, 1)); row.addView(save, new LinearLayout.LayoutParams(0, -2, 1));
        c.addView(row);

        c.addView(section("2. Permissões"));
        bMic = button(""); bMic.setOnClickListener(v -> requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 1)); c.addView(bMic);
        bNotif = button(""); bNotif.setOnClickListener(v -> { if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2); }); c.addView(bNotif);
        bOverlay = button(""); bOverlay.setOnClickListener(v -> startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())))); c.addView(bOverlay);
        bBattery = button(""); bBattery.setOnClickListener(v -> {
            try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); }
            catch (Exception e) { startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); }
        }); c.addView(bBattery);

        c.addView(section("3. Usar"));
        Button test = button("🎙️  Testar agora (sem dizer a frase)"); test.setOnClickListener(v -> startActivity(new Intent(this, ListenActivity.class))); c.addView(test);
        Button open = button("Abrir o Claude Bridge"); open.setOnClickListener(v -> { if (Config.valid(Config.link(this))) { startActivity(new Intent(this, ChatActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)); finish(); } else toast("Cole o link do computador primeiro."); }); c.addView(open);
        c.addView(text("Dicas: fale a frase com calma, como um nome: “Ok, Cláudio”. Funciona com a tela apagada; o aviso “Claude Bridge está ouvindo” fica na barra de notificações enquanto a escuta estiver ligada. A escuta acontece só dentro do celular, sem internet: nenhum som é enviado até você dizer a frase. A escuta fica sempre ligada e volta sozinha quando o celular é reiniciado (só desliga pelo botão acima).", 13, 0xFF9B9B9B, false));

        setContentView(sv);
        handleIntent(getIntent());
    }

    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); handleIntent(i); }
    private void handleIntent(Intent i) {
        Uri d = i != null ? i.getData() : null;
        if (d != null && "claudebridge".equals(d.getScheme())) {
            String u = d.getQueryParameter("u");
            if (u != null && saveLink(u)) {
                linkEdit.setText(u);
                if (!WakeService.running && hasMic()) toggle();
            }
        }
    }

    private boolean saveLink(String v) {
        v = v == null ? "" : v.trim();
        if (!Config.valid(v)) { toast("Esse link não parece certo. Ele começa com https:// e tem #t= no meio."); return false; }
        boolean first = !Config.valid(Config.link(this));
        Config.setLink(this, v); toast("Link salvo ✓"); refresh();
        if (first) { startActivity(new Intent(this, ChatActivity.class)); } // primeira configuracao: ja abre o Claude Bridge
        return true;
    }
    private void paste() {
        ClipboardManager cm = getSystemService(ClipboardManager.class);
        ClipData cd = cm != null ? cm.getPrimaryClip() : null;
        if (cd != null && cd.getItemCount() > 0) { CharSequence t = cd.getItemAt(0).coerceToText(this); linkEdit.setText(t); saveLink(t.toString()); }
        else toast("Nada copiado.");
    }

    private boolean hasMic() { return checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED; }
    private boolean hasNotif() { return Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED; }
    private boolean hasOverlay() { return Settings.canDrawOverlays(this); }
    private boolean hasBattery() { PowerManager pm = getSystemService(PowerManager.class); return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName()); }

    private void toggle() {
        if (WakeService.running) { startService(new Intent(this, WakeService.class).setAction(WakeService.ACTION_STOP)); return; }
        if (!hasMic()) { requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 1); toast("Permita o microfone e toque de novo."); return; }
        if (!Config.valid(Config.link(this))) { toast("Cole o link do computador primeiro (passo 1)."); return; }
        if (!hasNotif() && Build.VERSION.SDK_INT >= 33) requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2);
        Config.setEnabled(this, true);
        startForegroundService(new Intent(this, WakeService.class));
        if (!hasOverlay()) toast("Falta permitir “Aparecer sobre outros apps” (passo 2) para abrir sozinho.");
    }

    private void refresh() {
        boolean on = WakeService.running;
        status.setText((on ? "🟢 " : "⚪ ") + WakeService.status);
        String last = WakeService.lastHeard;
        heard.setText(on && last != null && !last.isEmpty() && !"[unk]".equals(last) ? "Última coisa que ouvi: " + last.replace("[unk]", "…") : "");
        toggle.setText(on ? "Desligar a escuta" : "Ligar a escuta do “Ok Cláudio”");
        setOk(bMic, "Microfone", hasMic());
        setOk(bNotif, "Notificações", hasNotif());
        setOk(bOverlay, "Aparecer sobre outros apps (para abrir sozinho)", hasOverlay());
        setOk(bBattery, "Bateria sem restrição (para não ser desligado)", hasBattery());
        linkInfo.setTextColor(Config.valid(Config.link(this)) ? 0xFF3FB950 : 0xFFB0B0B0);
    }
    private void setOk(Button b, String label, boolean ok) { b.setText((ok ? "✓  " : "→  ") + label); b.setAlpha(ok ? 0.6f : 1f); }

    @Override protected void onResume() { super.onResume(); h.post(tick); }
    @Override protected void onPause() { h.removeCallbacks(tick); super.onPause(); }
    @Override public void onRequestPermissionsResult(int r, String[] p, int[] g) { refresh(); }

    private TextView text(String s, int size, int color, boolean bold) {
        TextView t = new TextView(this); t.setText(s); t.setTextSize(size); t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, dp(4), 0, dp(4)); return t;
    }
    private TextView section(String s) { TextView t = text(s, 18, Color.WHITE, true); t.setPadding(0, dp(22), 0, dp(6)); return t; }
    private Button button(String s) {
        Button b = new Button(this); b.setText(s); b.setAllCaps(false); b.setTextColor(Color.WHITE); b.setTextSize(15);
        b.setGravity(Gravity.CENTER_VERTICAL | Gravity.START); b.setPadding(dp(16), 0, dp(16), 0);
        GradientDrawable g = new GradientDrawable(); g.setColor(0xFF2F2F2F); g.setCornerRadius(dp(12)); g.setStroke(dp(1), 0xFF3A3A3A);
        b.setBackground(g);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, dp(52)); lp.setMargins(0, dp(4), 0, dp(4)); b.setLayoutParams(lp);
        return b;
    }
    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_LONG).show(); }
    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
