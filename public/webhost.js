'use strict';
// Claude Bridge (versao web): imita a ponte "chrome.webview" do aplicativo Windows usando WebSocket,
// para que a mesma interface (app.js) funcione no navegador do computador e no celular.
(function () {
  const listeners = [];
  const emit = (data) => { for (const fn of listeners) try { fn({ data }); } catch (e) { console.error(e); } };
  const reply = (rid, result, error) => emit({ type: 'reply', rid, result, error });

  // ---- codigo de acesso ----
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.get('t')) localStorage.setItem('cb_token', hash.get('t'));
  const quick = { texto: hash.get('texto') || hash.get('q'), voz: hash.get('voz') === '1', novo: hash.get('novo') === '1', abrir: hash.get('abrir') };
  // aberto como aplicativo (icone, "Ok Google, abrir Claude Bridge"): ja comeca ouvindo, se a opcao estiver ligada
  if (hash.get('app') === '1' && localStorage.getItem('cb_ouvir_ao_abrir') !== '0') quick.voz = true;
  let autoVoice = quick.voz;
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  let token = localStorage.getItem('cb_token') || '';

  function askToken(msg) {
    if (document.getElementById('cbLogin')) return;
    const d = document.createElement('div');
    d.id = 'cbLogin'; d.className = 'modal';
    d.innerHTML = `<div class="modal-card" style="max-width:420px">
      <h2>Conectar ao seu computador</h2>
      <p class="muted small">${msg || 'Cole o código de acesso (ou o link inteiro) mostrado no Claude Bridge do computador, em <b>Instalador → Celular</b>.'}</p>
      <label>Código ou link de acesso<input id="cbTok" type="text" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <div class="modal-actions"><span style="flex:1"></span><button id="cbTokOk" class="btn">Conectar</button></div></div>`;
    document.body.appendChild(d);
    const ok = () => {
      let v = document.getElementById('cbTok').value.trim();
      const m = v.match(/[#&]t=([\w-]+)/); if (m) v = m[1];
      if (!v) return;
      token = v; localStorage.setItem('cb_token', v); d.remove(); everOpen = false; connect();
    };
    document.getElementById('cbTokOk').onclick = ok;
    document.getElementById('cbTok').onkeydown = (e) => { if (e.key === 'Enter') ok(); };
  }

  // ---- WebSocket ----
  let ws = null, everOpen = false, outbox = [], retry = 0, fails = 0;
  function connect() {
    if (!token) { askToken(); return; }
    emit({ type: 'conn', state: 'conectando', detail: 'Ligando ao computador…' });
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/ws?t=${encodeURIComponent(token)}`);
    let opened = false;
    ws.onopen = () => { opened = true; everOpen = true; retry = 0; fails = 0; for (const s of outbox.splice(0)) ws.send(s); };
    ws.onmessage = (e) => { try { emit(JSON.parse(e.data)); } catch (err) { console.error(err); } };
    ws.onclose = () => {
      ws = null;
      if (!opened) {
        fails++;
        if (!everOpen && fails >= 2) { askToken('Não consegui entrar. O código pode estar errado ou o computador está desligado/sem o Claude Bridge aberto. Confira e tente de novo.'); return; }
      } else emit({ type: 'conn', state: 'desconectado', detail: 'A conexão com o computador caiu. Tentando de novo…' });
      setTimeout(connect, Math.min(15000, 1000 * 2 ** retry++));
    };
  }
  function toServer(obj) { const s = JSON.stringify(obj); if (ws && ws.readyState === 1) ws.send(s); else outbox.push(s); }

  // ---- voz dentro do app Android (ponte CBAndroid: reconhecimento e voz do proprio celular) ----
  const NATIVE = window.CBAndroid || null;
  let nativeListening = false;
  window.__cbNative = (e) => {
    const inp = document.getElementById('input');
    if (e.type === 'listening') { nativeListening = true; if (inp) inp.placeholder = 'Ouvindo… pode falar'; emit({ type: 'speech_level', level: 10, speaking: false }); }
    else if (e.type === 'partial') { emit({ type: 'speech_level', level: 60, speaking: true }); if (inp) inp.placeholder = e.text || 'Ouvindo…'; }
    else if (e.type === 'final') { nativeListening = false; emit({ type: 'speech_final', text: (e.text || '').trim() }); }
    else if (e.type === 'error') { nativeListening = false; emit({ type: 'speech_error', message: e.message || 'Erro no ditado.' }); }
    else if (e.type === 'speak_done') emit({ type: 'speak_done' });
  };

  // ---- voz (no proprio navegador) ----
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, finalText = '', lastInterim = '', stopping = false, quietTimer = null;
  // junta dois trechos sem repetir: o Chrome do Android as vezes devolve o texto inteiro de novo em cada trecho
  function mergeSpeech(acc, t) {
    acc = (acc || '').trim(); t = (t || '').trim();
    if (!t) return acc; if (!acc) return t;
    const a = acc.toLowerCase(), b = t.toLowerCase();
    if (b.startsWith(a)) return t;      // trecho novo ja contem tudo o que veio antes
    if (a.endsWith(b) || a.includes(b)) return acc; // trecho repetido
    return acc + ' ' + t;
  }
  // texto de TODOS os trechos da sessao atual (nao so a partir de resultIndex: no Android trechos antigos sumiam)
  function sessionText(results) {
    let s = '';
    for (let i = 0; i < results.length; i++) s = mergeSpeech(s, results[i][0].transcript);
    return s;
  }
  function speechStart() {
    if (NATIVE) { NATIVE.startSpeech(); return; }
    if (!SR) { emit({ type: 'speech_error', message: 'Este navegador não faz ditado. Use o microfone do teclado do celular (ao lado da barra de espaço) ou o Chrome/Safari.' }); return; }
    finalText = ''; lastInterim = ''; stopping = false;
    startRecSession(10000); // 10 s para comecar a falar
  }
  // finalText = o que ja foi ouvido em sessoes anteriores; lastInterim = o que a sessao atual ouviu ate agora.
  // O Chrome do celular encerra a escuta sozinho nas pausas: nesse caso religamos e continuamos somando,
  // e so termina depois de 2,5 s sem palavra nova (ou quando o usuario toca para parar).
  function startRecSession(firstWait) {
    const r = new SR(); r.lang = 'pt-BR'; r.interimResults = true; r.continuous = true; r.maxAlternatives = 1;
    rec = r; lastInterim = '';
    const finish = () => { stopping = true; try { r.stop(); } catch {} };
    const armQuiet = (ms) => { clearTimeout(quietTimer); quietTimer = setTimeout(finish, ms); };
    armQuiet(firstWait || 2500);
    r.onresult = (e) => {
      if (rec !== r) return;
      armQuiet(2500);
      lastInterim = sessionText(e.results);
      emit({ type: 'speech_level', level: 60, speaking: true });
      const inp = document.getElementById('input'); if (inp) inp.placeholder = mergeSpeech(finalText, lastInterim) || 'Ouvindo…';
    };
    r.onerror = (e) => {
      if (rec !== r) return;
      if (e.error === 'no-speech' && !stopping && (finalText || lastInterim)) return; // pausa no meio da fala: o onend religa
      clearTimeout(quietTimer);
      if (autoVoice && (e.error === 'not-allowed' || e.error === 'service-not-allowed')) {
        // o navegador exige um toque antes de ligar o microfone: oferece o botao
        autoVoice = false; rec = null;
        emit({ type: 'speech_error', message: 'Toque em “Falar” para começar.' });
        setTimeout(() => { try { toast('Toque para falar com o Claude', false, { label: '🎙️ Falar', fn: () => toggleMic() }); } catch {} }, 50);
        return;
      }
      autoVoice = false;
      const heardSoFar = mergeSpeech(finalText, lastInterim);
      if (heardSoFar && e.error !== 'not-allowed' && e.error !== 'service-not-allowed') { rec = null; emit({ type: 'speech_final', text: heardSoFar }); return; } // ja ouviu algo: manda
      const msg = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'O navegador bloqueou o microfone. Permita o microfone para este site nas configurações.' : e.error === 'no-speech' ? 'Não captei sua voz. Tente de novo mais perto do microfone.' : 'Erro no ditado: ' + e.error;
      rec = null; emit({ type: 'speech_error', message: msg });
    };
    r.onstart = () => { autoVoice = false; };
    r.onend = () => {
      if (rec !== r) return;
      finalText = mergeSpeech(finalText, lastInterim); lastInterim = '';
      if (!stopping) { // o celular encerrou sozinho numa pausa: continua ouvindo e somando
        try { startRecSession(2500); return; } catch {}
      }
      clearTimeout(quietTimer); rec = null;
      emit({ type: 'speech_final', text: finalText });
    };
    try { r.start(); } catch (e) { clearTimeout(quietTimer); rec = null; emit({ type: 'speech_error', message: 'Não consegui ligar o microfone: ' + e.message }); }
  }
  function speechStop() { if (NATIVE) { NATIVE.stopSpeech(); return; } stopping = true; if (rec) try { rec.stop(); } catch {} }
  // ---- voz humana (neural, gerada no computador); nunca cai na voz robotica (so se o usuario escolher) ----
  // Um UNICO tocador, "destravado" no primeiro toque na tela: o Safari do iPhone (e o Chrome) so deixam tocar som
  // depois de um toque, e a resposta chega bem depois. Reusando o mesmo tocador, ele continua liberado.
  let speakGen = 0, player = null;
  const voz = new Audio(); voz.preload = 'auto'; voz.setAttribute('playsinline', '');
  let destravado = false;
  function destrava() {
    if (destravado) return; destravado = true;
    try { // 0,1 s de silencio (WAV gerado aqui mesmo) so para liberar o tocador
      const n = 1600, b = new ArrayBuffer(44 + n * 2), d = new DataView(b), w = (o, s) => { for (let i = 0; i < s.length; i++) d.setUint8(o + i, s.charCodeAt(i)); };
      w(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true);
      d.setUint32(24, 16000, true); d.setUint32(28, 32000, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); w(36, 'data'); d.setUint32(40, n * 2, true);
      if (!voz.src) { voz.src = URL.createObjectURL(new Blob([b], { type: 'audio/wav' })); voz.play().catch(() => { destravado = false; }); }
    } catch { destravado = false; }
  }
  for (const ev of ['pointerdown', 'touchend', 'keydown']) window.addEventListener(ev, destrava, { capture: true, passive: true });
  // avisa o "Ok Claudio" do app Android o que esta sendo falado (filtro: a propria voz nao ativa a escuta)
  const avisaFalando = (t) => { try { if (NATIVE && NATIVE.falando) NATIVE.falando(String(t || '')); } catch {} };
  function stopNeural() { avisaFalando(''); speakGen++; if (player) { try { player.pause(); } catch {} player = null; } }
  function splitSpeech(text) {
    const out = []; let cur = '';
    for (const s of String(text || '').replace(/\s+/g, ' ').match(/[^.!?;:\n]+[.!?;:\n]*|[.!?;:\n]+/g) || []) {
      if (cur && (cur + s).length > (out.length ? 1200 : 110)) { out.push(cur.trim()); cur = ''; } // 1o pedaco curto: comeca rapido
      cur += s;
    }
    if (cur.trim()) out.push(cur.trim());
    return out.filter((c) => /[\p{L}\p{N}]/u.test(c));
  }
  // o audio chega em fluxo (GET): comeca a tocar antes de ficar pronto
  function ttsUrl(t) {
    const v = localStorage.getItem('cb_voz') || '';
    return 'api/tts?t=' + encodeURIComponent(token) + '&voz=' + encodeURIComponent(v) + '&text=' + encodeURIComponent(t);
  }
  function speak(text) {
    stopNeural(); if (window.speechSynthesis) speechSynthesis.cancel();
    if (localStorage.getItem('cb_voz') === 'aparelho') return deviceSpeak(text);
    const chunks = splitSpeech(text);
    if (!chunks.length) { emit({ type: 'speak_done' }); return; }
    const gen = speakGen;
    avisaFalando(chunks.join(' '));
    const tries = [], warm = [];
    // pede o pedaco seguinte ao servidor antes da hora: quando for tocar, ele ja esta pronto (no cache do servidor)
    const aquece = (i) => { if (i < chunks.length && !warm[i]) { warm[i] = 1; fetch(ttsUrl(chunks[i])).then((r) => r.arrayBuffer()).catch(() => {}); } };
    const fallback = (i, err) => {
      if (gen !== speakGen) return;
      tries[i] = (tries[i] || 0) + 1;
      if (err && err.name === 'NotAllowedError') { player = null; avisaFalando(''); emit({ type: 'speak_done' }); return; } // falta um toque na tela
      if (tries[i] <= 2) { setTimeout(() => playAt(i), 400 * tries[i]); return; }
      playAt(i + 1); // nao deu: pula este pedaco em silencio
    };
    const playAt = (i) => {
      if (gen !== speakGen) return;
      if (i >= chunks.length) { player = null; avisaFalando(''); emit({ type: 'speak_done' }); return; }
      const a = voz; player = a;
      let fim = false;
      a.onended = () => { if (fim || gen !== speakGen) return; fim = true; playAt(i + 1); };
      a.onerror = () => { if (!fim && gen === speakGen) { fim = true; fallback(i); } };
      a.onplaying = () => aquece(i + 1);
      a.src = ttsUrl(chunks[i]) + (tries[i] ? '&r=' + tries[i] : '');
      a.play().catch((e) => { if (!fim && gen === speakGen) { fim = true; fallback(i, e); } });
    };
    playAt(0);
    aquece(1); // a 2a parte ja comeca a ser gerada
  }
  function deviceSpeak(text) {
    if (NATIVE) { NATIVE.speak(String(text || '')); return; }
    if (!window.speechSynthesis) return;
    speechSynthesis.cancel();
    const chunks = String(text || '').match(/[^.!?\n]{1,220}[.!?\n]*|.{1,220}/g) || [];
    const voice = speechSynthesis.getVoices().find((v) => /pt[-_]BR/i.test(v.lang)) || speechSynthesis.getVoices().find((v) => /^pt/i.test(v.lang));
    chunks.forEach((c, i) => {
      const u = new SpeechSynthesisUtterance(c); u.lang = 'pt-BR'; if (voice) u.voice = voice;
      if (i === chunks.length - 1) u.onend = () => emit({ type: 'speak_done' });
      speechSynthesis.speak(u);
    });
    if (!chunks.length) emit({ type: 'speak_done' });
  }
  const bell = new Audio('alerta.wav');

  const local = {
    speechStart: () => (speechStart(), true),
    speechStop: () => (speechStop(), true),
    speak: (m) => (speak(m.text), true),
    stopSpeaking: () => (stopNeural(), NATIVE ? NATIVE.stopSpeaking() : window.speechSynthesis && speechSynthesis.cancel(), true),
    alert: () => { try { bell.currentTime = 0; bell.play().catch(() => {}); } catch {} if (navigator.vibrate) navigator.vibrate(200); return true; },
    openSettings: () => false
  };

  window.chrome = window.chrome || {};
  window.chrome.webview = {
    isWeb: true,
    isAndroidApp: !!NATIVE,
    postMessage(m) {
      if (local[m.cmd]) { const r = local[m.cmd](m); return reply(m.rid, r); }
      toServer(m);
    },
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); }
  };
  window.cbToken = () => token;

  // atalho da Siri / link rapido: #texto=...  (envia numa conversa nova)  ·  #voz=1 (abre ja ouvindo)
  // Pedido rapido: abre uma conversa nova e manda o texto (ou comeca a ouvir). Tambem usado pelo app Android (cbQuick).
  function runQuick(q) {
    if (!q.texto && !q.voz && !q.novo) return;
    const t0 = Date.now();
    const wait = setInterval(() => {
      let ready = false; try { ready = !!(state.init && state.init.ok && state.current); } catch {}
      if (!ready && Date.now() - t0 < 30000) return;
      clearInterval(wait);
      if (!ready) { try { toast('Não consegui ligar ao computador para mandar o pedido. Confira o Tailscale e tente de novo.', true); } catch {} return; }
      newConversation();
      if (q.texto) sendMessage(q.texto);
      else if (q.voz) toggleMic();
    }, 200);
  }
  window.cbQuick = (texto, voz) => runQuick({ texto: texto || null, voz: !!voz });
  window.addEventListener('load', () => {
    connect();
    if (quick.abrir) setTimeout(() => { try { openInstaller(quick.abrir === 'celular' ? 'phone' : 'share'); } catch {} }, 1200);
    runQuick(quick);
  });
  if (!NATIVE && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
