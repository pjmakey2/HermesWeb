// P-07 · Lado del Owner: las máquinas que este HermesWeb administra.
// Diseño: docs/P-07-maquinas-administradas.md
//
// ~/.config/hermesweb/machines.json (600): { id, machines: [{ id, name, url, credential, perm, folders,
// notify, paused, addedAt, remote: { name, hostname, version } }] }
// Un sondeo por máquina mantiene su lista de sesiones; las sesiones remotas se identifican como
// "<máquina>:<sesión>" (los nombres locales no pueden tener ":").
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { cleanGrant, PERMS, PERM_LABEL } from './managed.js';
import { currentUser } from './context.js';
// quién actúa (P-09): la máquina lo muestra en el 👁 y lo anota en su registro
const userHeader = () => { const u = currentUser(); return u ? { 'x-hermes-user': encodeURIComponent(u.name).slice(0, 120) } : {}; };

let FILE, state = { id: '', machines: [] }, ownerName = 'Owner';
const live = new Map();   // id -> { status: 'ok'|'error'|'paused', error, lastSeen, sessions, grant, remote }

export function init({ configDir, owner }) {
  FILE = path.join(configDir, 'machines.json');
  try { state = JSON.parse(readFileSync(FILE, 'utf8')); } catch {}
  state.machines ||= [];
  if (!state.id) { state.id = randomUUID(); save(); }
  ownerName = owner;
  setInterval(pollAll, 2000).unref();
  pollAll();
}
function save() {
  mkdirSync(path.dirname(FILE), { recursive: true, mode: 0o700 });
  const tmp = FILE + '.tmp';
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(tmp, FILE);
}

const baseUrl = u => String(u || '').trim().replace(/\/+$/, '');
function checkUrl(u) {
  let x; try { x = new URL(baseUrl(u)); } catch { throw Object.assign(new Error('Dirección inválida'), { status: 400 }); }
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(x.hostname);
  if (x.protocol !== 'https:' && !(x.protocol === 'http:' && local))
    throw Object.assign(new Error('La dirección debe ser https:// (p. ej. https://maquina.<tailnet>.ts.net)'), { status: 400 });
  return x.origin;
}
const slug = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'maquina';
const find = id => state.machines.find(m => m.id === id);

async function call(m, method, p, body, timeout = 8000) {
  const r = await fetch(m.url + '/api/managed' + p, {
    method,
    headers: { authorization: `HermesOwner ${m.credential}`, ...userHeader(), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `HTTP ${r.status}`), { status: r.status });
  return data;
}
async function anon(url, p, body) {
  let r;
  try {
    r = await fetch(url + '/api/managed' + p, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
  } catch (e) { throw Object.assign(new Error(`No se pudo conectar con ${url}: ${e.cause?.code || e.message}`), { status: 502 }); }
  const data = await r.json().catch(() => ({}));
  if (r.status === 404 && !data.error) throw Object.assign(new Error('Esa dirección no tiene HermesWeb con máquinas administradas (¿versión vieja?)'), { status: 502 });
  if (!r.ok) throw Object.assign(new Error(data.error || `HTTP ${r.status}`), { status: r.status });
  return data;
}

// ---------- sondeo ----------
let polling = false;
async function pollAll() {
  if (polling) return;
  polling = true;
  await Promise.all(state.machines.map(poll));
  polling = false;
}
async function poll(m) {
  if (m.paused) { live.set(m.id, { status: 'paused', sessions: [] }); return; }
  const prev = live.get(m.id) || {};
  try {
    const d = await call(m, 'GET', '/sessions', undefined, 4000);
    live.set(m.id, { status: 'ok', lastSeen: Date.now(), sessions: d.sessions, grant: d.grant, remote: d.machine });
    if (d.machine && JSON.stringify(d.machine) !== JSON.stringify(m.remote)) { m.remote = d.machine; save(); }
  } catch (e) {
    const why = e.status === 401 ? 'la máquina ya no te reconoce como Owner (¿fue liberada?)'
      : e.name === 'TimeoutError' || e.cause ? 'no responde' : e.message;
    live.set(m.id, { ...prev, status: 'error', error: why, sessions: [] });
  }
}

// ---------- lo que ve la web ----------
export const ownerIdentity = () => ({ id: state.id, name: ownerName });
export function list() {
  return state.machines.map(m => {
    const l = live.get(m.id) || { status: 'pending' };
    const grant = l.grant || { perm: m.perm, folders: m.folders };
    return {
      id: m.id, name: m.name, url: m.url, perm: grant.perm, permLabel: PERM_LABEL[grant.perm], folders: grant.folders,
      groups: grant.groups || [], perms: grant.perms || {},
      notify: m.notify, paused: !!m.paused, addedAt: m.addedAt, remote: m.remote || null,
      status: l.status, error: l.error || '', lastSeen: l.lastSeen || 0, sessions: l.sessions?.length || 0,
    };
  });
}
// sesiones remotas, con nombre "<máquina>:<sesión>"
export function sessions({ forNotify = false } = {}) {
  const out = [];
  for (const m of state.machines) {
    if (m.paused || (forNotify && !m.notify)) continue;
    const l = live.get(m.id);
    if (l?.status !== 'ok') continue;
    for (const s of l.sessions) out.push({ ...s, name: `${m.id}:${s.name}`, rname: s.name, machine: m.id, machineName: m.name, perm: s.perm || l.grant?.perm || m.perm, remote: true,
      saved: s.saved ? { ...s.saved, name: `${m.id}:${s.saved.name}` } : null });
  }
  return out;
}
export function parse(full) {
  const i = String(full).indexOf(':');
  if (i <= 0) return null;
  const m = find(full.slice(0, i));
  return m ? { m, name: full.slice(i + 1) } : null;
}
const permOf = m => live.get(m.id)?.grant?.perm || m.perm;
export const canDo = (m, perm) => PERMS.indexOf(permOf(m)) >= PERMS.indexOf(perm);

// ---------- agregar / editar / quitar ----------
export async function probe({ url, key }) {
  const u = checkUrl(url);
  if (state.machines.some(m => m.url === u)) throw Object.assign(new Error('Esa máquina ya está agregada'), { status: 409 });
  return anon(u, '/hello', { key, owner: { id: state.id } });
}
export async function add({ url, key, name, perm, folders, groups, perms, notify }) {
  const u = checkUrl(url);
  if (state.machines.some(m => m.url === u)) throw Object.assign(new Error('Esa máquina ya está agregada'), { status: 409 });
  const grant = cleanGrant({ perm, folders, groups, perms, notify });
  const d = await anon(u, '/adopt', { key, owner: ownerIdentity(), grant });
  let id = slug(name || d.name || d.hostname), i = 2;
  while (find(id)) id = `${slug(name || d.name)}-${i++}`;
  const m = { id, name: String(name || d.name || d.hostname).slice(0, 40), url: u, credential: d.credential, perm: grant.perm, folders: grant.folders, groups: grant.groups, perms: grant.perms,
    notify: grant.notify, paused: false, addedAt: Date.now(), remote: { name: d.name, hostname: d.hostname, version: d.version } };
  state.machines.push(m);
  save();
  await poll(m);
  return { id };
}
export async function update(id, patch) {
  const m = find(id);
  if (!m) throw Object.assign(new Error('No existe esa máquina'), { status: 404 });
  if (patch.name !== undefined) m.name = String(patch.name).trim().slice(0, 40) || m.name;
  if (patch.paused !== undefined) m.paused = !!patch.paused;
  if (patch.notify !== undefined) m.notify = !!patch.notify;
  if (['perm', 'folders', 'groups', 'perms'].some(k => patch[k] !== undefined)) {
    const g = cleanGrant({
      perm: patch.perm ?? m.perm, notify: m.notify,
      folders: patch.folders !== undefined ? patch.folders : m.folders,
      groups: patch.groups !== undefined ? patch.groups : m.groups,
      perms: patch.perms !== undefined ? patch.perms : m.perms,
    });
    await call(m, 'PUT', '/grant', g);     // la máquina administrada es la que aplica el permiso
    Object.assign(m, { perm: g.perm, folders: g.folders, groups: g.groups, perms: g.perms });
  }
  save();
  await poll(m);
}
export async function remove(id) {
  const m = find(id);
  if (!m) throw Object.assign(new Error('No existe esa máquina'), { status: 404 });
  let warning = '';
  try { await call(m, 'DELETE', '/owner'); }
  catch (e) { warning = `No se pudo liberar en la máquina (${e.message}); se quitó de aquí igual. Allí: npm run managed -- release`; }
  state.machines = state.machines.filter(x => x !== m);
  live.delete(id);
  save();
  return { ok: true, warning };
}
export const accessLog = id => { const m = find(id); return m ? call(m, 'GET', '/log?limit=200') : Promise.reject(Object.assign(new Error('No existe'), { status: 404 })); };

// ---------- acciones sobre sesiones remotas ----------
export async function createRemote(id, body) {
  const m = find(id);
  if (!m) throw Object.assign(new Error('No existe esa máquina'), { status: 404 });
  await call(m, 'POST', '/sessions', body);
  await poll(m);
}
export async function act(full, method, sub = '', body) {
  const p = parse(full);
  if (!p) throw Object.assign(new Error('Máquina desconocida'), { status: 404 });
  const r = await call(p.m, method, `/sessions/${encodeURIComponent(p.name)}${sub}`, body);
  await poll(p.m);
  return r;
}

// ---------- terminal reenviada ----------
// El navegador habla con este servidor; este abre la terminal en la máquina dueña y copia en ambos sentidos.
// readOnly: el usuario del central solo puede ver (aunque la máquina permita más); user: quién mira
export function proxyTerminal(ws, full, cols, rows, { readOnly = false, user = '' } = {}) {
  const p = parse(full);
  if (!p) return ws.close(4000, 'bad session');
  const u = new URL(p.m.url.replace(/^http/, 'ws') + '/api/managed/ws');
  u.searchParams.set('session', p.name); u.searchParams.set('cols', cols); u.searchParams.set('rows', rows);
  const up = new WebSocket(u, { headers: { authorization: `HermesOwner ${p.m.credential}`, ...(user ? { 'x-hermes-user': encodeURIComponent(user).slice(0, 120) } : {}) }, handshakeTimeout: 8000 });
  const queue = [];
  up.on('open', () => { for (const [d, b] of queue) up.send(d, { binary: b }); queue.length = 0; });
  up.on('message', (d, b) => { if (ws.readyState === ws.OPEN) ws.send(d, { binary: b }); });
  up.on('close', (code, reason) => { if (ws.readyState === ws.OPEN) ws.close(code === 1005 || code === 1006 ? 4002 : code, String(reason || 'remote closed').slice(0, 100)); });
  up.on('error', () => { if (ws.readyState === ws.OPEN) ws.close(4002, 'máquina no disponible'); });
  // la máquina rechazó la terminal: sesión no compartida (404) o ya no te reconoce como Owner (401)
  up.on('unexpected-response', (req, res) => {
    res.resume(); req.destroy();
    const why = res.statusCode === 404 ? 'sesión no compartida' : res.statusCode === 401 ? 'la máquina ya no te reconoce como Owner' : `máquina: HTTP ${res.statusCode}`;
    if (ws.readyState === ws.OPEN) ws.close(4003, why);
  });
  ws.on('message', (d, b) => {
    if (b && readOnly) return;   // teclado de quien solo puede ver: se descarta aquí
    if (up.readyState === up.OPEN) up.send(d, { binary: b }); else queue.push([d, b]);
  });
  ws.on('close', () => { try { up.close(); } catch {} });
}

// ---------- sesiones guardadas de las máquinas (etapa 2) ----------
// Mismo formato que las locales, con nombre "<máquina>:<nombre>" y la máquina a la vista.
const mapSaved = (m, perm, s) => ({
  ...s, name: `${m.id}:${s.name}`, rname: s.name, machine: m.id, machineName: m.name, perm: s.perm || perm, rgroup_id: s.group_id ?? null,
  live: s.live ? `${m.id}:${s.live}` : null,
  group_id: `m:${m.id}:${s.group_id ?? 0}`,   // los grupos de cada máquina son suyos
});
export async function savedLists({ status, q } = {}) {
  const qs = new URLSearchParams({ status: status || 'active', q: q || '' });
  const out = { sessions: [], counts: { active: 0, archived: 0 }, errors: [] };
  await Promise.all(state.machines.map(async m => {
    if (m.paused || live.get(m.id)?.status !== 'ok') return;
    try {
      const d = await call(m, 'GET', `/saved?${qs}`, undefined, 4000);
      const perm = permOf(m);
      out.sessions.push(...d.sessions.map(s => mapSaved(m, perm, s)));
      out.counts.active += d.counts.active || 0;
      out.counts.archived += d.counts.archived || 0;
    } catch (e) { out.errors.push(`${m.name}: ${e.message}`); }
  }));
  return out;
}
export async function savedDetail(full) {
  const p = parse(full);
  if (!p) throw Object.assign(new Error('Máquina desconocida'), { status: 404 });
  return mapSaved(p.m, permOf(p.m), await call(p.m, 'GET', `/saved/${encodeURIComponent(p.name)}`));
}
export async function savedOpen(full) {
  const p = parse(full);
  if (!p) throw Object.assign(new Error('Máquina desconocida'), { status: 404 });
  const o = await call(p.m, 'POST', `/saved/${encodeURIComponent(p.name)}/open`, {}, 15000);
  await poll(p.m);   // que la sesión recién abierta ya esté en la lista
  return { ...o, name: `${p.m.id}:${o.name}` };
}

// ---------- reenvío genérico (etapa 3 y edición de guardadas) ----------
// Pasa el pedido tal cual a la API del Owner en la máquina (/api/managed/…), que aplica sus reglas.
// JSON ya leído → se reenvía como JSON; cualquier otro cuerpo (p. ej. un archivo adjunto) va en streaming.
export async function forward(id, method, p, req) {
  const m = find(id);
  if (!m) throw Object.assign(new Error('Máquina desconocida'), { status: 404 });
  const headers = { authorization: `HermesOwner ${m.credential}`, ...userHeader() };
  let body, duplex;
  if (!['GET', 'HEAD'].includes(method)) {
    // ya leído (JSON, por express.json) → se reenvía como JSON; si no, el cuerpo sigue sin leer y va en streaming
    if (req.readableEnded) { headers['content-type'] = 'application/json'; body = JSON.stringify(req.body ?? {}); }
    else if (req.headers['content-length'] !== '0' && (req.headers['content-length'] || req.headers['transfer-encoding'])) {
      headers['content-type'] = req.headers['content-type'] || 'application/octet-stream';
      if (req.headers['x-filename']) headers['x-filename'] = req.headers['x-filename'];
      if (req.headers['content-length']) headers['content-length'] = req.headers['content-length'];
      body = req; duplex = 'half';
    }
  }
  let r;
  try { r = await fetch(m.url + '/api/managed' + p, { method, headers, body, duplex, signal: AbortSignal.timeout(180_000) }); }
  catch (e) { console.warn("[máquinas] reenvío", m.name, e.cause?.code || e.message, e.cause?.message || ""); throw Object.assign(new Error(`${m.name} no responde`), { status: 502 }); }
  const data = await r.json().catch(() => ({}));
  if (r.ok && method !== 'GET') poll(m).catch(() => {});
  return { status: r.status, data };
}
// "<máquina>:<nombre>" → [id, nombre]
export function split(full) { const p = parse(full); return p ? [p.m.id, p.name] : null; }

// ---------- P-08: buscar también en el historial de las máquinas ----------
export async function searchAll(q) {
  const out = { sessions: [], total: 0, errors: [] };
  await Promise.all(state.machines.map(async m => {
    if (m.paused || live.get(m.id)?.status !== 'ok') return;
    try {
      const d = await call(m, 'GET', `/local/search?q=${encodeURIComponent(q)}`, undefined, 8000);
      out.total += d.total || 0;
      out.sessions.push(...d.sessions.map(s => ({ ...s, machine: m.id, machineName: m.name, perm: s.perm || permOf(m),
        live: s.live ? `${m.id}:${s.live}` : null, saved: s.saved ? `${m.id}:${s.saved}` : null })));
    } catch (e) { out.errors.push(`${m.name}: ${e.message}`); }
  }));
  return out;
}
