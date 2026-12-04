// Service worker: hace que HermesWeb se pueda instalar como app y recibe los avisos push
// (una sesión terminó o pide permiso) aunque la app esté cerrada.
// No guarda nada en caché (todo es en vivo y requiere sesión): deja pasar las peticiones a la red.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data?.json() || {}; } catch { d = { title: 'HermesWeb', body: e.data?.text() || '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'HermesWeb', {
    body: d.body || '',
    tag: d.tag || 'hermesweb',
    renotify: true,
    requireInteraction: d.priority === 'high',   // "pide permiso": queda hasta que la toques
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: d.url || '/' },
  }));
});

// Tocar el aviso: abre (o trae al frente) HermesWeb en esa sesión
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find(c => new URL(c.url).origin === self.location.origin);
    if (w) {
      await w.focus();
      w.postMessage({ type: 'open', hash: new URL(url).hash });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
