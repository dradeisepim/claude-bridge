package com.claudebridge.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Locale;

/**
 * O Claude Bridge de verdade, como aplicativo: a interface do computador aberta DENTRO do app (tela cheia, sem
 * navegador). O ditado e a leitura em voz alta usam o reconhecimento/voz do proprio Android (ponte "CBAndroid").
 */
public class ChatActivity extends Activity {
    static final String EXTRA_TEXTO = "texto", EXTRA_VOZ = "voz", EXTRA_DA_VOZ = "daVoz";
    private WebView web;
    private SpeechRecognizer sr;
    private TextToSpeech tts;
    private boolean ttsOk = false, pageReady = false;
    private String pendingQuick = null;
    private final Handler h = new Handler(Looper.getMainLooper());
    private String loadedLink = null;
    private android.os.PowerManager.WakeLock screenLock;
    /** A tela do Claude Bridge aberta agora (null = app fora da tela). O "Ok Claudio" usa para abrir o microfone aqui dentro. */
    static volatile ChatActivity emFrente = null;

    @SuppressLint("SetJavaScriptEnabled")
    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        if (!Config.valid(Config.link(this))) { // ainda nao configurado: vai para a tela de configuracao
            startActivity(new Intent(this, MainActivity.class));
            finish();
            return;
        }
        getWindow().setStatusBarColor(0xFF212121);
        getWindow().setNavigationBarColor(0xFF212121);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        web = new WebView(this);
        web.setBackgroundColor(0xFF212121);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUserAgentString(s.getUserAgentString() + " ClaudeBridgeApp/" + BuildConfig.VERSION_NAME);
        web.addJavascriptInterface(new Bridge(), "CBAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl(); Uri base = Uri.parse(Config.link(ChatActivity.this));
                if (u.getHost() != null && u.getHost().equals(base.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {} // links externos: navegador
                return true;
            }
            @Override public void onPageStarted(WebView v, String url, Bitmap f) { pageReady = false; }
            @Override public void onPageFinished(WebView v, String url) {
                pageReady = true;
                if (url != null && !url.startsWith("data:")) offlineTries = 0;
                if (pendingQuick != null) { String q = pendingQuick; pendingQuick = null; h.postDelayed(() -> js(q), 300); }
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) showOffline(String.valueOf(e.getDescription()));
            }
            @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, android.webkit.WebResourceResponse e) {
                // servidor reiniciando: o Tailscale responde 502/503/504 — mostra a tela de erro, que tenta de novo sozinha
                if (r.isForMainFrame() && e.getStatusCode() >= 500) showOffline("O computador respondeu " + e.getStatusCode() + " (o Claude Bridge pode estar reiniciando).");
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest r) { r.deny(); }
        });
        setContentView(web);
        load(getIntent());
    }

    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); setIntent(i); load(i); }

    /** Abre a pagina (ou, se ja aberta, so entrega o pedido novo). */
    private void load(Intent i) {
        boolean fromVoice = i != null && i.getBooleanExtra(EXTRA_DA_VOZ, false);
        if (fromVoice) { // pedido falado com o celular bloqueado: mostra a resposta sem precisar desbloquear
            setShowWhenLocked(true);
            setTurnScreenOn(true);
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            // com o celular bloqueado o Android apaga a tela em 10 s sem toque: mantem acesa 2 min para ver a resposta
            try {
                if (screenLock == null) screenLock = ((android.os.PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(
                    android.os.PowerManager.SCREEN_BRIGHT_WAKE_LOCK | android.os.PowerManager.ACQUIRE_CAUSES_WAKEUP, "claudebridge:resposta");
                screenLock.setReferenceCounted(false);
                screenLock.acquire(120000);
            } catch (Exception ignored) {}
        }
        String texto = i != null ? i.getStringExtra(EXTRA_TEXTO) : null;
        boolean voz = i != null && i.getBooleanExtra(EXTRA_VOZ, false);
        String quick = null;
        try {
            if (texto != null && !texto.isEmpty()) quick = "window.cbQuick&&cbQuick(" + JSONObject.quote(texto) + ",false)";
            else if (voz) quick = "window.cbQuick&&cbQuick(null,true)";
        } catch (Exception ignored) {}
        String link = Config.link(this);
        if (link.equals(loadedLink) && web.getUrl() != null && !web.getUrl().startsWith("data:")) {
            if (quick != null) { if (pageReady) js(quick); else pendingQuick = quick; }
            return;
        }
        loadedLink = link;
        pendingQuick = quick;
        // app=1: aberto pelo icone (a pagina ja comeca ouvindo, se a opcao estiver ligada); com pedido, quem manda e o cbQuick
        web.loadUrl(Config.withParam(link, "app", quick == null ? "1" : "0"));
    }

    private void showOffline(String why) {
        String html = "<html><body style='background:#212121;color:#eee;font-family:sans-serif;padding:28px;line-height:1.5'>"
            + "<div style='font-size:44px;color:#D97757'>✳</div><h2>Não consegui ligar ao computador</h2>"
            + "<p style='color:#b0b0b0'>Confira:<br>• o app <b>Tailscale</b> está ligado neste celular;<br>• o computador está ligado;"
            + "<br>• o Claude Bridge está aberto no computador.</p><p style='color:#777;font-size:13px'>" + android.text.Html.escapeHtml(why) + "</p>"
            + "<p><button onclick='CBAndroid.retry()' style='font-size:17px;padding:12px 22px;border-radius:12px;border:0;background:#D97757;color:#fff'>Tentar de novo</button>"
            + "&nbsp;<button onclick='CBAndroid.settings()' style='font-size:17px;padding:12px 22px;border-radius:12px;border:1px solid #555;background:#2f2f2f;color:#fff'>Configurar</button></p></body></html>";
        loadedLink = null;
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
        // tenta de novo sozinho (o Tailscale costuma levar alguns segundos para voltar depois de trocar de rede)
        offlineTries++;
        long wait = Math.min(15000, 2000L * offlineTries);
        h.removeCallbacks(autoRetry);
        h.postDelayed(autoRetry, wait);
    }
    private int offlineTries = 0;
    private final Runnable autoRetry = () -> { if (loadedLink == null && !isFinishing() && !isDestroyed()) load(new Intent()); };

    private void js(String code) { if (web != null) web.evaluateJavascript(code, null); }
    private void toPage(String type, String key, String value) {
        try {
            JSONObject o = new JSONObject().put("type", type);
            if (key != null) o.put(key, value == null ? "" : value);
            js("window.__cbNative&&__cbNative(" + o + ")");
        } catch (Exception ignored) {}
    }

    // ---------- ditado (reconhecimento de voz do Android) ----------
    private void startSpeech() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 7);
            toPage("error", "message", "Permita o microfone e toque em falar de novo.");
            return;
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) { toPage("error", "message", "Este celular não tem reconhecimento de voz. Instale o app Google."); return; }
        pauseWake();
        stopSpeech();
        sr = SpeechRecognizer.createSpeechRecognizer(this);
        final String[] lastPartial = {""};
        final boolean[] finished = {false};
        sr.setRecognitionListener(new RecognitionListener() {
            // Alguns celulares mostram o texto enquanto a pessoa fala, mas no fim devolvem vazio ou "nada reconhecido":
            // nesse caso vale o ultimo texto parcial que ja apareceu na tela.
            @Override public void onResults(Bundle r) {
                if (finished[0]) return; finished[0] = true;
                ArrayList<String> l = r.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                String t = l != null && !l.isEmpty() && l.get(0) != null ? l.get(0).trim() : "";
                if (t.isEmpty()) t = lastPartial[0];
                destroySr();
                // "música": toca direto no celular, sem mandar para o computador
                if (WakeService.ehPedidoMusica(t) && WakeService.tocarMusica(ChatActivity.this)) toPage("final", "text", "");
                else toPage("final", "text", t);
                fimDitado();
            }
            @Override public void onPartialResults(Bundle r) {
                ArrayList<String> l = r.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                if (l != null && !l.isEmpty() && l.get(0) != null && !l.get(0).trim().isEmpty()) { lastPartial[0] = l.get(0).trim(); toPage("partial", "text", lastPartial[0]); }
            }
            @Override public void onError(int e) {
                if (finished[0]) return; finished[0] = true;
                destroySr();
                if (WakeService.ehPedidoMusica(lastPartial[0]) && WakeService.tocarMusica(ChatActivity.this)) toPage("final", "text", "");
                else if (!lastPartial[0].isEmpty()) toPage("final", "text", lastPartial[0]);
                else if (e == SpeechRecognizer.ERROR_NO_MATCH || e == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) toPage("final", "text", "");
                else toPage("error", "message", "Erro no ditado (código " + e + "). Tente de novo.");
                fimDitado();
            }
            @Override public void onReadyForSpeech(Bundle p) { toPage("listening", null, null); }
            @Override public void onBeginningOfSpeech() {}
            @Override public void onRmsChanged(float v) {}
            @Override public void onBufferReceived(byte[] b) {}
            @Override public void onEndOfSpeech() {}
            @Override public void onEvent(int t, Bundle p) {}
        });
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pt-BR");
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 3000);
        i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 3000);
        try { sr.startListening(i); } catch (Exception e) { destroySr(); toPage("error", "message", "Não consegui ligar o microfone."); fimDitado(); }
    }
    private void stopSpeech() { if (sr != null) try { sr.stopListening(); } catch (Exception ignored) {} }
    private void destroySr() { if (sr != null) { try { sr.destroy(); } catch (Exception ignored) {} sr = null; } }

    // ---------- leitura em voz alta ----------
    private void speak(String text) {
        if (tts == null) {
            tts = new TextToSpeech(this, st -> {
                ttsOk = st == TextToSpeech.SUCCESS;
                if (ttsOk) { tts.setLanguage(new Locale("pt", "BR")); speak(text); } else toPage("speak_done", null, null);
            });
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) {}
                @Override public void onDone(String id) { if ("fim".equals(id)) h.post(() -> toPage("speak_done", null, null)); }
                @Override public void onError(String id) { h.post(() -> toPage("speak_done", null, null)); }
            });
            return;
        }
        if (!ttsOk) { toPage("speak_done", null, null); return; }
        tts.stop();
        String[] parts = (text == null ? "" : text).split("(?<=[.!?\\n])");
        int n = 0;
        for (int k = 0; k < parts.length; k++) {
            String p = parts[k].trim();
            if (p.isEmpty() && k < parts.length - 1) continue;
            tts.speak(p, TextToSpeech.QUEUE_ADD, null, k == parts.length - 1 ? "fim" : "p" + k); n++;
        }
        if (n == 0) toPage("speak_done", null, null);
    }

    // ---------- escuta do "Ok Claudio": ligada tambem com o app na tela; so pausa durante o ditado ----------
    /** Terminou o ditado: volta a esperar o "Ok Claudio" (com o app fora da tela o onPause ja religou). */
    private void fimDitado() { if (emFrente == this) resumeWake(); }
    /** "Ok Claudio" dito com o app aberto: abre o microfone na conversa atual, como um toque no botao. */
    void ouvirPorOkClaudio() {
        if (!pageReady || web == null) { // computador desligado: ouve pelo proprio celular (para a "música" funcionar)
            try { startActivity(new Intent(this, ListenActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception e) { resumeWake(); }
            return;
        }
        web.evaluateJavascript("(function(){try{if(!state.recording){toggleMic();return 'ok'}return 'ja'}catch(e){return 'erro'}})()",
            (r) -> { if (r == null || !r.contains("ok")) resumeWake(); });
    }
    private void pauseWake() { if (WakeService.running) startService(new Intent(this, WakeService.class).setAction(WakeService.ACTION_PAUSE)); }
    private void resumeWake() {
        if (WakeService.running) startService(new Intent(this, WakeService.class).setAction(WakeService.ACTION_RESUME));
        // a escuta tinha caido: religa agora, enquanto o app ainda esta na tela (o Android permite o microfone)
        else if (Config.enabled(this)) try { startForegroundService(new Intent(this, WakeService.class)); } catch (Exception ignored) {}
        Watchdog.schedule(this, Watchdog.INTERVAL);
    }

    @Override protected void onResume() { super.onResume(); emFrente = this; if (sr == null) resumeWake();if (loadedLink == null && web != null) { offlineTries = 0; h.removeCallbacks(autoRetry); h.postDelayed(autoRetry, 500); } }
    @Override protected void onPause() { if (emFrente == this) emFrente = null; destroySr(); resumeWake(); super.onPause(); }
    @Override protected void onStop() {
        super.onStop();
        if (screenLock != null && screenLock.isHeld()) screenLock.release();
        setShowWhenLocked(false); setTurnScreenOn(false);
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }
    @Override public void onBackPressed() { if (web != null && web.canGoBack()) web.goBack(); else moveTaskToBack(true); }
    @Override protected void onDestroy() {
        destroySr();
        if (tts != null) { tts.shutdown(); tts = null; }
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }

    /** Ponte chamada pela pagina (webhost.js). Roda fora da linha principal: tudo e repassado para ela. */
    class Bridge {
        @JavascriptInterface public void startSpeech() { h.post(ChatActivity.this::startSpeech); }
        @JavascriptInterface public void stopSpeech() { h.post(ChatActivity.this::stopSpeech); }
        @JavascriptInterface public void speak(String t) { h.post(() -> ChatActivity.this.speak(t)); }
        @JavascriptInterface public void stopSpeaking() { h.post(() -> { if (tts != null) tts.stop(); }); }
        @JavascriptInterface public void falando(String t) { WakeService.setFalando(t); }
        @JavascriptInterface public void retry() { h.post(() -> load(new Intent())); }
        @JavascriptInterface public void settings() { h.post(() -> startActivity(new Intent(ChatActivity.this, MainActivity.class))); }
        @JavascriptInterface public String version() { return BuildConfig.VERSION_NAME; }
    }

    @Override public void onRequestPermissionsResult(int r, String[] p, int[] g) {}
}
