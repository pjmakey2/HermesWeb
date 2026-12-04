// Avisos push en este equipo (teléfono, laptop): llegan aunque HermesWeb esté cerrada.
// Se activan desde ⚙ Ajustes → Avisos; el servidor guarda la suscripción (ver lib/push.js).
const api = async (url, body) => {
  const r = await fetch(url, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
};

export const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext;

async function registration() {
  const reg = await navigator.serviceWorker.getRegistration() || await navigator.serviceWorker.register('/sw.js');
  return Promise.race([navigator.serviceWorker.ready, new Promise((_, rej) => setTimeout(() => rej(new Error('El service worker no arrancó')), 8000))]).then(() => reg);
}

const keyBytes = b64 => {
  const s = atob((b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, c => c.charCodeAt(0));
};

// nombre para reconocer el equipo en la lista del servidor
const label = () => {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'equipo';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return `${os}${br ? ' · ' + br : ''}`;
};

// 'unsupported' | 'denied' | 'on' | 'off'
export async function status() {
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  try {
    const reg = await registration();
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return 'off';
    return (await api('/api/push/check', { endpoint: sub.endpoint })).subscribed ? 'on' : 'off';
  } catch { return 'off'; }
}

export async function enable() {
  if (!supported()) throw new Error('Este navegador no admite avisos push (hace falta HTTPS)');
  if (await Notification.requestPermission() !== 'granted') throw new Error('No diste permiso para mostrar avisos');
  const reg = await registration();
  const { publicKey } = await api('/api/push');
  const key = keyBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  // suscripción hecha con otra clave del servidor → hay que rehacerla
  const same = sub?.options?.applicationServerKey && new Uint8Array(sub.options.applicationServerKey).every((b, i) => b === key[i]);
  if (sub && !same) { await sub.unsubscribe().catch(() => {}); sub = null; }
  sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api('/api/push/subscribe', { subscription: sub.toJSON(), label: label() });
}

export async function disable() {
  const reg = await registration();
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return;
  await api('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}
