// P-07 · Máquinas administradas: dos instancias aisladas, una de Owner (central) y otra administrada.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import { startServer, login, waitFor, ROOT } from './helpers.js';

let central, dev, api, key;
const sleep = ms => new Promise(r => setTimeout(r, ms));

before(async () => {
  dev = startServer(7792, { HERMES_HOST_LABEL: 'dev-juan' });
  central = startServer(7793, { HERMES_HOST_LABEL: 'central', HERMES_OWNER_NAME: 'Peter' });
  const cookie = await login(central.url, central.password);
  api = async (p, method = 'GET', body) => {
    const r = await fetch(central.url + p, { method, headers: { cookie, origin: central.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  api.cookie = cookie;
  dev.tmux('new-session', '-d', '-s', 'ClienteX', '-c', '/tmp', '-x', '100', '-y', '30', 'bash --norc -i');
  dev.tmux('new-session', '-d', '-s', 'Privada', '-c', '/', '-x', '100', '-y', '30', 'bash --norc -i');
  const out = execFileSync('node', ['scripts/managed.js', 'enroll'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, HERMES_CONFIG_DIR: dev.dir + '/dev/cfg', HERMES_DATA_DIR: dev.dir + '/dev/data' } });
  key = /HMK-[A-Z0-9-]+/.exec(out)[0];
});
after(() => { central?.stop(); dev?.stop(); });

const term = name => new Promise((res, rej) => {
  const w = new WebSocket(central.url.replace('http', 'ws') + '/ws?session=' + encodeURIComponent(name) + '&cols=100&rows=30', { headers: { cookie: api.cookie, origin: central.url } });
  let out = '';
  w.on('message', d => { out += d; });
  w.on('open', () => res({ w, out: () => out }));
  w.on('error', rej);
});
const pane = n => dev.tmux('capture-pane', '-p', '-t', `=${n}:`);

test('clave de adopción: mala no, buena muestra la ficha', async () => {
  assert.equal((await api('/api/machines/probe', 'POST', { url: dev.url, key: 'HMK-AAAA-BBBB-CCCC-DDDD' })).status, 403);
  assert.equal((await api('/api/machines/probe', 'POST', { url: 'http://evil.example', key })).status, 400);   // solo https (o localhost)
  const p = await api('/api/machines/probe', 'POST', { url: dev.url, key });
  assert.equal(p.status, 200);
  assert.equal(p.data.name, 'dev-juan');
  assert.equal(p.data.sessions, 2);
});

test('adoptar con "ver" y filtro por carpeta: solo llega lo compartido', async () => {
  const r = await api('/api/machines', 'POST', { url: dev.url, key, name: 'Juan', perm: 'view', folders: ['/tmp'] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.id, 'juan');
  assert.equal((await api('/api/machines/probe', 'POST', { url: dev.url + '/', key })).status, 409);   // ya agregada; la clave no se reusa
  const s = await waitFor(async () => { const d = (await api('/api/sessions')).data; return d.sessions.some(x => x.remote) && d; });
  const remote = s.sessions.filter(x => x.remote);
  assert.deepEqual(remote.map(x => [x.name, x.rname, x.perm]), [['juan:ClienteX', 'ClienteX', 'view']]);
  assert.equal(s.machines[0].status, 'ok');
});

test('"ver": la terminal llega pero lo que se escribe se descarta; la otra máquina sabe que la miran', async () => {
  const t = await term('juan:ClienteX');
  await sleep(700);
  assert.ok(t.out().length > 0);
  const devCookie = await login(dev.url, dev.password);
  const mine = await (await fetch(dev.url + '/api/sessions', { headers: { cookie: devCookie } })).json();
  assert.equal(mine.managedBy[0].name, 'Peter');
  assert.equal(mine.sessions.find(x => x.name === 'ClienteX').watchers, 1);
  t.w.send(Buffer.from('echo ESCRITO-VER\r'), { binary: true });
  await sleep(700);
  assert.ok(!pane('ClienteX').includes('ESCRITO-VER'));
  t.w.close();
});

test('sesión no compartida: se rechaza sin mandar nada', async () => {
  // el central no la conoce (la máquina no la comparte): ni siquiera abre la conexión
  const w = new WebSocket(central.url.replace('http', 'ws') + '/ws?session=juan:Privada&cols=80&rows=20', { headers: { cookie: api.cookie, origin: central.url } });
  let bytes = 0;
  w.on('message', d => { bytes += d.length; });
  const err = await new Promise(r => { w.on('error', r); w.on('close', () => r(null)); });
  assert.match(String(err?.message), /403/);
  assert.equal(bytes, 0);
});

test('"controlar": escribe y pega, pero no cierra sesiones', async () => {
  assert.equal((await api('/api/machines/juan', 'PATCH', { perm: 'control' })).status, 200);
  const t = await term('juan:ClienteX');
  await sleep(500);
  t.w.send(Buffer.from('echo ESCRITO-CONTROL\r'), { binary: true });
  await sleep(700);
  assert.ok(pane('ClienteX').includes('ESCRITO-CONTROL'));
  t.w.close();
  assert.equal((await api('/api/sessions/juan:ClienteX/paste', 'POST', { text: 'hola' })).status, 200);
  assert.equal((await api('/api/sessions/juan:ClienteX', 'DELETE')).status, 403);
  assert.equal((await api('/api/sessions/juan:ClienteX/diff')).status, 200);   // etapa 3: cambios (git) de la otra máquina
});

test('"administrar": crear solo dentro de lo compartido, renombrar y cerrar', async () => {
  await api('/api/machines/juan', 'PATCH', { perm: 'admin' });
  assert.equal((await api('/api/sessions', 'POST', { machine: 'juan', name: 'fuera', cwd: '/', command: '' })).status, 403);
  assert.equal((await api('/api/sessions', 'POST', { machine: 'juan', name: 'nueva', cwd: '/tmp', command: '' })).status, 200);
  assert.equal((await api('/api/sessions/juan:nueva', 'PATCH', { newName: 'nueva2' })).status, 200);
  assert.equal((await api('/api/sessions/juan:nueva2', 'DELETE')).status, 200);
});

test('guardadas de la máquina: solo las compartidas, ficha y abrir allá', async () => {
  const devCookie = await login(dev.url, dev.password);
  const devApi = (p, method = 'GET', body) => fetch(dev.url + p, { method, headers: { cookie: devCookie, origin: dev.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.equal((await devApi('/api/saved', 'POST', { name: 'toca3d', cwd: '/tmp', title: 'Juego' })).status, 200);
  assert.equal((await devApi('/api/saved', 'POST', { name: 'secreta', cwd: '/', title: 'No compartida' })).status, 200);
  const list = (await api('/api/saved')).data;
  const remote = list.sessions.filter(x => x.machine);
  assert.deepEqual(remote.map(x => [x.name, x.rname, x.machineName]), [['juan:toca3d', 'toca3d', 'Juan']]);
  assert.deepEqual(list.machines.map(m => m.id), ['juan']);
  const d = await api('/api/saved/juan:toca3d');
  assert.equal(d.status, 200);
  assert.equal(d.data.title, 'Juego');
  assert.equal((await api('/api/saved/juan:secreta')).status, 404);
  const o = await api('/api/saved/juan:toca3d/open', 'POST');
  assert.equal(o.status, 200, JSON.stringify(o.data));
  assert.match(o.data.name, /^juan:toca3d/);
  assert.ok((await api('/api/sessions')).data.sessions.some(x => x.name === o.data.name));   // ya está en la lista
  // con "controlar" se ven pero no se abren
  await api('/api/machines/juan', 'PATCH', { perm: 'control' });
  assert.equal((await api('/api/saved/juan:toca3d/open', 'POST')).status, 403);
  await api('/api/machines/juan', 'PATCH', { perm: 'admin' });
});

test('etapa 3: adjuntar, cambios, scroll y uso en sesiones de la máquina', async () => {
  const up = await fetch(central.url + '/api/sessions/juan:ClienteX/upload', {
    method: 'POST', headers: { cookie: api.cookie, origin: central.url, 'content-type': 'application/pdf', 'x-filename': encodeURIComponent('Informe.pdf') },
    body: Buffer.from('%PDF-1.4 remoto'),
  });
  const u = await up.json();
  assert.equal(up.status, 200, JSON.stringify(u));
  assert.ok(u.path.startsWith(dev.dir + '/dev/up/ClienteX/'), u.path);          // quedó en la máquina dueña
  const { readFileSync } = await import('node:fs');
  assert.equal(readFileSync(u.path, 'utf8'), '%PDF-1.4 remoto');
  const exe = await fetch(central.url + '/api/sessions/juan:ClienteX/upload', {
    method: 'POST', headers: { cookie: api.cookie, origin: central.url, 'content-type': 'application/octet-stream', 'x-filename': 'x.exe' }, body: 'MZ' });
  assert.equal(exe.status, 415);
  assert.equal((await api('/api/sessions/juan:ClienteX/diff')).status, 200);
  assert.equal((await api('/api/sessions/juan:Privada/diff')).status, 404);         // no compartida
  const sc = await api('/api/sessions/juan:ClienteX/scroll');
  assert.equal(sc.status, 200);
  assert.equal(typeof sc.data.size, 'number');
  const us = await api('/api/usage?machine=juan&days=7');
  assert.equal(us.status, 200);
  assert.equal(us.data.partial, true);                                                // se comparte solo /tmp
});

test('editar guardadas de la máquina según el permiso', async () => {
  assert.equal((await api('/api/saved/juan:toca3d', 'PATCH', { pinned: true })).status, 200);
  const devCookie = await login(dev.url, dev.password);
  const there = await (await fetch(dev.url + '/api/saved/toca3d', { headers: { cookie: devCookie } })).json();
  assert.equal(there.pinned, true);                                                   // quedó fijada allá
  assert.equal((await api('/api/saved/juan:toca3d/summary', 'PUT', { summary: '**Objetivo:** probar' })).status, 200);
  const e = await api('/api/saved/juan:toca3d/entries', 'POST', { kind: 'avance', title: 'Primera', body: 'desde llm0' });
  assert.equal(e.status, 200, JSON.stringify(e.data));
  assert.equal((await api('/api/saved/juan:toca3d', 'PATCH', { cwd: '/' })).status, 403);   // mover fuera de lo compartido
  assert.equal((await api('/api/machines/juan/saved-groups')).status, 200);
  // guardar una sesión nueva en la máquina
  assert.equal((await api('/api/saved', 'POST', { machine: 'juan', name: 'nueva_remota', cwd: '/tmp', title: 'Creada desde llm0' })).status, 200);
  assert.equal((await api('/api/saved', 'POST', { machine: 'juan', name: 'fuera', cwd: '/', title: 'x' })).status, 403);
  // con "controlar": reseña sí, fijar no
  await api('/api/machines/juan', 'PATCH', { perm: 'control' });
  assert.equal((await api('/api/saved/juan:toca3d/summary', 'PUT', { summary: 'otra' })).status, 200);
  assert.equal((await api('/api/saved/juan:toca3d', 'PATCH', { pinned: false })).status, 403);
  assert.equal((await api('/api/saved/juan:toca3d', 'DELETE')).status, 403);
  // con "ver": nada
  await api('/api/machines/juan', 'PATCH', { perm: 'view' });
  assert.equal((await api('/api/saved/juan:toca3d/summary', 'PUT', { summary: 'no' })).status, 403);
  await api('/api/machines/juan', 'PATCH', { perm: 'admin' });
  assert.equal((await api('/api/saved/juan:nueva_remota', 'DELETE')).status, 200);
});

test('permiso por carpeta y compartir por grupo', async () => {
  const devCookie = await login(dev.url, dev.password);
  const devApi = (p, method = 'GET', body) => fetch(dev.url + p, { method, headers: { cookie: devCookie, origin: dev.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then(r => r.json());
  // /tmp/sub solo "ver", el resto de /tmp "administrar"
  const { mkdirSync } = await import('node:fs');
  mkdirSync('/tmp/hermes-p07-sub', { recursive: true });
  dev.tmux('new-session', '-d', '-s', 'Sub', '-c', '/tmp/hermes-p07-sub', '-x', '80', '-y', '20', 'bash --norc -i');
  await api('/api/machines/juan', 'PATCH', { perm: 'admin', folders: ['/tmp'], perms: { '/tmp/hermes-p07-sub': 'view' } });
  const s = await waitFor(async () => { const l = (await api('/api/sessions')).data.sessions; return l.some(x => x.name === 'juan:Sub') && l; });
  assert.equal(s.find(x => x.name === 'juan:Sub').perm, 'view');
  assert.equal(s.find(x => x.name === 'juan:ClienteX').perm, 'admin');
  assert.equal((await api('/api/sessions/juan:Sub/paste', 'POST', { text: 'x' })).status, 403);
  // compartir por grupo: una guardada fuera de las carpetas, pero en el grupo "Clientes"
  await devApi('/api/saved', 'POST', { name: 'raiz', cwd: '/', title: 'En la raíz', new_group: 'Clientes' });
  await api('/api/machines/juan', 'PATCH', { folders: ['/tmp'], groups: ['Clientes'] });
  const names = (await api('/api/saved')).data.sessions.filter(x => x.machine).map(x => x.rname);
  assert.ok(names.includes('raiz') && names.includes('toca3d') && !names.includes('secreta'), names.join(','));
  dev.tmux('kill-session', '-t', '=Sub');
});

test('registro de accesos y quitar la máquina (la libera allá)', async () => {
  const log = (await api('/api/machines/juan/log')).data.entries.map(e => e.action).reverse();
  for (const a of ['adopt', 'open', 'close', 'grant', 'paste', 'create', 'rename', 'kill', 'open-saved']) assert.ok(log.includes(a), a);
  const r = await api('/api/machines/juan', 'DELETE');
  assert.equal(r.status, 200);
  assert.equal(r.data.warning, '');
  const devCookie = await login(dev.url, dev.password);
  assert.equal((await (await fetch(dev.url + '/api/sessions', { headers: { cookie: devCookie } })).json()).managedBy, null);   // ya no tiene Owners
  assert.equal((await api('/api/sessions')).data.sessions.filter(x => x.remote).length, 0);
});
