// Voz humana para o Claude Bridge: sintetiza fala com as vozes neurais da Microsoft (as mesmas do
// "Ler em voz alta" do Edge), via biblioteca msedge-tts. Gratuito, sem chave. Devolve um MP3.
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

export const DEFAULT_VOICE = 'pt-BR-FranciscaNeural';

// Uma falha da internet durante a sintese nao pode derrubar o servidor inteiro.
process.on('unhandledRejection', (e) => {
  if (e && /msedge-tts|synthesis|turn\.end|speech\.platform/i.test(String(e.stack || e.message || e))) { console.error('voz neural:', e.message || e); return; }
  console.error(e); process.exit(1);
});

function synthOnce(text, voice, rate) {
  return new Promise(async (resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('tempo esgotado')), 45000);
    try {
      const tts = new MsEdgeTTS();
      await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(text, { rate });
      const parts = [];
      audioStream.on('data', (d) => parts.push(d));
      audioStream.on('error', (e) => { clearTimeout(timer); reject(e); });
      audioStream.on('close', () => {
        clearTimeout(timer);
        try { tts.close(); } catch {}
        const b = Buffer.concat(parts);
        b.length ? resolve(b) : reject(new Error('sem audio'));
      });
    } catch (e) { clearTimeout(timer); reject(e); }
  });
}

// Versao em fluxo: manda os pedacos do MP3 para `res` assim que chegam (o aparelho comeca a tocar
// antes de o audio inteiro ficar pronto). Devolve uma Promise que termina quando acabar.
export async function streamTo(res, text, { voice = DEFAULT_VOICE, rate = '+5%' } = {}) {
  text = String(text || '').trim().slice(0, 4000);
  if (!text) throw new Error('texto vazio');
  if (!/^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(voice)) voice = DEFAULT_VOICE;
  if (!/^[+-]\d{1,2}%$/.test(rate)) rate = '+5%';
  const key = voice + '|' + rate + '|' + text;
  const hit = cache.get(key);
  if (hit) { res.setHeader('Content-Length', hit.length); res.end(hit); return; }
  let parts = [], lastErr;
  for (let tentativa = 0; tentativa < 3 && !parts.length; tentativa++) { // se falhar antes do 1o pedaco, tenta de novo
    try {
      const tts = new MsEdgeTTS();
      await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(text, { rate });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { try { tts.close(); } catch {} reject(new Error('tempo esgotado')); }, 45000);
        audioStream.on('data', (d) => { parts.push(d); res.write(d); });
        audioStream.on('error', (e) => { clearTimeout(timer); reject(e); });
        audioStream.on('close', () => { clearTimeout(timer); try { tts.close(); } catch {} resolve(); });
      });
    } catch (e) { lastErr = e; if (parts.length) break; }
  }
  const b = Buffer.concat(parts);
  if (!b.length) throw lastErr || new Error('sem audio');
  res.end();
  cache.set(key, b);
  if (cache.size > 60) cache.delete(cache.keys().next().value);
}

const cache = new Map(); // pequeno cache para "ouvir de novo"
export async function synthesize(text, { voice = DEFAULT_VOICE, rate = '+5%' } = {}) {
  text = String(text || '').trim().slice(0, 4000);
  if (!text) throw new Error('texto vazio');
  if (!/^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(voice)) voice = DEFAULT_VOICE;
  if (!/^[+-]\d{1,2}%$/.test(rate)) rate = '+5%';
  const key = voice + '|' + rate + '|' + text;
  if (cache.has(key)) return cache.get(key);
  let lastErr;
  for (let i = 0; i < 2; i++) {
    try {
      const mp3 = await synthOnce(text, voice, rate);
      cache.set(key, mp3);
      if (cache.size > 60) cache.delete(cache.keys().next().value);
      return mp3;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}
