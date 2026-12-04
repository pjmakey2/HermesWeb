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
  assert.equal(mine.managedBy.name, 'Peter');
  assert.equal(mine.sessions.find(x => x.name === 'ClienteX').watchers, 1);
  t.w.send(Buffer.from('echo ESCRITO-VER\r'), { binary: true });
  await sleep(700);
  assert.ok(!pane('ClienteX').includes('ESCRITO-VER'));
  t.w.close();
});

test('sesión no compartida: se cierra sin mandar nada', async () => {
  const w = new WebSocket(central.url.replace('http', 'ws') + '/ws?session=juan:Privada&cols=80&rows=20', { headers: { cookie: api.cookie, origin: central.url } });
  let bytes = 0;
  w.on('message', d => { bytes += d.length; });
  const [code] = await new Promise(r => w.on('close', (c, why) => r([c, String(why)])));
  assert.equal(code, 4003);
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
  assert.equal((await api('/api/sessions/juan:ClienteX/diff')).status, 501);
});

test('"administrar": crear solo dentro de lo compartido, renombrar y cerrar', async () => {
  await api('/api/machines/juan', 'PATCH', { perm: 'admin' });
  assert.equal((await api('/api/sessions', 'POST', { machine: 'juan', name: 'fuera', cwd: '/', command: '' })).status, 403);
  assert.equal((await api('/api/sessions', 'POST', { machine: 'juan', name: 'nueva', cwd: '/tmp', command: '' })).status, 200);
  assert.equal((await api('/api/sessions/juan:nueva', 'PATCH', { newName: 'nueva2' })).status, 200);
  assert.equal((await api('/api/sessions/juan:nueva2', 'DELETE')).status, 200);
});

test('registro de accesos y quitar la máquina (la libera allá)', async () => {
  const log = (await api('/api/machines/juan/log')).data.entries.map(e => e.action).reverse();
  for (const a of ['adopt', 'open', 'close', 'grant', 'paste', 'create', 'rename', 'kill']) assert.ok(log.includes(a), a);
  const r = await api('/api/machines/juan', 'DELETE');
  assert.equal(r.status, 200);
  assert.equal(r.data.warning, '');
  const devCookie = await login(dev.url, dev.password);
  assert.equal((await (await fetch(dev.url + '/api/sessions', { headers: { cookie: devCookie } })).json()).managedBy, null);
  assert.equal((await api('/api/sessions')).data.sessions.filter(x => x.remote).length, 0);
});
