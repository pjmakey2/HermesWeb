// Dictado por voz: 🎤 (o Alt+M) graba, otra vez termina. El audio se transcribe en el servidor
// (faster-whisper, sin servicios externos) y el texto queda escrito en el mensaje de Claude, sin enviar:
// lo revisas y das Enter. Esc mientras graba: descartar.
const $ = s => document.querySelector(s);
const MAX_MS = 5 * 60_000;
let ctx, rec = null;   // rec = { mr, chunks, stream, session, t0, timer, cancelled }

export async function init(c) {
  ctx = c;
  const btn = $('#btn-dictate');
  btn.onclick = () => toggle();
  try {
    const d = await (await fetch('/api/dictate')).json();
    if (!d.available) { btn.hidden = true; return; }
    btn.dataset.ready = '1';
  } catch { btn.hidden = true; return; }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    btn.title = window.isSecureContext ? 'Este navegador no puede grabar audio' : 'Para usar el micrófono hace falta HTTPS';
  }
  document.addEventListener('keydown', e => { if (rec && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); } }, true);
}

export const recording = () => !!rec;

export function toggle() {
  if (!$('#btn-dictate').dataset.ready) return;
  rec ? stop() : start();
}

function paint() {
  const b = $('#btn-dictate');
  if (!rec) { b.classList.remove('rec'); b.innerHTML = '🎤<span class="lbl"> Dictar</span>'; return; }
  const s = Math.floor((Date.now() - rec.t0) / 1000);
  b.classList.add('rec');
  b.innerHTML = `● ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}<span class="lbl"> Terminar</span>`;
}

async function start() {
  const session = ctx.current();
  if (!session) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
    return ctx.toast(window.isSecureContext ? 'Este navegador no puede grabar audio' : 'Para usar el micrófono hace falta HTTPS', true, 6000);
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch (e) { return ctx.toast(e.name === 'NotAllowedError' ? 'No diste permiso para usar el micrófono' : `Micrófono: ${e.message}`, true, 6000); }
  const type = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported(t)) || '';
  const mr = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32000 } : {});
  rec = { mr, chunks: [], stream, session, t0: Date.now(), cancelled: false };
  mr.ondataavailable = e => { if (e.data.size) rec?.chunks.push(e.data); };
  mr.onstop = () => finish(rec);
  mr.start(1000);
  rec.timer = setInterval(() => { paint(); if (Date.now() - rec.t0 > MAX_MS) stop(); }, 500);
  paint();
  ctx.toast(`Grabando para ${session}… toca 🎤 otra vez (o Alt+M) para terminar · Esc descarta`, false, 3000);
}

function stop() { if (rec && rec.mr.state !== 'inactive') rec.mr.stop(); }
function cancel() { if (!rec) return; rec.cancelled = true; stop(); ctx.toast('Dictado descartado'); }

async function finish(r) {
  clearInterval(r.timer);
  r.stream.getTracks().forEach(t => t.stop());
  rec = null; paint();
  if (r.cancelled) return;
  if (Date.now() - r.t0 < 700) return ctx.toast('Grabación demasiado corta', true);
  const blob = new Blob(r.chunks, { type: r.mr.mimeType || 'audio/webm' });
  const b = $('#btn-dictate');
  b.disabled = true;
  ctx.toast('Transcribiendo…', false, 0);
  try {
    const res = await fetch('/api/dictate', { method: 'POST', headers: { 'content-type': blob.type.split(';')[0] }, body: blob });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    const text = (d.text || '').trim();
    if (!text) { ctx.toast('No se entendió nada en el audio', true, 5000); return; }
    await ctx.paste(r.session, text);
    ctx.toast(`Dictado listo en ${r.session} — revísalo y Enter`, false, 4000);
    ctx.focusTerm(r.session);
  } catch (e) {
    ctx.toast(`Dictado: ${e.message}`, true, 7000);
  } finally {
    b.disabled = false;
  }
}
