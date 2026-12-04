// Avisos "push" del navegador: llegan al teléfono (o la laptop) aunque HermesWeb esté cerrada.
// No hace falta ntfy ni Telegram: cada equipo se suscribe desde ⚙ Ajustes → Avisos.
// Las claves VAPID y las suscripciones se guardan en ~/.config/hermesweb/push.json (solo tu usuario).
// El contenido viaja cifrado de punta a punta: el servicio push del navegador (Google, Mozilla,
// Apple) solo lo entrega, no puede leerlo.
import * as webpush from 'web-push';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';

let file, state;   // { publicKey, privateKey, subs: [{ endpoint, keys, label, created, userId }] }
let legacyOwner = () => null;   // suscripciones de antes de P-09 (sin usuario): del Owner principal
export const setLegacyOwner = fn => { legacyOwner = fn; };
const ownerOf = s => s.userId ?? legacyOwner();

function save() {
  const tmp = file + '.tmp';
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}

export function init(configDir, subject) {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  file = path.join(configDir, 'push.json');
  try { state = JSON.parse(readFileSync(file, 'utf8')); } catch { state = null; }
  if (!state?.publicKey || !state?.privateKey) {
    const k = webpush.generateVAPIDKeys();
    state = { publicKey: k.publicKey, privateKey: k.privateKey, subs: state?.subs || [] };
    save();
  }
  state.subs ||= [];
  webpush.setVapidDetails(subject, state.publicKey, state.privateKey);
}

export const publicKey = () => state.publicKey;
export const count = (userId = undefined) => userId === undefined ? state.subs.length : state.subs.filter(s => ownerOf(s) === userId).length;
export const has = endpoint => state.subs.some(s => s.endpoint === endpoint);

export function subscribe(sub, label = '', userId = null) {
  if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth)
    throw new Error('Suscripción inválida');
  state.subs = state.subs.filter(s => s.endpoint !== sub.endpoint);
  state.subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, label: String(label).slice(0, 80), created: Date.now(), userId });
  save();
}

export function unsubscribe(endpoint) {
  const n = state.subs.length;
  state.subs = state.subs.filter(s => s.endpoint !== endpoint);
  if (state.subs.length !== n) save();
}

// payload: { title, body, url, tag, priority } · userIds: solo los equipos de esos usuarios (P-09)
export async function send(payload, { userIds } = {}) {
  const subs = userIds ? state.subs.filter(s => userIds.includes(ownerOf(s))) : state.subs;
  if (!subs.length) throw new Error('push: ningún equipo suscrito');
  const data = JSON.stringify(payload);
  const res = await Promise.allSettled(subs.map(s =>
    webpush.sendNotification(s, data, { TTL: 3600, urgency: payload.priority === 'high' ? 'high' : 'normal', timeout: 10_000 })));
  // 404/410: el equipo se desuscribió o la suscripción caducó → se borra
  const gone = subs.filter((s, i) => res[i].status === 'rejected' && [404, 410].includes(res[i].reason?.statusCode));
  if (gone.length) { state.subs = state.subs.filter(s => !gone.includes(s)); save(); }
  const errors = res.filter(r => r.status === 'rejected' && ![404, 410].includes(r.reason?.statusCode))
    .map(r => `push: ${r.reason?.statusCode ? 'HTTP ' + r.reason.statusCode : r.reason?.message}`);
  const sent = res.filter(r => r.status === 'fulfilled').length;
  if (!sent) throw new Error(errors.join('; ') || 'push: las suscripciones ya no son válidas (vuelve a activarlas)');
  return { sent, errors };
}
