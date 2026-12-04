// Dictado por voz: el audio grabado en el navegador se transcribe AQUÍ (faster-whisper en la CPU),
// sin mandarlo a ningún servicio externo. El texto se pega en la sesión para que lo revises y le des Enter.
//
//   HERMES_DICTATE=0       lo desactiva
//   HERMES_WHISPER_PYTHON  python con faster-whisper (en Docker: /opt/whisper/bin/python)
//   HERMES_WHISPER_MODEL   tiny | base | small (por defecto) | medium | large-v3-turbo …
//   HERMES_WHISPER_LANG    idioma del dictado (por defecto es; vacío = detectar)
// El modelo se descarga una vez en ~/.cache/hermesweb/models.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'whisper_worker.py');
const PYTHON = process.env.HERMES_WHISPER_PYTHON || (existsSync('/opt/whisper/bin/python') ? '/opt/whisper/bin/python' : '');
export const MODEL = process.env.HERMES_WHISPER_MODEL || 'small';
export const LANG = process.env.HERMES_WHISPER_LANG ?? 'es';
const MODELS_DIR = process.env.HERMES_WHISPER_CACHE || path.join(homedir(), '.cache', 'hermesweb', 'models');

export const available = () => process.env.HERMES_DICTATE !== '0' && !!PYTHON && existsSync(PYTHON);

let proc = null, buf = '', seq = 0, warming = null;
const pending = new Map();   // id -> { resolve, reject }

function worker() {
  if (proc) return proc;
  proc = spawn(PYTHON, [WORKER], {
    env: { ...process.env, HF_HOME: MODELS_DIR, HF_HUB_DISABLE_TELEMETRY: '1', HERMES_WHISPER_MODEL: MODEL },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      const p = pending.get(m.id);
      if (!p) continue;
      pending.delete(m.id);
      m.error ? p.reject(new Error(m.error)) : p.resolve(m);
    }
  });
  proc.stderr.on('data', d => { const s = String(d).trim(); if (s && !/unauthenticated requests|HF_TOKEN/.test(s)) console.warn('[dictado]', s.slice(0, 300)); });
  proc.on('exit', () => {
    proc = null; buf = '';
    for (const p of pending.values()) p.reject(new Error('El proceso de transcripción terminó'));
    pending.clear();
  });
  return proc;
}

function ask(req, ms) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { pending.delete(id); reject(new Error('La transcripción tardó demasiado')); }, ms);
    pending.set(id, { resolve: v => { clearTimeout(t); resolve(v); }, reject: e => { clearTimeout(t); reject(e); } });
    worker().stdin.write(JSON.stringify({ id, ...req }) + '\n');
  });
}

// carga el modelo por adelantado (la primera vez lo descarga: ~460 MB para "small")
export function warm() {
  if (!available()) return null;
  warming ||= ask({ warm: true }, 30 * 60_000)
    .then(() => console.log(`[dictado] modelo ${MODEL} listo`))
    .catch(e => console.warn('[dictado] no se pudo cargar el modelo:', e.message))
    .finally(() => { warming = null; });
  return warming;
}

export async function transcribe(file) {
  if (!available()) throw new Error('El dictado no está instalado en esta máquina');
  if (warming) await warming;
  return ask({ file, lang: LANG || null }, 5 * 60_000);
}
