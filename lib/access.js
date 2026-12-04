// P-09 · Qué puede hacer cada usuario en este HermesWeb central (además de lo que cada máquina
// administrada ya limita por su lado). Diseño: docs/P-09-equipos.md
//
// Por defecto se niega: el Owner puede todo; para los demás solo valen las rutas de esta tabla,
// sobre sesiones/guardadas de destinos que el Owner les asignó, con el permiso mínimo indicado.
import { homedir } from 'node:os';
import * as users from './users.js';

const RANK = { view: 0, control: 1, admin: 2 };
export const atLeast = (p, need) => p != null && RANK[p] >= RANK[need];
const lower = (a, b) => (a == null ? b : b == null ? a : RANK[a] <= RANK[b] ? a : b);
const HOME = homedir();
const expand = f => f.replace(/^~(?=$|\/)/, HOME);
const under = (cwd, f) => cwd === f || cwd.startsWith(f + '/');

export const isOwner = u => u?.role === 'owner';

// Permiso efectivo de un usuario sobre algo de un destino: { machine?, cwd, perm? }
// - local: las sesiones de este HermesWeb (cwd absoluto)
// - máquina: cwd como lo informa esa máquina ("~/…" o absoluto); perm = lo que la máquina permite
export function permOf(user, item) {
  if (!user) return null;
  const target = item.machine || 'local';
  let p;
  if (isOwner(user)) p = 'admin';
  else {
    const a = users.accessOf(user.id).find(x => x.target === target);
    if (!a) return null;
    if (a.folders) {
      const cwd = item.cwd || '';
      const ok = a.folders.some(f => under(cwd, f) || (!item.machine && under(cwd, expand(f))) || (!item.machine && under(expand(cwd), expand(f))));
      if (!ok) return null;
    }
    p = a.perm;
  }
  return item.machine ? lower(p, item.perm || 'view') : p;
}
export const canSee = (user, item) => permOf(user, item) != null;
export const targetPerm = (user, target) => isOwner(user) ? 'admin' : users.accessOf(user.id).find(a => a.target === target)?.perm ?? null;

// Filtra una lista y deja en cada elemento el permiso efectivo (s.perm)
export function filter(user, list, item = s => s) {
  if (isOwner(user)) return list;
  const out = [];
  for (const s of list) { const p = permOf(user, item(s)); if (p) out.push({ ...s, perm: p }); }
  return out;
}

// ---------- guardia de rutas para quien no es Owner ----------
// sessionInfo(name) → { machine, cwd, perm } | null ; savedInfo(ref) → idem (async)
const OPEN = new Set([
  'GET /api/me', 'PUT /api/me', 'PUT /api/me/password', 'POST /api/me/totp', 'PUT /api/me/totp', 'DELETE /api/me/totp',
  'GET /api/sessions', 'GET /api/saved', 'GET /api/saved/groups', 'GET /api/search', 'GET /api/search/status', 'GET /api/usage',
  'GET /api/settings', 'GET /api/machines', 'GET /api/upload-types', 'GET /api/dictate', 'POST /api/dictate',
  'GET /api/push', 'POST /api/push/subscribe', 'POST /api/push/unsubscribe', 'POST /api/push/check', 'POST /api/logout',
]);
const sessionNeed = (method, sub) =>
  method === 'GET' ? 'view'
  : (method === 'POST' && ['/paste', '/upload', '/scroll'].includes(sub)) ? 'control'
  : 'admin';
const savedNeed = (method, sub) =>
  method === 'GET' ? 'view'
  : (sub === '/summary' || sub.startsWith('/entries')) ? 'control'
  : 'admin';   // abrir, editar, fijar, archivar, eliminar

export function guard({ sessionInfo, savedInfo }) {
  return async (req, res, next) => {
    const u = req.user;
    if (!u || isOwner(u) || req.hermesOwner) return next();
    const p = req.path, m = req.method;
    if (OPEN.has(`${m} ${p}`)) return next();
    const deny = (msg = 'No tienes permiso para esto') => res.status(403).json({ error: msg });
    try {
      let mm;
      if ((mm = /^\/api\/sessions\/([^/]+)(\/.*)?$/.exec(p))) {
        const info = await sessionInfo(decodeURIComponent(mm[1]));
        if (!info) return res.status(404).json({ error: 'No existe la sesión' });
        const need = sessionNeed(m, mm[2] || ''), mine = permOf(u, info);
        if (!mine) return res.status(404).json({ error: 'No existe la sesión' });   // no revelar lo que no puede ver
        return atLeast(mine, need) ? next() : deny(`Necesitas permiso «${{ view: 'ver', control: 'controlar', admin: 'administrar' }[need]}» en esa sesión`);
      }
      if (m === 'POST' && (p === '/api/sessions' || p === '/api/saved')) {
        const b = req.body || {};
        return atLeast(permOf(u, { machine: b.machine, cwd: b.machine ? b.cwd : expand(b.cwd || HOME), perm: 'admin' }), 'admin') ? next()
          : deny('Necesitas permiso «administrar» en esa carpeta');
      }
      if ((mm = /^\/api\/saved\/([^/]+)(\/.*)?$/.exec(p)) && !['groups', 'discover', 'register'].includes(mm[1])) {
        const info = await savedInfo(decodeURIComponent(mm[1]));
        if (!info) return res.status(404).json({ error: 'Sesión guardada no encontrada' });
        const need = savedNeed(m, mm[2] || ''), mine = permOf(u, info);
        if (!mine) return res.status(404).json({ error: 'Sesión guardada no encontrada' });
        return atLeast(mine, need) ? next() : deny();
      }
      if (m === 'GET' && (mm = /^\/api\/machines\/([^/]+)\/saved-groups$/.exec(p)))
        return targetPerm(u, mm[1]) ? next() : deny();
    } catch (e) { return res.status(500).json({ error: e.message }); }
    return deny('Solo el Owner puede hacer esto');
  };
}
