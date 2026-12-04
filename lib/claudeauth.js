// ¿Cuándo vence el login de Claude Code en esta máquina?
// Claude Code guarda en ~/.claude/.credentials.json un token de acceso que renueva solo (dura horas)
// y uno de renovación con fecha de vencimiento (refreshTokenExpiresAt). Cuando ese vence, hay que
// hacer /login de nuevo: Claude lo advierte ("Your login expires in 1 day") solo dentro de una sesión.
// Aquí se lee ÚNICAMENTE la fecha y el tipo de suscripción; los tokens nunca salen de este módulo.
//   HERMES_LOGIN_WARN_DAYS  con cuántos días de anticipación avisar (por defecto 3)
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const FILE = process.env.HERMES_CLAUDE_CREDENTIALS || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'), '.credentials.json');
export const WARN_DAYS = Number(process.env.HERMES_LOGIN_WARN_DAYS || 3);

let cache = { mtime: -1, data: null };

// { expiresAt, daysLeft, warn, expired, subscription } o null si no se sabe (otro sistema, sin login…)
export function loginStatus(now = Date.now()) {
  let st; try { st = statSync(FILE); } catch { return null; }
  if (st.mtimeMs !== cache.mtime) {
    let o = null;
    try { o = JSON.parse(readFileSync(FILE, 'utf8')).claudeAiOauth; } catch {}
    cache = { mtime: st.mtimeMs, data: o && typeof o.refreshTokenExpiresAt === 'number'
      ? { expiresAt: o.refreshTokenExpiresAt, subscription: o.subscriptionType || '' } : null };
  }
  const d = cache.data;
  if (!d) return null;
  const daysLeft = (d.expiresAt - now) / 864e5;
  return { ...d, daysLeft: Math.round(daysLeft * 10) / 10, expired: daysLeft <= 0, warn: daysLeft <= WARN_DAYS };
}

// Avisa (push / ntfy / Telegram) una vez por día mientras falten pocos días
export function startLoginWatcher({ send, host, every = 3600_000 }) {
  let lastDay = '';
  const tick = () => {
    const s = loginStatus();
    if (!s?.warn) return;
    const day = new Date().toDateString();
    if (day === lastDay) return;
    lastDay = day;
    const when = s.expired ? 'venció' : s.daysLeft < 1 ? 'vence hoy' : `vence en ${Math.ceil(s.daysLeft)} día${Math.ceil(s.daysLeft) > 1 ? 's' : ''}`;
    send('Login de Claude', `${host}: el login de Claude Code ${when}. Ejecuta /login en cualquier sesión.`, { priority: 'high', tag: 'claude-login' })
      .catch(() => {});   // sin canales de aviso configurados: solo queda el cartel en la web
  };
  setTimeout(tick, 30_000).unref();
  setInterval(tick, every).unref();
}
