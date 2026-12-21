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
  let rec = null, finalText = '', lastInterim = '';
  function speechStart() {
    if (NATIVE) { NATIVE.startSpeech(); return; }
    if (!SR) { emit({ type: 'speech_error', message: 'Este navegador não faz ditado. Use o microfone do teclado do celular (ao lado da barra de espaço) ou o Chrome/Safari.' }); return; }
    finalText = ''; lastInterim = '';
    // continuo: nao para na primeira pausa; so termina depois de 3 s sem nenhuma palavra nova
    rec = new SR(); rec.lang = 'pt-BR'; rec.interimResults = true; rec.continuous = true; rec.maxAlternatives = 1;
    let quietTimer = null;
    const armQuiet = () => { clearTimeout(quietTimer); quietTimer = setTimeout(() => { try { rec && rec.stop(); } catch {} }, 3000); };
    armQuiet(); clearTimeout(quietTimer); quietTimer = setTimeout(() => { try { rec && rec.stop(); } catch {} }, 10000); // 10 s para comecar a falar
    rec.onresult = (e) => {
      armQuiet();
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) { if (e.results[i].isFinal) { finalText += (finalText ? ' ' : '') + e.results[i][0].transcript.trim(); lastInterim = ''; } else interim += e.results[i][0].transcript; }
      emit({ type: 'speech_level', level: 60, speaking: true });
      if (interim.trim()) lastInterim = interim.trim();
      const inp = document.getElementById('input'); if (inp) inp.placeholder = (finalText + interim) || 'Ouvindo…';
    };
    rec.onerror = (e) => {
      if (autoVoice && (e.error === 'not-allowed' || e.error === 'service-not-allowed')) {
        // o navegador exige um toque antes de ligar o microfone: oferece o botao
        autoVoice = false; rec = null;
        emit({ type: 'speech_error', message: 'Toque em “Falar” para começar.' });
        setTimeout(() => { try { toast('Toque para falar com o Claude', false, { label: '🎙️ Falar', fn: () => toggleMic() }); } catch {} }, 50);
        return;
      }
      autoVoice = false;
      const heardSoFar = (finalText.trim() + ' ' + lastInterim).trim();
      if (heardSoFar && e.error !== 'not-allowed' && e.error !== 'service-not-allowed') { rec = null; emit({ type: 'speech_final', text: heardSoFar }); return; } // ja ouviu algo: manda
      const msg = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'O navegador bloqueou o microfone. Permita o microfone para este site nas configurações.' : e.error === 'no-speech' ? 'Não captei sua voz. Tente de novo mais perto do microfone.' : 'Erro no ditado: ' + e.error;
      rec = null; emit({ type: 'speech_error', message: msg });
    };
    rec.onstart = () => { autoVoice = false; };
    // alguns celulares encerram sem confirmar o ultimo trecho: entao vale o que ja apareceu na tela
    rec.onend = () => { if (rec) { rec = null; const t = (finalText.trim() + ' ' + lastInterim).trim(); emit({ type: 'speech_final', text: t }); } };
    try { rec.start(); } catch (e) { rec = null; emit({ type: 'speech_error', message: 'Não consegui ligar o microfone: ' + e.message }); }
  }
  function speechStop() { if (NATIVE) { NATIVE.stopSpeech(); return; } if (rec) try { rec.stop(); } catch {} }
  function speak(text) {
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
    stopSpeaking: () => (NATIVE ? NATIVE.stopSpeaking() : window.speechSynthesis && speechSynthesis.cancel(), true),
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
