import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, login, waitFor, UUID, UUID_LONG } from './helpers.js';

const PORT = 7790;
let srv, cookie, api;

before(async () => {
  srv = startServer(PORT);
  cookie = await login(srv.url, srv.password);
  api = (p, opts = {}) => fetch(srv.url + p, { ...opts, headers: { cookie, origin: srv.url, 'content-type': 'application/json', ...opts.headers } });
});
after(() => srv?.stop());

test('la cookie de sesión lleva el puerto en el nombre', () => {
  assert.match(cookie, new RegExp(`^hermes_session_${PORT}=`));
});

test('sin sesión no hay acceso', async () => {
  const r = await fetch(srv.url + '/api/sessions');
  assert.equal(r.status, 401);
});

test('contraseña incorrecta', async () => {
  const r = await fetch(srv.url + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: srv.url }, body: '{"password":"no"}' });
  assert.equal(r.status, 401);
});

test('rechaza otro origen, acepta X-Forwarded-Host desde localhost (proxy)', async () => {
  assert.equal((await api('/api/backup', { method: 'POST', headers: { origin: 'http://evil.example' } })).status, 403);
  const r = await api('/api/backup', { method: 'POST', headers: { origin: 'https://m.ts.net', 'x-forwarded-host': 'm.ts.net' } });
  assert.equal(r.status, 200);
});

test('crear sesión, ver su estado y cerrarla', async () => {
  let r = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ name: 'shell1', cwd: '/tmp', command: '' }) });
  assert.equal(r.status, 200, await r.text());
  // el shell tarda un momento en arrancar; hasta entonces tmux puede informar otra carpeta
  const s = await waitFor(async () => (await (await api('/api/sessions')).json()).sessions.find(x => x.name === 'shell1' && x.cwd === '/tmp'));
  assert.equal(s.cwd, '/tmp');
  assert.equal(s.state, 'shell');
  r = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ name: 'shell1', cwd: '/tmp', command: '' }) });
  assert.equal(r.status, 409);
  assert.equal((await api('/api/sessions/shell1', { method: 'DELETE' })).status, 200);
});

test('detecta cuando Claude pide permiso', async () => {
  srv.tmux('new-session', '-d', '-s', 'pide', '-x', '100', '-y', '30', `bash --norc -c 'printf "Do you want to proceed?\\n❯ 1. Yes\\n"; exec cat'`);
  const s = await waitFor(async () => (await (await api('/api/sessions')).json()).sessions.find(x => x.name === 'pide' && x.state === 'ask'));
  assert.ok(s);
});

test('cambios: repo git y carpeta sin git', async () => {
  srv.tmux('new-session', '-d', '-s', 'repo', '-c', process.cwd(), 'bash --norc');
  srv.tmux('new-session', '-d', '-s', 'norepo', '-c', srv.dir, 'bash --norc');
  const d = await waitFor(async () => { const r = await api('/api/sessions/repo/diff'); return r.ok && r.json(); });
  assert.equal(d.repo, true);
  assert.ok(d.branch);
  assert.ok(Array.isArray(d.files));
  const n = await (await api('/api/sessions/norepo/diff')).json();
  assert.equal(n.repo, false);
  assert.equal((await api('/api/sessions/noexiste/diff')).status, 404);
});

test('uso: tokens sin duplicar y costo por incrementos', async () => {
  const u = await (await api('/api/usage?days=7')).json();
  assert.equal(u.today.output, 10);          // 7 + 3 (msg_1 repetido cuenta una vez)
  assert.equal(u.today.messages, 2);
  assert.equal(u.today.cache_read, 200);
  assert.ok(Math.abs(u.today.cost - (1.25 + 2.30)) < 1e-9);   // + la sesión larga retomada (2.00 + 0.30)
  assert.ok(Math.abs(u.sessions.find(x => x.uuid === UUID).cost - 1.25) < 1e-9);
  assert.equal(u.days.length, 7);
  const s = u.sessions.find(x => x.uuid === UUID);
  assert.equal(s.title, 'Sesión de prueba');
  assert.equal(s.cwd, '/tmp');
});

test('ajustes y respaldos', async () => {
  const s = await (await api('/api/settings')).json();
  assert.equal(s.host, 'TEST');
  assert.deepEqual(s.notify, []);
  const r1 = await (await api('/api/backup', { method: 'POST' })).json();
  const r2 = await (await api('/api/backup', { method: 'POST' })).json();
  assert.notEqual(r1.file, r2.file);
  const s2 = await (await api('/api/settings')).json();
  assert.ok(s2.backups.total >= 3);           // el diario del arranque + 2 manuales (+ el del test de origen)
  assert.equal(s2.backups.list[0].file, r2.file);
  assert.equal((await api('/api/notify/test', { method: 'POST' })).status, 400);  // sin canales
});

test('PWA: manifiesto e íconos sin sesión', async () => {
  for (const f of ['/manifest.webmanifest', '/sw.js', '/icon-192.png', '/icon-512.png']) {
    const r = await fetch(srv.url + f);
    assert.equal(r.status, 200, f);
  }
});

test('adjuntar archivos: documentos y audio sí, ejecutables no', async () => {
  const up = (name, body, type = 'application/octet-stream') => fetch(srv.url + '/api/sessions/prueba/upload', {
    method: 'POST', headers: { cookie, origin: srv.url, 'content-type': type, 'x-filename': encodeURIComponent(name) }, body,
  });
  const pdf = await up('Informe final.pdf', Buffer.from('%PDF-1.4 prueba'), 'application/pdf');
  assert.equal(pdf.status, 200);
  const { path: p } = await pdf.json();
  assert.match(p, /\/up\/prueba\/\d{8}-\d{6}-[0-9a-f]{6}-Informe_final\.pdf$/);
  const { readFileSync } = await import('node:fs');
  assert.equal(readFileSync(p, 'utf8'), '%PDF-1.4 prueba');
  const ogg = await up('Reunión 1.OGG', Buffer.from('OggS'), '');
  assert.equal(ogg.status, 200);
  assert.match((await ogg.json()).path, /-Reunion_1\.ogg$/);
  assert.equal((await up('nota.docx', Buffer.from('PK'))).status, 200);
  assert.equal((await up('virus.exe', Buffer.from('MZ'))).status, 415);
  assert.equal((await up('sin-extension', Buffer.from('x'))).status, 415);
  // captura pegada sin nombre: la extensión sale del tipo
  assert.match((await (await up('', Buffer.from('png'), 'image/png')).json()).path, /\.png$/);
  const types = await (await api('/api/upload-types')).json();
  assert.ok(types.ext.includes('mp3') && types.ext.includes('pdf') && types.maxMb >= 20);
});

test('sesión con comando: el shell arranca y después lo corre (sin tipear encima de sus preguntas)', async () => {
  const r = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ name: 'cmd1', cwd: '/tmp', command: 'echo HOLA-$((40+2)); sleep 30' }) });
  assert.equal(r.status, 200, await r.text());
  const out = await waitFor(async () => { const t = srv.tmux('capture-pane', '-p', '-t', '=cmd1:'); return /HOLA-42/.test(t) && t; });
  assert.doesNotMatch(out, /echo HOLA/);   // no quedó tipeado en la pantalla: se ejecutó directo
  await api('/api/sessions/cmd1', { method: 'DELETE' });
});

test('avisos push: clave pública, suscribir y desuscribir', async () => {
  const k = await (await api('/api/push')).json();
  assert.match(k.publicKey, /^[A-Za-z0-9_-]{80,}$/);
  assert.equal(k.count, 0);
  assert.equal((await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: { endpoint: 'http://evil' } }) })).status, 400);
  const sub = { endpoint: 'https://push.example/abc', keys: { p256dh: 'BPx', auth: 'au' } };
  let r = await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub, label: 'Android · Chrome' }) });
  assert.equal((await r.json()).count, 1);
  assert.equal((await (await api('/api/push/check', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) })).json()).subscribed, true);
  assert.deepEqual((await (await api('/api/settings')).json()).notify, ['push']);
  r = await api('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) });
  assert.equal((await r.json()).count, 0);
});

test('dictado: informa si está disponible', async () => {
  const d = await (await api('/api/dictate')).json();
  assert.equal(typeof d.available, 'boolean');
  if (!d.available) assert.equal((await api('/api/dictate', { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: 'x'.repeat(500) })).status, 501);
});

test('costo del panel lateral: suma los procesos retomados y no depende del final del archivo', async () => {
  srv.tmux('new-session', '-d', '-s', 'larga', '-x', '80', '-y', '20', 'sleep 60');
  srv.tmux('set-option', '-t', '=larga:', '@hermes_uuid', UUID_LONG);
  const s = await waitFor(async () => (await (await api('/api/sessions')).json()).sessions.find(x => x.name === 'larga' && x.cost));
  assert.equal(Math.round(s.cost * 100), 230);   // 2.00 + 0.30 (antes: nada, o 0.30)
  srv.tmux('kill-session', '-t', '=larga');
});

test('login de Claude por vencer: fecha y aviso, sin exponer tokens', async () => {
  const { login } = await (await api('/api/sessions')).json();
  assert.equal(login.warn, true);
  assert.equal(login.expired, false);
  assert.ok(login.daysLeft > 1.9 && login.daysLeft <= 2);
  assert.deepEqual(Object.keys(login).sort(), ['daysLeft', 'expired', 'expiresAt', 'subscription', 'warn']);
  const st = await (await api('/api/settings')).json();
  assert.equal(st.uploadDays, 30);
  assert.ok(!JSON.stringify(st).includes('refreshToken'));
});

test('limpieza de adjuntos: borra los viejos y las carpetas vacías', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, utimesSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { cleanUploads } = await import('../lib/cleanup.js');
  const dir = mkdtempSync(tmpdir() + '/hermes-clean-');
  mkdirSync(dir + '/a'); mkdirSync(dir + '/b');
  const old = new Date(Date.now() - 40 * 864e5);
  writeFileSync(dir + '/a/viejo.pdf', 'x'.repeat(10)); utimesSync(dir + '/a/viejo.pdf', old, old);
  writeFileSync(dir + '/a/nuevo.pdf', 'y');
  writeFileSync(dir + '/b/viejo.ogg', 'z'); utimesSync(dir + '/b/viejo.ogg', old, old);
  const r = await cleanUploads(dir, 30);
  assert.deepEqual(r, { removed: 2, bytes: 11 });
  assert.ok(existsSync(dir + '/a/nuevo.pdf'));
  assert.ok(!existsSync(dir + '/b'));
  assert.deepEqual(await cleanUploads(dir, 0), { removed: 0, bytes: 0 });
});
