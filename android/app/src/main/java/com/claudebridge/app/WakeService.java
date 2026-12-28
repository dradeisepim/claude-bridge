package com.claudebridge.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;
import org.vosk.android.RecognitionListener;
import org.vosk.android.SpeechService;
import org.vosk.android.StorageService;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * Fica ouvindo "Ok Claudio" / "Oi Claudio" / "Ola Claudio" o tempo todo, DENTRO do celular (Vosk, sem internet,
 * sem Google). Nenhum audio sai do aparelho enquanto espera a frase. Ao ouvir, abre a tela de pedido (ListenActivity).
 */
public class WakeService extends Service implements RecognitionListener {
    static final String TAG = "ClaudeWake";
    static final String ACTION_STOP = "stop", ACTION_RESUME = "resume", ACTION_PAUSE = "pause";
    static final String CHANNEL = "escuta";
    static volatile boolean running = false;
    static volatile String status = "Desligado";
    static volatile String lastHeard = "";

    // palavras que o modelo conhece; as "comuns" absorvem a fala do dia a dia e evitam ativacoes falsas
    static final String[] WAKE1 = {"ok", "oi", "olá"};
    static final String[] WAKE2 = {"cláudio", "cláudia"};
    static final String DECOY = "a o e é de do da que um uma para não sim por mais mas foi ao ele ela eu você tudo bem bom boa dia noite tarde está tá isso esse essa aqui ali lá agora depois antes hoje amanhã ontem obrigado obrigada entendi certo pode deixar faço fazer vou vai vamos olha olhe ou chegou cedo quero preciso pronto então também muito pouco nada gente porque mercado pão ótimo bonito";
    static final double MIN_CONF = 0.5;
    // comando offline "tocar música" ou "Ok Cláudio, música": abre a PLAYLIST BOA no app Minha Música (com.daniel.musica), no aleatorio
    static final String[] TOCAR = {"toca", "tocar", "toque", "toco"};
    static final String[] MUSICA = {"música", "músicas", "playlist"};
    static final String MUSIC_PKG = "com.daniel.musica", MUSIC_PLAYLIST = "PLAYLIST BOA";

    private Model model;
    private SpeechService speech;
    private PowerManager.WakeLock wakeLock;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Set<String> w1 = new HashSet<>(Arrays.asList(WAKE1)), w2 = new HashSet<>(Arrays.asList(WAKE2));
    private final Set<String> wTocar = new HashSet<>(Arrays.asList(TOCAR)), wMusica = new HashSet<>(Arrays.asList(MUSICA));
    /** "Ok Cláudio" ouvido no parcial: espera um pouco para ver se vem "tocar música" antes de abrir a tela de pedido. */
    private final Runnable pendingWake = () -> { wakePendente = false; onWake(); };
    private boolean wakePendente = false;
    private long musicaEm = 0;
    private final Runnable autoResume = this::resume;
    private boolean startFailed = false;

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        NotificationManager nm = getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Escuta do “Ok Cláudio”", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String a = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(a)) { Config.setEnabled(this, false); stopSelf(); return START_NOT_STICKY; }
        if (ACTION_RESUME.equals(a)) { resume(); return START_STICKY; }
        if (ACTION_PAUSE.equals(a)) { pause(); return START_STICKY; }
        Notification n = notification("Carregando o reconhecimento de voz…");
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE);
            else startForeground(1, n);
        } catch (Exception e) {
            // Android 14: o microfone nao pode ser ligado em segundo plano. Em vez de travar, pede um toque.
            Log.w(TAG, "nao deu para ligar a escuta em segundo plano: " + e.getMessage());
            notifyTapToResume(this);
            startFailed = true; // nao tenta de novo em segundos (evita ficar piscando); o vigia tenta em alguns minutos
            stopSelf();
            return START_NOT_STICKY;
        }
        getSystemService(NotificationManager.class).cancel(2);
        running = true;
        Watchdog.schedule(this, Watchdog.INTERVAL);
        if (wakeLock == null) {
            wakeLock = ((PowerManager) getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "claudebridge:escuta");
            wakeLock.acquire();
        }
        if (model == null) loadModel(); else startListening();
        return START_STICKY;
    }

    private void loadModel() {
        status = "Preparando o reconhecimento de voz (só na primeira vez)…";
        StorageService.unpack(this, "model-pt", "model",
            (m) -> { model = m; startListening(); },
            (e) -> { Log.e(TAG, "modelo", e); status = "Erro ao carregar o modelo de voz: " + e.getMessage(); update(status); });
    }

    private void startListening() {
        try {
            if (speech != null) { SpeechService s = speech; speech = null; s.stop(); s.shutdown(); }
            JSONArray g = new JSONArray();
            Set<String> all = new HashSet<>(Arrays.asList(DECOY.split(" ")));
            all.addAll(w1); all.addAll(w2); all.addAll(wTocar); all.addAll(wMusica);
            for (String w : all) g.put(w);
            g.put("[unk]");
            Recognizer rec = new Recognizer(model, 16000.0f, g.toString());
            rec.setWords(true);
            speech = new SpeechService(rec, 16000.0f);
            speech.startListening(this);
            waking = false;
            lastW1End = -100; // novo reconhecedor: o tempo do audio recomeca do zero
            status = "Ouvindo “Ok Cláudio”";
            update("Diga “Ok Cláudio” ou “Oi Cláudio”");
        } catch (Exception e) {
            Log.e(TAG, "escuta", e);
            status = "Erro no microfone: " + e.getMessage();
            update(status);
            main.postDelayed(this::startListening, 10000);
        }
    }

    /** Fim (em segundos do audio) do ultimo "ok/oi/olá" que fechou uma fala — para aceitar "Ok… Cláudio" com pausa curta. */
    private double lastW1End = -100;

    /**
     * Regra (testada no Moto g05): "cláudio/cláudia" com confianca >= 0.5 LOGO APOS "ok/oi/olá" — na mesma fala,
     * ou no inicio da fala seguinte se a anterior terminou em "ok/oi/olá" ha menos de 2 s.
     * O nome solto ("o Cláudio disse…") nao ativa.
     */
    boolean isWake(String hyp) {
        try {
            JSONObject o = new JSONObject(hyp);
            lastHeard = o.optString("text", "");
            JSONArray r = o.optJSONArray("result");
            if (r == null || r.length() == 0) return false;
            double prevW1End = lastW1End;
            JSONObject lastWord = r.getJSONObject(r.length() - 1);
            lastW1End = w1.contains(lastWord.optString("word")) ? lastWord.optDouble("end", -100) : -100;
            for (int i = 0; i < r.length(); i++) {
                JSONObject w = r.getJSONObject(i);
                if (!w2.contains(w.optString("word")) || w.optDouble("conf", 0) < MIN_CONF) continue;
                if (i == 0) { if (w.optDouble("start", 0) - prevW1End < 1.5 || okRecente()) return true; continue; }
                if (w1.contains(r.getJSONObject(i - 1).optString("word"))) return true;
            }
        } catch (Exception ignored) {}
        return false;
    }

    private String lastPartialLog = "";
    /** Quando um parcial terminou em "ok/oi/olá" (relogio do celular). */
    private long okVistoEm = 0;
    private boolean okRecente() { return System.currentTimeMillis() - okVistoEm < 2500; }
    /**
     * Comando de musica: "Ok Cláudio, música" (nome e, logo depois, "música") ou só "tocar música"
     * (fala curta, para nao disparar no meio de uma conversa).
     */
    boolean isMusica(String[] p) {
        for (int i = 0; i < p.length; i++) {
            if (!wMusica.contains(p[i])) continue;
            for (int j = Math.max(0, i - 3); j < i; j++) if (w2.contains(p[j])) return true;
            if (p.length <= 4 && ((i >= 1 && wTocar.contains(p[i - 1])) || (i >= 2 && wTocar.contains(p[i - 2])))) return true;
        }
        return false;
    }
    private String[] palavras(String hyp, String campo) {
        try { return new JSONObject(hyp).optString(campo, "").trim().split("\\s+"); } catch (Exception e) { return new String[0]; }
    }
    /** Toca a PLAYLIST BOA no aleatorio, sem internet e sem abrir a tela de pedido. */
    private void onMusica() {
        if (System.currentTimeMillis() - musicaEm < 6000) return; // a mesma fala chega no parcial e no resultado
        if (ehVozDoClaude()) return;
        musicaEm = System.currentTimeMillis();
        main.removeCallbacks(pendingWake); wakePendente = false;
        Log.i(TAG, "comando: tocar musica");
        if (tocarMusica(this)) lastHeard = "Tocando a " + MUSIC_PLAYLIST;
        else update("Não consegui abrir o app Minha Música");
        // continua ouvindo o "Ok Cláudio" normalmente (o reconhecedor nao foi parado)
    }
    /** Abre o Minha Musica tocando a PLAYLIST BOA no aleatorio — direto no celular, sem computador e sem internet. */
    static boolean tocarMusica(Context c) {
        Intent i = new Intent(Intent.ACTION_MAIN).setClassName(MUSIC_PKG, MUSIC_PKG + ".MainActivity")
            .putExtra("playlist", MUSIC_PLAYLIST).putExtra("shuffle", true)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { c.startActivity(i); Log.i(TAG, "tocando a " + MUSIC_PLAYLIST); return true; }
        catch (Exception e) { Log.e(TAG, "abrir Minha Musica", e); return false; }
    }
    /**
     * O texto ditado (depois do "Ok Cláudio") e um pedido de musica? Ex.: "música", "Ok Cláudio música",
     * "tocar música", "música offline". Fala curta (ate 4 palavras alem do nome), para nao pegar conversa normal.
     */
    static boolean ehPedidoMusica(String t) {
        if (t == null) return false;
        String s = t.toLowerCase(new java.util.Locale("pt", "BR")).replaceAll("[^\\p{L}\\s]", " ").trim();
        if (s.isEmpty()) return false;
        int resto = 0; boolean musica = false;
        for (String w : s.split("\\s+")) {
            if (w.matches("ok|oi|olá|ola|cláudio|claudio|claude|cláudia|claudia")) continue;
            resto++;
            if (w.matches("m[uú]sicas?|playlist|pleilist")) musica = true;
        }
        return musica && resto <= 4;
    }
    private void agendarWake() {
        if (waking || wakePendente) return;
        wakePendente = true;
        main.postDelayed(pendingWake, 1800); // da tempo de ouvir o "música" logo depois do "Ok Cláudio"
    }

    @Override public void onResult(String hyp) { Log.i(TAG, "result " + hyp.replaceAll("\\s+", " ")); tratarFinal(hyp); }
    @Override public void onFinalResult(String hyp) { Log.i(TAG, "final " + hyp.replaceAll("\\s+", " ")); tratarFinal(hyp); }
    private void tratarFinal(String hyp) {
        if (waking) return;
        if (isMusica(palavras(hyp, "text"))) { main.post(this::onMusica); return; }
        if (System.currentTimeMillis() - musicaEm < 6000) return;
        if (isWake(hyp)) main.post(() -> { main.removeCallbacks(pendingWake); wakePendente = false; onWake(); });
    }
    @Override public void onPartialResult(String hyp) {
        if (hyp.equals(lastPartialLog)) return;
        lastPartialLog = hyp;
        Log.i(TAG, "partial " + hyp.replaceAll("\\s+", " "));
        // reage ja no meio da fala, mas so com o par completo ("ok/oi/olá" + "cláudio/cláudia") colado
        try {
            String[] p = palavras(hyp, "partial");
            if (isMusica(p) && !waking) { main.post(this::onMusica); return; }
            if (System.currentTimeMillis() - musicaEm < 6000) return;
            for (int i = 1; i < p.length; i++)
                if (w1.contains(p[i - 1]) && w2.contains(p[i]) && !waking) { main.post(this::agendarWake); return; }
            // o Vosk as vezes troca o parcial "ok" por "claudio" (apaga o "ok"): vale se o "ok" foi ouvido ha pouco
            if (p.length > 0 && w2.contains(p[0]) && okRecente() && !waking) { main.post(this::agendarWake); return; }
            if (p.length > 0 && w1.contains(p[p.length - 1])) okVistoEm = System.currentTimeMillis();
        } catch (Exception ignored) {}
    }
    @Override public void onError(Exception e) { Log.e(TAG, "erro", e); status = "Erro: " + e.getMessage(); main.postDelayed(this::startListening, 5000); }
    @Override public void onTimeout() { startListening(); }

    // ---- filtro de voz: o proprio Claude falando (pelo alto-falante) nao pode ativar o "Ok Claudio" ----
    private static volatile String falando = "";
    private static volatile long falandoAte = 0;
    static String semAcento(String s) {
        return java.text.Normalizer.normalize(s == null ? "" : s.toLowerCase(), java.text.Normalizer.Form.NFD).replaceAll("\\p{M}", "");
    }
    /** A pagina avisa o texto que o Claude esta lendo em voz alta ("" = terminou). */
    static void setFalando(String texto) {
        falando = semAcento(texto);
        falandoAte = falando.isEmpty() ? 0 : System.currentTimeMillis() + 8000 + falando.length() * 90L;
    }
    /** O que foi ouvido estava no texto que o Claude esta falando? Entao e a voz dele, nao a do usuario. */
    static boolean ehVozDoClaude() {
        if (System.currentTimeMillis() > falandoAte) return false;
        return falando.matches("(?s).*\\bclaudi[oa]\\b.*");
    }

    private boolean waking = false;
    private void onWake() {
        if (waking) return;
        if (ehVozDoClaude()) { Log.i(TAG, "ignorado: era a voz do proprio Claude"); lastHeard = "(ignorei: era a voz do próprio Claude)"; return; }
        waking = true;
        SpeechService s = speech; speech = null;
        if (s != null) { s.stop(); s.shutdown(); } // solta o microfone para a tela de pedido
        status = "Ativado! Pode falar…";
        ChatActivity chat = ChatActivity.emFrente;
        if (chat != null) { // o Claude Bridge ja esta na tela: abre o microfone ali mesmo, sem trocar de tela
            Log.i(TAG, "Ok Claudio com o app aberto: abrindo o microfone na conversa");
            main.removeCallbacks(autoResume);
            main.postDelayed(chat::ouvirPorOkClaudio, 300); // tempo para o Vosk soltar o microfone
            main.postDelayed(autoResume, 60000); // seguranca: volta a ouvir mesmo se algo falhar
            return;
        }
        Intent i = new Intent(this, ListenActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        try { startActivity(i); }
        catch (Exception e) { Log.e(TAG, "abrir tela", e); update("Toque aqui: falta permitir “Aparecer sobre outros apps”"); }
        main.removeCallbacks(autoResume);
        main.postDelayed(autoResume, 60000); // seguranca: volta a ouvir mesmo se algo falhar
    }

    /** O app esta aberto na tela: solta o microfone (para o ditado) e para de esperar a frase. */
    private void pause() {
        main.removeCallbacks(autoResume);
        main.removeCallbacksAndMessages(null);
        waking = true;
        SpeechService s = speech; speech = null;
        if (s != null) { s.stop(); s.shutdown(); }
        status = "Pausado enquanto você fala com o Claude";
        update(status);
        main.postDelayed(autoResume, 30 * 60000); // seguranca: volta sozinho depois de 30 min
    }

    private void resume() {
        main.removeCallbacksAndMessages(null);
        if (model != null) main.postDelayed(this::startListening, 1500); // espera o outro reconhecimento soltar o microfone
    }

    private Notification notification(String text) {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        // sem botao "Desligar" aqui: a escuta fica sempre ligada (desliga-se so nas Configuracoes do app)
        return new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Claude Bridge está ouvindo")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .build();
    }
    /** Aviso "Toque para voltar a ouvir" (quando o Android nao deixa religar sozinho). */
    static void notifyTapToResume(Context c) {
        try {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Escuta do “Ok Cláudio”", NotificationManager.IMPORTANCE_LOW));
            PendingIntent pi = PendingIntent.getActivity(c, 3, new Intent(c, StartActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE);
            nm.notify(2, new Notification.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("Ok Cláudio desligado")
                .setContentText("Toque aqui para voltar a ouvir")
                .setContentIntent(pi).setAutoCancel(true).build());
        } catch (Exception ignored) {}
    }

    private void update(String text) { getSystemService(NotificationManager.class).notify(1, notification(text)); }

    /** O app foi fechado na lista de recentes: se o Android derrubar a escuta junto, o vigia religa. */
    @Override public void onTaskRemoved(Intent rootIntent) {
        if (Config.enabled(this)) Watchdog.schedule(this, 5000);
        super.onTaskRemoved(rootIntent);
    }

    @Override public void onDestroy() {
        running = false; status = "Desligado";
        // derrubada sem o usuario desligar: volta logo (ou em alguns minutos, se o Android acabou de bloquear)
        if (Config.enabled(this)) Watchdog.schedule(this, startFailed ? Watchdog.INTERVAL : 10000);
        startFailed = false;
        main.removeCallbacksAndMessages(null);
        if (speech != null) { speech.stop(); speech.shutdown(); speech = null; }
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }
}
