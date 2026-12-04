// P-09 · Equipos: usuarios con rol, invitaciones, permisos por usuario, segundo factor, registro,
// y una máquina administrada por dos centrales a la vez.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import { startServer, login, waitFor, ROOT } from './helpers.js';
import { totpCode } from '../lib/users.js';

let central, central2, dev, owner, ana;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const client = (srv, cookie) => async (p, method = 'GET', body) => {
  const r = await fetch(srv.url + p, { method, headers: { cookie, origin: srv.url, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})), cookie: r.headers.get('set-cookie')?.split(';')[0] };
};
const term = (srv, cookie, name) => new Promise((res, rej) => {
  const w = new WebSocket(srv.url.replace('http', 'ws') + '/ws?session=' + encodeURIComponent(name) + '&cols=100&rows=30', { headers: { cookie, origin: srv.url } });
  w.on('open', () => res(w)); w.on('error', rej);
});
const enroll = () => /HMK-[A-Z0-9-]+/.exec(execFileSync('node', ['scripts/managed.js', 'enroll'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, HERMES_CONFIG_DIR: dev.dir + '/dev/cfg', HERMES_DATA_DIR: dev.dir + '/dev/data' } }))[0];

before(async () => {
  central = startServer(7794, { HERMES_HOST_LABEL: 'central', HERMES_OWNER_NAME: 'Peter' });
  central2 = startServer(7795, { HERMES_HOST_LABEL: 'personal', HERMES_OWNER_NAME: 'Juan' });
  dev = startServer(7797, { HERMES_HOST_LABEL: 'dev-juan' });
  owner = client(central, await login(central.url, central.password));
  central.tmux('new-session', '-d', '-s', 'enTmp', '-c', '/tmp', '-x', '100', '-y', '30', 'bash --norc -i');
  central.tmux('new-session', '-d', '-s', 'enRaiz', '-c', '/', '-x', '100', '-y', '30', 'bash --norc -i');
});
after(() => { central?.stop(); central2?.stop(); dev?.stop(); });

test('la contraseña de siempre es la del Owner; /api/me', async () => {
  const me = await owner('/api/me');
  assert.equal(me.data.role, 'owner');
  assert.equal(me.data.login, 'owner');
});

test('invitar a una supervisora: enlace de un solo uso, ella elige su contraseña', async () => {
  const r = await owner('/api/users', 'POST', { login: 'ana', name: 'Ana', role: 'supervisor', access: [{ target: 'local', perm: 'view', folders: ['/tmp'] }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const token = r.data.link.split('#')[1];
  assert.equal((await fetch(central.url + '/api/invite/' + token)).status, 200);
  const bad = await fetch(central.url + '/api/invite/' + token, { method: 'POST', headers: { 'content-type': 'application/json', origin: central.url }, body: JSON.stringify({ password: 'corta' }) });
  assert.equal(bad.status, 400);
  const ok = await fetch(central.url + '/api/invite/' + token, { method: 'POST', headers: { 'content-type': 'application/json', origin: central.url }, body: JSON.stringify({ password: 'una-clave-larga-de-ana' }) });
  assert.equal(ok.status, 200);
  assert.equal((await fetch(central.url + '/api/invite/' + token)).status, 404);   // ya se usó
  // y entra con su usuario
  const lg = await fetch(central.url + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: central.url }, body: JSON.stringify({ login: 'ana', password: 'una-clave-larga-de-ana' }) });
  assert.equal(lg.status, 200);
  ana = client(central, lg.headers.get('set-cookie').split(';')[0]);
  ana.cookie = lg.headers.get('set-cookie').split(';')[0];
  assert.equal((await ana('/api/me')).data.name, 'Ana');
});

test('la supervisora ve solo lo asignado y solo puede lo que su permiso deja', async () => {
  const list = (await ana('/api/sessions')).data.sessions.map(s => [s.name, s.perm]);
  assert.deepEqual(list, [['enTmp', 'view']]);
  assert.equal((await ana('/api/users')).status, 403);
  assert.equal((await ana('/api/audit')).status, 403);
  assert.equal((await ana('/api/machines', 'POST', { url: 'https://x', key: 'k' })).status, 403);
  assert.equal((await ana('/api/sessions/enTmp/paste', 'POST', { text: 'x' })).status, 403);
  assert.equal((await ana('/api/sessions/enRaiz/paste', 'POST', { text: 'x' })).status, 404);
  assert.equal((await ana('/api/sessions', 'POST', { name: 'nueva', cwd: '/tmp', command: '' })).status, 403);
  // terminal: abre, pero lo que escribe se descarta; la que no tiene asignada ni abre
  const w = await term(central, ana.cookie, 'enTmp');
  await sleep(500);
  w.send(Buffer.from('echo ESCRIBIO-ANA\r'), { binary: true });
  await sleep(700);
  assert.ok(!central.tmux('capture-pane', '-p', '-t', '=enTmp:').includes('ESCRIBIO-ANA'));
  w.close();
  await assert.rejects(term(central, ana.cookie, 'enRaiz'), /403/);
});

test('con "controlar" escribe y pega; no cierra sesiones', async () => {
  const id = (await owner('/api/users')).data.users.find(u => u.login === 'ana').id;
  assert.equal((await owner(`/api/users/${id}`, 'PATCH', { access: [{ target: 'local', perm: 'control', folders: ['/tmp'] }] })).status, 200);
  assert.equal((await ana('/api/sessions/enTmp/paste', 'POST', { text: 'hola' })).status, 200);
  assert.equal((await ana('/api/sessions/enTmp', 'DELETE')).status, 403);
  const w = await term(central, ana.cookie, 'enTmp');
  await sleep(500);
  w.send(Buffer.from('\recho ESCRIBIO-ANA2\r'), { binary: true });
  await sleep(700);
  assert.ok(central.tmux('capture-pane', '-p', '-t', '=enTmp:').includes('ESCRIBIO-ANA2'));
  w.close();
});

test('segundo factor: activarlo con un código y pedirlo al entrar', async () => {
  const s = await ana('/api/me/totp', 'POST');
  assert.match(s.data.uri, /^otpauth:\/\/totp\//);
  assert.equal((await ana('/api/me/totp', 'PUT', { code: '000000' })).status, 400);
  assert.equal((await ana('/api/me/totp', 'PUT', { code: totpCode(s.data.secret) })).status, 200);
  const post = body => fetch(central.url + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: central.url }, body: JSON.stringify(body) });
  const r1 = await post({ login: 'ana', password: 'una-clave-larga-de-ana' });
  assert.equal(r1.status, 401);
  assert.equal((await r1.json()).need2fa, true);
  assert.equal((await post({ login: 'ana', password: 'una-clave-larga-de-ana', code: totpCode(s.data.secret) })).status, 200);
});

test('desactivar a alguien le corta el acceso al momento; el registro lo cuenta todo', async () => {
  const id = (await owner('/api/users')).data.users.find(u => u.login === 'ana').id;
  assert.equal((await owner(`/api/users/${id}`, 'PATCH', { active: false })).status, 200);
  assert.equal((await ana('/api/sessions')).status, 401);
  const actions = (await owner('/api/audit')).data.entries.map(e => `${e.user} ${e.action}`);
  for (const a of ['ana login', 'ana invitación-aceptada', 'owner POST /api/users', 'ana terminal', 'ana POST /api/sessions/enTmp/paste'])
    assert.ok(actions.some(x => x.startsWith(a)), a);
  // no se puede quedar sin Owner
  const me = (await owner('/api/me')).data.id;
  assert.equal((await owner(`/api/users/${me}`, 'PATCH', { role: 'supervisor' })).status, 400);
});

test('una máquina con dos Owners: cada uno con lo suyo, el 👁 dice quién', async () => {
  dev.tmux('new-session', '-d', '-s', 'trabajo', '-c', '/tmp', '-x', '100', '-y', '30', 'bash --norc -i');
  assert.equal((await owner('/api/machines', 'POST', { url: dev.url, key: enroll(), name: 'Juan', perm: 'view', folders: ['/tmp'] })).status, 200);
  const juan = client(central2, await login(central2.url, central2.password));
  assert.equal((await juan('/api/machines', 'POST', { url: dev.url, key: enroll(), name: 'mi-linux', perm: 'admin', folders: null })).status, 200);
  assert.equal((await juan('/api/machines/probe', 'POST', { url: dev.url, key: enroll() })).status, 409);   // ya la administra
  const devApi = client(dev, await login(dev.url, dev.password));
  assert.deepEqual((await devApi('/api/sessions')).data.managedBy.map(o => o.name), ['Peter', 'Juan']);
  await waitFor(async () => (await owner('/api/sessions')).data.sessions.some(s => s.name === 'juan:trabajo'));
  assert.equal((await owner('/api/sessions')).data.sessions.find(s => s.name === 'juan:trabajo').perm, 'view');
  await waitFor(async () => (await juan('/api/sessions')).data.sessions.some(s => s.name === 'mi-linux:trabajo'));
  assert.equal((await juan('/api/sessions')).data.sessions.find(s => s.name === 'mi-linux:trabajo').perm, 'admin');
  // el Owner del central mira: la máquina sabe quién
  const w = await term(central, owner.cookie || (await login(central.url, central.password)), 'juan:trabajo');
  await sleep(700);
  const t = (await devApi('/api/sessions')).data.sessions.find(s => s.name === 'trabajo');
  assert.deepEqual(t.watchedBy, ['Peter (Peter)']);
  w.close();
  // Peter se quita: Juan sigue
  assert.equal((await owner('/api/machines/juan', 'DELETE')).status, 200);
  assert.deepEqual((await devApi('/api/sessions')).data.managedBy.map(o => o.name), ['Juan']);
});
