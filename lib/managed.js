// P-07 · Modo "máquina administrada": esta máquina comparte sesiones con el HermesWeb de su Owner.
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
  }
  return cache.data;
}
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
  if (d.owner) throw new Error(`Esta máquina ya está administrada por ${d.owner.name}. Para cambiar de Owner: npm run managed -- release`);
  const b = randomBytes(16);
  const raw = [...b].map(x => ALPHA[x % ALPHA.length]).join('');
  const key = `HMK-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
  save({ ...d, enroll: { hash: sha(key), expires: Date.now() + ENROLL_DAYS * 864e5 } });
  return { key, expires: Date.now() + ENROLL_DAYS * 864e5 };
}
export function release(by = 'cli') {
  const d = load();
  if (d.owner) log({ action: 'release', owner: d.owner.name, by });
  save({ ...d, owner: null });
}
export const status = () => {
  const d = load();
  return {
    owner: d.owner ? { name: d.owner.name, perm: d.owner.grant.perm, folders: d.owner.grant.folders, adoptedAt: d.owner.adoptedAt } : null,
    enroll: d.enroll ? { expires: d.enroll.expires, expired: Date.now() > d.enroll.expires } : null,
  };
};
const keyOk = key => {
  const d = load();
  return !!(d.enroll && Date.now() < d.enroll.expires && sameHash(sha(String(key || '').trim().toUpperCase()), d.enroll.hash));
};

// ---------- permiso y filtro ----------
export function cleanGrant(g = {}) {
  const perm = PERMS.includes(g.perm) ? g.perm : 'view';
  const folders = Array.isArray(g.folders)
    ? [...new Set(g.folders.map(f => String(f).trim().replace(/\/+$/, '')).filter(f => /^(~|\/)/.test(f)))].slice(0, 50)
    : null;   // null = todas las sesiones
  return { perm, folders, notify: g.notify !== false };
}
const grant = () => load().owner?.grant || null;
export function shared(s, g = grant()) {
  if (!g) return false;
  if (!g.folders) return true;
  const cwd = s.cwd || '';
  return g.folders.some(f => { const d = expandHome(f); return cwd === d || cwd.startsWith(d + '/'); });
}
export const can = (perm, g = grant()) => !!g && rank(g.perm) >= rank(perm);

// ---------- quién está mirando (para el indicador 👁 del desarrollador) ----------
const watching = new Map();   // sesión -> { n, wrote }
export const watchers = name => watching.get(name)?.n || 0;
export function ownerInfo() {
  const o = load().owner;
  return o ? { name: o.name, perm: o.grant.perm, permLabel: PERM_LABEL[o.grant.perm], folders: o.grant.folders } : null;
}

// ---------- autenticación del Owner ----------
function ownerFrom(req) {
  const m = /^HermesOwner\s+(\S+)$/i.exec(req.headers.authorization || '');
  const o = load().owner;
  return m && o && sameHash(sha(m[1]), o.credHash) ? o : null;
}
export const authWs = req => ownerFrom(req);

// ---------- rutas: /api/managed/* (montadas ANTES del login por cookie) ----------
export function router({ listSessions, createSession, renameSession, killSession, pasteText, version, hostLabel }) {
  const r = express.Router();
  const sharedSessions = async () => (await listSessions()).filter(s => shared(s));
  const info = async () => {
    const all = await listSessions();
    return {
      name: hostLabel(), hostname: hostname(), platform: platform(), version,
      sessions: all.length,
      folders: [...new Set(all.map(s => pretty(s.cwd)).filter(Boolean))].sort().slice(0, 40),
    };
  };

  // ficha de la máquina, para confirmar antes de adoptarla
  r.post('/hello', async (req, res) => {
    if (load().owner) return res.status(409).json({ error: `Esta máquina ya está administrada por ${load().owner.name}` });
    if (!keyOk(req.body?.key)) return res.status(403).json({ error: 'Clave inválida, vencida o ya usada' });
    res.json(await info());
  });

  r.post('/adopt', async (req, res) => {
    const d = load();
    if (d.owner) return res.status(409).json({ error: `Esta máquina ya está administrada por ${d.owner.name}` });
    if (!keyOk(req.body?.key)) return res.status(403).json({ error: 'Clave inválida, vencida o ya usada' });
    const o = req.body?.owner || {};
    if (!o.id || !o.name) return res.status(400).json({ error: 'Falta el Owner' });
    const credential = randomBytes(32).toString('hex');
    const owner = { id: String(o.id).slice(0, 64), name: String(o.name).slice(0, 80), credHash: sha(credential), grant: cleanGrant(req.body?.grant), adoptedAt: Date.now() };
    save({ ...d, enroll: null, owner });   // la clave de adopción ya no sirve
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
  const need = perm => (req, res, next) => can(perm, req.owner.grant) ? next()
    : res.status(403).json({ error: `Tu permiso en esta máquina es «${PERM_LABEL[req.owner.grant.perm]}»` });
  const own = async (req, res) => {
    const s = (await listSessions()).find(x => x.name === req.params.name);
    if (!s || !shared(s, req.owner.grant)) { res.status(404).json({ error: 'Sesión no compartida o inexistente' }); return null; }
    return s;
  };

  r.get('/sessions', async (req, res) => {
    const list = (await sharedSessions()).map(s => ({ ...s, cwd: pretty(s.cwd) }));
    res.json({ machine: await info().then(i => ({ name: i.name, hostname: i.hostname, version: i.version })), grant: req.owner.grant, sessions: list });
  });
  r.put('/grant', (req, res) => {
    const d = load();
    d.owner.grant = cleanGrant(req.body);
    save(d);
    log({ action: 'grant', owner: d.owner.name, perm: d.owner.grant.perm, folders: d.owner.grant.folders });
    res.json({ grant: d.owner.grant });
  });
  r.delete('/owner', (req, res) => { release(req.owner.name); res.json({ ok: true }); });
  r.get('/log', (req, res) => res.json({ entries: readLog(Number(req.query.limit) || 200) }));

  r.post('/sessions', need('admin'), async (req, res) => {
    const { name, cwd, command } = req.body || {};
    const dir = expandHome(cwd) || homedir();
    if (!shared({ cwd: dir }, req.owner.grant)) return res.status(403).json({ error: 'Esa carpeta no está entre las compartidas' });
    try { await createSession({ name, cwd: dir, command }); log({ action: 'create', owner: req.owner.name, session: name, cwd: pretty(dir) }); res.json({ ok: true }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  r.patch('/sessions/:name', need('admin'), async (req, res) => {
    if (!await own(req, res)) return;
    try { await renameSession(req.params.name, req.body?.newName); log({ action: 'rename', owner: req.owner.name, session: req.params.name, to: req.body?.newName }); res.json({ ok: true }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  r.delete('/sessions/:name', need('admin'), async (req, res) => {
    if (!await own(req, res)) return;
    try { await killSession(req.params.name); log({ action: 'kill', owner: req.owner.name, session: req.params.name }); res.json({ ok: true }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  r.post('/sessions/:name/paste', need('control'), async (req, res) => {
    if (!await own(req, res)) return;
    try { await pasteText(req.params.name, req.body?.text); log({ action: 'paste', owner: req.owner.name, session: req.params.name, chars: String(req.body?.text || '').length }); res.json({ ok: true }); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  return r;
}

// Terminal pedida por el Owner: ¿se puede, y en qué modo?
export async function wsAccess(owner, name, listSessions) {
  const s = (await listSessions()).find(x => x.name === name);
  if (!s || !shared(s, owner.grant)) return null;
  return { readOnly: !can('control', owner.grant) };
}
export function wsOpened(owner, name, readOnly) {
  const w = watching.get(name) || { n: 0 };
  w.n++; watching.set(name, w);
  log({ action: 'open', owner: owner.name, session: name, mode: readOnly ? 'ver' : 'controlar' });
  let wrote = false;
  return {
    wrote() { wrote = true; },
    closed() {
      const x = watching.get(name);
      if (x && --x.n <= 0) watching.delete(name);
      log({ action: 'close', owner: owner.name, session: name, wrote });
    },
  };
}
