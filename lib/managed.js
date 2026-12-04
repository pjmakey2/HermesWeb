// P-07 · Modo "máquina administrada": esta máquina comparte sesiones con el HermesWeb de sus Owners.
// (P-09: puede tener varios Owners a la vez —p. ej. el central de la empresa y el personal del
//  desarrollador—, cada uno con su propio permiso y filtro.)
// Diseño: docs/P-07-maquinas-administradas.md
//
// - Clave de adopción HMK-XXXX-XXXX-XXXX-XXXX: un solo uso, vence a los 7 días (npm run managed -- enroll).
// - Al adoptarla, el Owner recibe una credencial exclusiva; aquí se guarda solo su hash.
// - El filtro (qué sesiones se comparten) y el permiso (ver / controlar / administrar) se aplican
//   AQUÍ en cada pedido: lo no compartido nunca sale de esta máquina.
// - Registro de accesos: ~/.local/share/hermesweb/access.log (JSONL).
import express from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname, platform } from 'node:os';
import path from 'node:path';

export const PERMS = ['view', 'control', 'admin'];
export const PERM_LABEL = { view: 'ver', control: 'controlar', admin: 'administrar' };
const rank = p => PERMS.indexOf(p);
const ENROLL_DAYS = 7;
const sha = s => createHash('sha256').update(String(s)).digest('hex');
const sameHash = (a, b) => a && b && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const expandHome = p => (p || '').replace(/^~(?=$|\/)/, homedir());
const pretty = p => (p && (p === homedir() || p.startsWith(homedir() + '/')) ? '~' + p.slice(homedir().length) : p || '');

// ---------- estado en disco ----------
let FILE, LOG;
let cache = { mtime: -1, data: {} };
export function configure({ configDir, dataDir }) {
  FILE = path.join(configDir, 'managed.json');
  LOG = path.join(dataDir, 'access.log');
}
function load() {
  let st; try { st = statSync(FILE); } catch { cache = { mtime: -1, data: {} }; return cache.data; }
  if (st.mtimeMs !== cache.mtime) {
    try { cache = { mtime: st.mtimeMs, data: JSON.parse(readFileSync(FILE, 'utf8')) }; } catch { cache = { mtime: st.mtimeMs, data: {} }; }
    const d = cache.data;
    if (d.owner && !d.owners) { d.owners = [d.owner]; delete d.owner; }   // formato anterior: un solo Owner
    d.owners ||= [];
  }
  return cache.data;
}
const owners = () => load().owners || [];
function save(data) {
  mkdirSync(path.dirname(FILE), { recursive: true, mode: 0o700 });
  const tmp = FILE + '.tmp';
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(tmp, FILE);
  cache = { mtime: -1, data };
}

export function log(entry) {
  try {
    mkdirSync(path.dirname(LOG), { recursive: true, mode: 0o700 });
    appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
  } catch {}
}
export function readLog(limit = 200) {
  try { return readFileSync(LOG, 'utf8').trim().split('\n').slice(-limit).reverse().map(l => JSON.parse(l)); } catch { return []; }
}

// ---------- clave de adopción (CLI) ----------
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // sin 0/O ni 1/I
export function enroll() {
  const d = load();
  const b = randomBytes(16);
  const raw = [...b].map(x => ALPHA[x % ALPHA.length]).join('');
  const key = `HMK-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
  save({ ...d, enroll: { hash: sha(key), expires: Date.now() + ENROLL_DAYS * 864e5 } });
  return { key, expires: Date.now() + ENROLL_DAYS * 864e5 };
}
// name: quitar solo ese Owner (por nombre o id); sin name: todos
export function release(by = 'cli', name = null) {
  const d = load();
  const gone = d.owners.filter(o => !name || o.name === name || o.id === name);
  if (name && !gone.length) throw new Error(`No hay un Owner «${name}». Owners: ${d.owners.map(o => o.name).join(', ') || 'ninguno'}`);
  for (const o of gone) log({ action: 'release', owner: o.name, by });
  save({ ...d, owners: d.owners.filter(o => !gone.includes(o)) });
  return gone.map(o => o.name);
}
export const status = () => {
  const d = load();
  return {
    owners: d.owners.map(o => ({ name: o.name, perm: o.grant.perm, folders: o.grant.folders, groups: o.grant.groups || [], adoptedAt: o.adoptedAt })),
    enroll: d.enroll ? { expires: d.enroll.expires, expired: Date.now() > d.enroll.expires } : null,
  };
};
const keyOk = key => {
  const d = load();
  return !!(d.enroll && Date.now() < d.enroll.expires && sameHash(sha(String(key || '').trim().toUpperCase()), d.enroll.hash));
};

// ---------- permiso y filtro ----------
// grant = { perm, folders, groups, perms, notify }
//   folders: null = todas las sesiones · [] o lista de carpetas compartidas
//   groups:  grupos de sesiones guardadas compartidos (también comparte las sesiones abiertas de esas guardadas)
//   perms:   permiso distinto por carpeta, p. ej. { "~/projects/Interno": "view" } (la más específica gana)
const cleanPath = f => String(f).trim().replace(/\/+$/, '');
export function cleanGrant(g = {}) {
  const perm = PERMS.includes(g.perm) ? g.perm : 'view';
  const folders = Array.isArray(g.folders)
    ? [...new Set(g.folders.map(cleanPath).filter(f => /^(~|\/)/.test(f)))].slice(0, 50)
    : null;
  const groups = folders && Array.isArray(g.groups) ? [...new Set(g.groups.map(x => String(x).trim()).filter(Boolean))].slice(0, 50) : [];
  const perms = {};
  for (const [f, p] of Object.entries(g.perms || {})) if (PERMS.includes(p) && /^(~|\/)/.test(cleanPath(f))) perms[cleanPath(f)] = p;
  return { perm, folders, groups, perms, notify: g.notify !== false };
}
const under = (cwd, f) => { const d = expandHome(f); return cwd === d || cwd.startsWith(d + '/'); };
// grupo de una sesión: el de su guardada (las abiertas se buscan por su ID de conversación)
let groupOfUuid = () => null;
export const setGroupResolver = fn => { groupOfUuid = fn; };
const groupOf = s => s.group !== undefined ? s.group : s.uuid ? groupOfUuid(s.uuid) : null;
export function shared(s, g) {
  if (!g) return false;
  if (!g.folders) return true;
  const cwd = s.cwd || '';
  if (g.folders.some(f => under(cwd, f))) return true;
  const grp = g.groups?.length ? groupOf(s) : null;
  return !!grp && g.groups.some(x => grp === x || grp.startsWith(x + ' / '));
}
// permiso sobre una sesión concreta: el de su carpeta si tiene uno propio, si no el de la máquina
export const sharedAny = s => owners().some(o => shared(s, o.grant));
export function permFor(s, g) {
  if (!g) return null;
  const cwd = s?.cwd || '';
  const hit = Object.keys(g.perms || {}).filter(f => under(cwd, f)).sort((a, b) => b.length - a.length)[0];
  return hit ? g.perms[hit] : g.perm;
}
export const can = (perm, g, s = null) => !!g && rank(s ? permFor(s, g) : g.perm) >= rank(perm);

// ---------- quién está mirando (para el indicador 👁 del desarrollador) ----------
const watching = new Map();   // sesión -> Map(quién -> cantidad de terminales abiertas)
export const watchers = name => [...(watching.get(name)?.values() || [])].reduce((a, n) => a + n, 0);
export const watchedBy = name => [...(watching.get(name)?.keys() || [])];
// los Owners de esta máquina (para el cartel 🛡); null si no está administrada
export function ownerInfo() {
  const os = owners();
  return os.length ? os.map(o => ({ name: o.name, perm: o.grant.perm, permLabel: PERM_LABEL[o.grant.perm], folders: o.grant.folders, groups: o.grant.groups || [] })) : null;
}

// ---------- autenticación del Owner ----------
function ownerFrom(req) {
  const m = /^HermesOwner\s+(\S+)$/i.exec(req.headers.authorization || '');
  if (!m) return null;
  const h = sha(m[1]);
  return owners().find(o => sameHash(h, o.credHash)) || null;
}
// usuario del central que actúa (P-09): lo informa el central, que ya se autenticó con su credencial
const who = req => { try { return decodeURIComponent(String(req.headers['x-hermes-user'] || '')).replace(/[\r\n]/g, '').slice(0, 60) || undefined; } catch { return undefined; } };
export const wsUser = who;
export const authWs = req => ownerFrom(req);

// ---------- rutas: /api/managed/* (montadas ANTES del login por cookie) ----------
export function router({ listSessions, createSession, renameSession, killSession, pasteText, version, hostLabel, saved, groups, forward }) {
  const r = express.Router();
  const ulog = (req, e) => log({ ...e, owner: req.owner.name, user: who(req) });
  const info = async () => {
    const all = await listSessions();
    return {
      name: hostLabel(), hostname: hostname(), platform: platform(), version,
      sessions: all.length,
      folders: [...new Set(all.map(s => pretty(s.cwd)).filter(Boolean))].sort().slice(0, 40),
      groups: groups().map(g => g.path).slice(0, 60),
    };
  };

  // ficha de la máquina, para confirmar antes de adoptarla
  r.post('/hello', async (req, res) => {
    if (!keyOk(req.body?.key)) return res.status(403).json({ error: 'Clave inválida, vencida o ya usada' });
    if (req.body?.owner?.id && owners().some(o => o.id === req.body.owner.id)) return res.status(409).json({ error: 'Ya administras esta máquina' });
    res.json({ ...(await info()), owners: owners().map(o => o.name) });
  });

  r.post('/adopt', async (req, res) => {
    const d = load();
    if (!keyOk(req.body?.key)) return res.status(403).json({ error: 'Clave inválida, vencida o ya usada' });
    const o = req.body?.owner || {};
    if (!o.id || !o.name) return res.status(400).json({ error: 'Falta el Owner' });
    if (d.owners.some(x => x.id === o.id)) return res.status(409).json({ error: 'Ya administras esta máquina' });
    const credential = randomBytes(32).toString('hex');
    const owner = { id: String(o.id).slice(0, 64), name: String(o.name).slice(0, 80), credHash: sha(credential), grant: cleanGrant(req.body?.grant), adoptedAt: Date.now() };
    save({ ...d, enroll: null, owners: [...d.owners, owner] });   // la clave de adopción ya no sirve
    log({ action: 'adopt', owner: owner.name, perm: owner.grant.perm, folders: owner.grant.folders });
    res.json({ credential, ...(await info()) });
  });

  // de aquí en adelante, solo el Owner con su credencial
  r.use((req, res, next) => {
    const o = ownerFrom(req);
    if (!o) return res.status(401).json({ error: 'Credencial de Owner inválida (¿la máquina fue liberada?)' });
    req.owner = o;
    next();
  });
  const deny = (res, g, s) => res.status(403).json({ error: `Tu permiso${s ? ' en esta sesión' : ' en esta máquina'} es «${PERM_LABEL[permFor(s, g)]}»` });
  const need = perm => (req, res, next) => can(perm, req.owner.grant) ? next() : deny(res, req.owner.grant);
  const own = async (req, res) => {
    const s = (await listSessions()).find(x => x.name === req.params.name);
    if (!s || !shared(s, req.owner.grant)) { res.status(404).json({ error: 'Sesión no compartida o inexistente' }); return null; }
    return s;
  };

  r.get('/sessions', async (req, res) => {
    const list = (await listSessions()).filter(s => shared(s, req.owner.grant)).map(s => ({ ...s, cwd: pretty(s.cwd), perm: permFor(s, req.owner.grant), saved: s.uuid ? saved().byUuid(s.uuid) : null }));
    res.json({ machine: await info().then(i => ({ name: i.name, hostname: i.hostname, version: i.version })), grant: req.owner.grant, sessions: list });
  });
  r.put('/grant', (req, res) => {
    const d = load();
    const o = d.owners.find(x => x.id === req.owner.id);
    o.grant = cleanGrant(req.body);
    save(d);
    ulog(req, { action: 'grant', perm: o.grant.perm, folders: o.grant.folders });
    res.json({ grant: o.grant });
  });
  // cada Owner puede quitarse a sí mismo (a los demás, solo desde la máquina)
  r.delete('/owner', (req, res) => { release(who(req) ? `${req.owner.name} (${who(req)})` : req.owner.name, req.owner.id); res.json({ ok: true }); });
  r.get('/log', (req, res) => res.json({ entries: readLog(Number(req.query.limit) || 200) }));

  // ---------- sesiones guardadas (etapa 2): ver las compartidas y abrirlas ----------
  // se comparte una guardada si la carpeta donde se abriría entra en el filtro
  const savedCwd = s => s.transcript?.cwd || expandHome(s.cwd) || homedir();
  const savedShared = (s, g) => shared({ cwd: savedCwd(s), group: s.group || null }, g);
  const savedPerm = (s, g) => permFor({ cwd: savedCwd(s) }, g);
  r.get('/saved', async (req, res) => {
    const d = await saved().list({ status: req.query.status, q: req.query.q });
    const sessions = d.sessions.filter(s => savedShared(s, req.owner.grant)).map(s => ({ ...s, perm: savedPerm(s, req.owner.grant) }));
    res.json({ sessions, groups: d.groups, counts: { active: sessions.filter(s => s.status === 'active').length, archived: sessions.filter(s => s.status === 'archived').length } });
  });
  const ownSaved = async (req, res) => {
    const d = await saved().detail(req.params.ref);
    if (!d || !savedShared(d, req.owner.grant)) { res.status(404).json({ error: 'Sesión guardada no compartida o inexistente' }); return null; }
    return d;
  };
  r.get('/saved/:ref', async (req, res) => { const d = await ownSaved(req, res); if (d) res.json({ ...d, perm: savedPerm(d, req.owner.grant) }); });
  r.post('/saved/:ref/open', async (req, res) => {
    const d = await ownSaved(req, res); if (!d) return;
    if (rank(savedPerm(d, req.owner.grant)) < rank('admin')) return deny(res, req.owner.grant, { cwd: savedCwd(d) });
    try {
      const o = await saved().open(req.params.ref);
      ulog(req, { action: 'open-saved', session: o.name, saved: d.name });
      res.json(o);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ---------- reenvío a la API local, con reglas ----------
  // Para no duplicar código: el Owner usa la misma API que la web local (/api/...), pero solo las
  // rutas de esta tabla, con el permiso mínimo indicado y sobre algo compartido.
  //   [método, patrón, permiso, qué se comprueba]
  const RULES = [
    ['GET', /^\/sessions\/([^/]+)\/diff$/, 'view', 'session'],
    ['GET', /^\/sessions\/([^/]+)\/scroll$/, 'view', 'session'],
    ['POST', /^\/sessions\/([^/]+)\/scroll$/, 'control', 'session'],
    ['POST', /^\/sessions\/([^/]+)\/upload$/, 'control', 'session'],
    ['GET', /^\/saved\/groups$/, 'view', 'none'],
    ['GET', /^\/search$/, 'view', 'none'],
    ['POST', /^\/saved$/, 'admin', 'body-cwd'],
    ['PATCH', /^\/saved\/([^/]+)$/, 'admin', 'saved'],
    ['DELETE', /^\/saved\/([^/]+)$/, 'admin', 'saved'],
    ['PUT', /^\/saved\/([^/]+)\/summary$/, 'control', 'saved'],
    ['POST', /^\/saved\/([^/]+)\/entries$/, 'control', 'saved'],
    ['PATCH', /^\/saved\/([^/]+)\/entries\/\d+$/, 'control', 'saved'],
    ['DELETE', /^\/saved\/([^/]+)\/entries\/\d+$/, 'control', 'saved'],
  ];
  r.all(/^\/local(\/.*)$/, async (req, res) => {
    const sub = req.params[0], g = req.owner.grant;
    const rule = RULES.find(([m, re]) => m === req.method && re.test(sub));
    if (!rule) return res.status(404).json({ error: 'Acción no disponible para el Owner' });
    const [, re, perm, check] = rule;
    const ref = decodeURIComponent(re.exec(sub)[1] || '');
    let target = null;
    if (check === 'session') {
      target = (await listSessions()).find(x => x.name === ref);
      if (!target || !shared(target, g)) return res.status(404).json({ error: 'Sesión no compartida o inexistente' });
    } else if (check === 'saved') {
      const d = await saved().detail(ref);
      if (!d || !savedShared(d, g)) return res.status(404).json({ error: 'Sesión guardada no compartida o inexistente' });
      target = { cwd: savedCwd(d) };
    }
    // crear o mover una guardada: la carpeta nueva también tiene que estar compartida
    if (check === 'body-cwd' || (check === 'saved' && req.body?.cwd !== undefined)) {
      const cwd = expandHome(req.body?.cwd) || homedir();
      if (!shared({ cwd, group: null }, g)) return res.status(403).json({ error: 'Esa carpeta no está entre las compartidas' });
      target ||= { cwd };
    }
    if (rank(target ? permFor(target, g) : g.perm) < rank(perm)) return deny(res, g, target);
    if (req.method !== 'GET') ulog(req, { action: 'api', method: req.method, path: sub });
    req.url = '/api' + sub + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
    req.hermesOwner = req.owner;   // la API local lo acepta en lugar del login (ver server.js)
    // búsqueda: solo conversaciones de lo compartido
    if (sub === '/search') req.hermesSearchFilter = r => ({ ...r, sessions: r.sessions.filter(s => shared({ cwd: s.cwd || '', uuid: s.uuid }, g)).map(s => ({ ...s, perm: permFor({ cwd: s.cwd || '' }, g) })) });
    forward(req, res);
  });

  // uso y costo: de lo compartido (si se comparte todo, el informe completo)
  r.get('/usage', async (req, res) => {
    req.url = '/api/usage' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
    req.hermesOwner = req.owner;
    // si no se comparte todo: solo las sesiones compartidas, y los totales sumados de ellas
    req.hermesUsageFilter = g => {
      if (!req.owner.grant.folders) return g;
      const sessions = g.sessions.filter(s => shared({ cwd: s.cwd || '', group: null }, req.owner.grant));
      const sum = k => sessions.reduce((a, s) => a + (s[k] || 0), 0);
      const month = Object.fromEntries(['input', 'output', 'cache_read', 'cache_write', 'cost', 'messages'].map(k => [k, sum(k)]));
      return { partial: true, sessions, month, today: { cost: sum('today') }, week: null, days: [] };
    };
    forward(req, res);
  });

  r.post('/sessions', need('admin'), async (req, res) => {
    const { name, cwd, command } = req.body || {};
    const dir = expandHome(cwd) || homedir();
    if (!shared({ cwd: dir, group: null }, req.owner.grant)) return res.status(403).json({ error: 'Esa carpeta no está entre las compartidas' });
    if (!can('admin', req.owner.grant, { cwd: dir })) return deny(res, req.owner.grant, { cwd: dir });
    try { await createSession({ name, cwd: dir, command }); ulog(req, { action: 'create', session: name, cwd: pretty(dir) }); res.json({ ok: true }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  r.patch('/sessions/:name', async (req, res) => {
    const s = await own(req, res); if (!s) return;
    if (!can('admin', req.owner.grant, s)) return deny(res, req.owner.grant, s);
    try { await renameSession(req.params.name, req.body?.newName); ulog(req, { action: 'rename', session: req.params.name, to: req.body?.newName }); res.json({ ok: true }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  r.delete('/sessions/:name', async (req, res) => {
    const s = await own(req, res); if (!s) return;
    if (!can('admin', req.owner.grant, s)) return deny(res, req.owner.grant, s);
    try { await killSession(req.params.name); ulog(req, { action: 'kill', session: req.params.name }); res.json({ ok: true }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  r.post('/sessions/:name/paste', async (req, res) => {
    const s = await own(req, res); if (!s) return;
    if (!can('control', req.owner.grant, s)) return deny(res, req.owner.grant, s);
    try { await pasteText(req.params.name, req.body?.text); ulog(req, { action: 'paste', session: req.params.name, chars: String(req.body?.text || '').length }); res.json({ ok: true }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  return r;
}

// Terminal pedida por el Owner: ¿se puede, y en qué modo?
export async function wsAccess(owner, name, listSessions) {
  const s = (await listSessions()).find(x => x.name === name);
  if (!s || !shared(s, owner.grant)) return null;
  return { readOnly: !can('control', owner.grant, s) };
}
export function wsOpened(owner, name, readOnly, user) {
  const label = user ? `${user} (${owner.name})` : owner.name;   // "Ana (Peter (llm0))" o "Peter (llm0)"
  const w = watching.get(name) || new Map();
  w.set(label, (w.get(label) || 0) + 1); watching.set(name, w);
  log({ action: 'open', owner: owner.name, user, session: name, mode: readOnly ? 'ver' : 'controlar' });
  let wrote = false;
  return {
    wrote() { wrote = true; },
    closed() {
      const x = watching.get(name);
      if (x) { const n = (x.get(label) || 1) - 1; n > 0 ? x.set(label, n) : x.delete(label); if (!x.size) watching.delete(name); }
      log({ action: 'close', owner: owner.name, user, session: name, wrote });
    },
  };
}
