package com.claudebridge.app;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioManager;
import android.media.ToneGenerator;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.util.Log;

import java.util.ArrayList;

/** Tela rapida depois do "Ok Claudio": ouve o pedido e abre o Claude Bridge do computador ja com ele. */
public class ListenActivity extends Activity implements RecognitionListener {
    private SpeechRecognizer sr;
    private TextView title, heard;
    private final Handler h = new Handler(Looper.getMainLooper());
    private boolean done = false, openedChat = false;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        setShowWhenLocked(true);
        setTurnScreenOn(true);
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); // tela de bloqueio apaga em 10 s sem toque
        KeyguardManager km = getSystemService(KeyguardManager.class);
        if (km != null) km.requestDismissKeyguard(this, null);

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);
        int p = dp(24);
        box.setPadding(p, p, p, p);
        GradientDrawable bg = new GradientDrawable(); bg.setColor(0xFF2A2A2A); bg.setCornerRadius(dp(20));
        box.setBackground(bg);
        TextView logo = new TextView(this); logo.setText("✳"); logo.setTextSize(44); logo.setTextColor(0xFFD97757); logo.setGravity(Gravity.CENTER);
        title = new TextView(this); title.setText("Um instante…"); title.setTextSize(22); title.setTextColor(Color.WHITE); title.setGravity(Gravity.CENTER);
        heard = new TextView(this); heard.setText("Diga o que você quer programar"); heard.setTextSize(16); heard.setTextColor(0xFFB0B0B0); heard.setGravity(Gravity.CENTER);
        heard.setPadding(0, dp(12), 0, dp(16));
        Button cancel = new Button(this); cancel.setText("Cancelar"); cancel.setOnClickListener(v -> finishAndResume());
        box.addView(logo); box.addView(title); box.addView(heard); box.addView(cancel);
        setContentView(box);
        setFinishOnTouchOutside(false);

        if (!Config.valid(Config.link(this))) { title.setText("Configure o app primeiro"); heard.setText("Abra o app Claude Bridge e cole o link do computador."); return; }
        // o bipe so toca quando o reconhecimento estiver pronto (onReadyForSpeech): com o celular parado ele leva ~2 s
        h.postDelayed(this::startRecognition, 350);
    }

    private void startRecognition() {
        Log.i("ClaudeListen", "startRecognition");
        if (!SpeechRecognizer.isRecognitionAvailable(this)) { openBridge(null); return; }
        sr = SpeechRecognizer.createSpeechRecognizer(this);
        sr.setRecognitionListener(this);
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pt-BR");
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 3000);
        i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 3000);
        sr.startListening(i);
    }

    /** Abre o Claude Bridge DENTRO do app ja com o pedido; sem pedido, abre ja ouvindo. */
    private void openBridge(String text) {
        if (done) return; done = true;
        if (sr != null) { try { sr.destroy(); } catch (Exception ignored) {} sr = null; }
        Intent i = new Intent(this, ChatActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(ChatActivity.EXTRA_DA_VOZ, true);
        if (text == null || text.isEmpty()) i.putExtra(ChatActivity.EXTRA_VOZ, true); else i.putExtra(ChatActivity.EXTRA_TEXTO, text);
        try { startActivity(i); openedChat = true; finish(); } // a escuta volta quando o app sair da tela
        catch (Exception e) { finishAndResume(); }
    }

    private void finishAndResume() {
        if (sr != null) { try { sr.destroy(); } catch (Exception ignored) {} sr = null; }
        startService(new Intent(this, WakeService.class).setAction(WakeService.ACTION_RESUME));
        finish();
    }

    // Alguns celulares mostram o texto enquanto a pessoa fala, mas no fim devolvem resultado vazio (ou erro
    // "nada reconhecido"). Por isso guardamos o ultimo texto parcial e usamos ele quando o final vier vazio.
    private String lastPartial = "";
    private boolean sending = false;

    private void send(String t) {
        if (sending || done) return;
        // "música": toca direto no celular (sem abrir o Claude Bridge, sem computador, sem internet)
        if (WakeService.ehPedidoMusica(t) && WakeService.tocarMusica(this)) { done = true; finishAndResume(); return; }
        sending = true;
        title.setText("Enviando…"); heard.setText("“" + t + "”");
        h.postDelayed(() -> openBridge(t), 500);
    }

    @Override public void onResults(Bundle r) {
        Log.i("ClaudeListen", "onResults " + r.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION));
        ArrayList<String> l = r.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        String t = l != null && !l.isEmpty() && l.get(0) != null ? l.get(0).trim() : "";
        if (t.isEmpty()) t = lastPartial;
        if (t.isEmpty()) { noSpeech(); return; }
        send(t);
    }
    @Override public void onPartialResults(Bundle r) {
        Log.i("ClaudeListen", "onPartial " + r.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION));
        ArrayList<String> l = r.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (l != null && !l.isEmpty() && l.get(0) != null && !l.get(0).trim().isEmpty()) { lastPartial = l.get(0).trim(); heard.setText(lastPartial); }
    }
    @Override public void onError(int e) {
        Log.i("ClaudeListen", "onError " + e);
        if (done || sending) return;
        if (!lastPartial.isEmpty()) { send(lastPartial); return; } // ouviu algo: manda o que ouviu
        if (e == SpeechRecognizer.ERROR_NO_MATCH || e == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) noSpeech();
        else openBridge(null); // reconhecimento indisponivel: abre o Claude Bridge ja ouvindo
    }
    private int retries = 0;
    private void noSpeech() {
        // o reconhecimento do Google as vezes nao entende nada: tenta de novo uma vez antes de desistir
        if (retries++ < 1) {
            if (sr != null) { try { sr.destroy(); } catch (Exception ignored) {} sr = null; }
            lastPartial = "";
            title.setText("Não entendi. Um instante…"); heard.setText("Fale o seu pedido de novo depois do bipe");
            h.postDelayed(this::startRecognition, 400);
            return;
        }
        title.setText("Não ouvi nada"); heard.setText("Diga “Ok Cláudio” de novo quando quiser."); h.postDelayed(this::finishAndResume, 1500);
    }

    @Override public void onReadyForSpeech(Bundle p) {
        Log.i("ClaudeListen", "pronto para ouvir");
        title.setText(retries > 0 ? "Pode repetir…" : "Pode falar…");
        try { new ToneGenerator(AudioManager.STREAM_NOTIFICATION, 80).startTone(ToneGenerator.TONE_PROP_BEEP2, 180); } catch (Exception ignored) {}
    }
    @Override public void onBeginningOfSpeech() { title.setText("Ouvindo…"); }
    @Override public void onRmsChanged(float v) {}
    @Override public void onBufferReceived(byte[] b) {}
    @Override public void onEndOfSpeech() { title.setText("Entendendo…"); }
    @Override public void onEvent(int t, Bundle p) {}

    @Override protected void onDestroy() {
        h.removeCallbacksAndMessages(null);
        if (sr != null) try { sr.destroy(); } catch (Exception ignored) {}
        // fechada pelo voltar/inicio sem abrir o chat: a escuta do "Ok Claudio" precisa voltar ja
        if (!openedChat) try { startService(new Intent(this, WakeService.class).setAction(WakeService.ACTION_RESUME)); } catch (Exception ignored) {}
        super.onDestroy();
    }
    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
