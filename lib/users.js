// P-09 · Usuarios del HermesWeb central: cuentas, roles, permisos por máquina, invitaciones,
// segundo factor (TOTP) y registro general. Diseño: docs/P-09-equipos.md
//
// Roles: owner (todo) · supervisor · developer (ven/controlan solo lo que el Owner les asigna).
// Permisos: por usuario y "destino" ('local' = las sesiones de este HermesWeb, o el id de una
// máquina administrada), con permiso (view/control/admin) y opcionalmente solo algunas carpetas.
// Se guardan en la base de HermesWeb (hermes.db), que tiene respaldo diario.
import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { getDb } from './db.js';

const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const ROLES = ['owner', 'supervisor', 'developer'];
export const ROLE_LABEL = { owner: 'Owner', supervisor: 'Supervisor', developer: 'Desarrollador' };
export const PERMS = ['view', 'control', 'admin'];
export const LOGIN_RE = /^[a-z0-9._-]{2,32}$/;
const INVITE_HOURS = 48;
const sha = s => createHash('sha256').update(String(s)).digest('hex');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY,
  login       TEXT    NOT NULL UNIQUE,
  name        TEXT    NOT NULL,
  role        TEXT    NOT NULL CHECK (role IN ('owner', 'supervisor', 'developer')),
  pass_salt   TEXT    NOT NULL DEFAULT '',
  pass_hash   TEXT    NOT NULL DEFAULT '',
  totp_secret TEXT    NOT NULL DEFAULT '',
  active      INTEGER NOT NULL DEFAULT 1,
  version     INTEGER NOT NULL DEFAULT 1,      -- cambia → se cierran sus sesiones web
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  last_login  TEXT
);
CREATE TABLE IF NOT EXISTS user_access (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target  TEXT    NOT NULL,                     -- 'local' o id de máquina
  perm    TEXT    NOT NULL CHECK (perm IN ('view', 'control', 'admin')),
  folders TEXT    NOT NULL DEFAULT '',          -- JSON: [] o lista de carpetas ('' = todo)
  PRIMARY KEY (user_id, target)
);
CREATE TABLE IF NOT EXISTS invites (
  token_hash TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
  id     INTEGER PRIMARY KEY,
  ts     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  user   TEXT    NOT NULL DEFAULT '',
  action TEXT    NOT NULL,
  target TEXT    NOT NULL DEFAULT '',
  detail TEXT    NOT NULL DEFAULT '',
  ip     TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS audit_ts ON audit(ts);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;
let ready = false;
const db = () => { const d = getDb(); if (!ready) { d.exec(SCHEMA); ready = true; } return d; };

// ---------- contraseñas ----------
async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64, SCRYPT);
  return { salt: salt.toString('base64'), hash: hash.toString('base64') };
}
export async function checkUserPassword(u, password) {
  if (!u?.pass_hash || typeof password !== 'string' || !password || password.length > 1024) return false;
  const hash = await scryptAsync(password, Buffer.from(u.pass_salt, 'base64'), 64, SCRYPT);
  return timingSafeEqual(hash, Buffer.from(u.pass_hash, 'base64'));
}
export const passwordProblem = p => (typeof p !== 'string' || p.length < 10 ? 'La contraseña debe tener al menos 10 caracteres' : p.length > 200 ? 'Contraseña demasiado larga' : '');

// ---------- usuarios ----------
const pub = u => u && ({ id: u.id, login: u.login, name: u.name, role: u.role, roleLabel: ROLE_LABEL[u.role], active: !!u.active,
  totp: !!u.totp_secret, pending: !u.pass_hash, created_at: u.created_at, last_login: u.last_login });
export const get = id => db().prepare('SELECT * FROM users WHERE id = ?').get(id);
export const byLogin = login => db().prepare('SELECT * FROM users WHERE login = ?').get(String(login || '').toLowerCase());
export const firstOwner = () => db().prepare("SELECT * FROM users WHERE role = 'owner' AND active = 1 ORDER BY id LIMIT 1").get();
export const count = () => db().prepare('SELECT COUNT(*) n FROM users').get().n;
export function list() {
  return db().prepare('SELECT * FROM users ORDER BY role, name COLLATE NOCASE').all().map(u => ({ ...pub(u), access: accessOf(u.id) }));
}
export const publicUser = pub;

// Migración: la contraseña actual de HermesWeb (auth.json) pasa a ser la de la cuenta Owner
export function ensureOwner(auth, name) {
  if (!count()) {
    db().prepare("INSERT INTO users (login, name, role, pass_salt, pass_hash) VALUES ('owner', ?, 'owner', ?, ?)")
      .run(name || 'Owner', auth?.salt || '', auth?.hash || '');
    if (auth?.updated) db().prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('auth_updated', ?)").run(auth.updated);
  }
  syncOwnerFromAuth(auth);
}
// `npm run set-password` cambia auth.json (en Docker no tiene acceso a la base): cuando cambia,
// esa contraseña pasa a ser la del Owner principal
export function syncOwnerFromAuth(auth) {
  if (!auth?.hash || !auth.updated) return;
  const d = db();
  const seen = d.prepare("SELECT value FROM meta WHERE key = 'auth_updated'").get()?.value;
  if (seen === auth.updated) return;
  const o = firstOwner();
  if (o) d.prepare('UPDATE users SET pass_salt = ?, pass_hash = ?, version = version + 1 WHERE id = ?').run(auth.salt, auth.hash, o.id);
  d.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('auth_updated', ?)").run(auth.updated);
}
// (sin uso con Docker) cambia la del Owner principal directamente en la base
export async function setOwnerPassword(password, name) {
  const { salt, hash } = await hashPassword(password);
  const o = firstOwner();
  if (o) db().prepare('UPDATE users SET pass_salt = ?, pass_hash = ?, version = version + 1 WHERE id = ?').run(salt, hash, o.id);
  else db().prepare("INSERT INTO users (login, name, role, pass_salt, pass_hash) VALUES ('owner', ?, 'owner', ?, ?)").run(name || 'Owner', salt, hash);
}

const bad = (status, msg) => Object.assign(new Error(msg), { status });
export function create({ login, name, role }) {
  login = String(login || '').trim().toLowerCase();
  if (!LOGIN_RE.test(login)) throw bad(400, 'Usuario inválido: 2 a 32 letras minúsculas, números, punto, - o _');
  if (byLogin(login)) throw bad(409, `Ya existe el usuario «${login}»`);
  if (!ROLES.includes(role)) throw bad(400, 'Rol inválido');
  name = String(name || '').trim().slice(0, 60) || login;
  return Number(db().prepare('INSERT INTO users (login, name, role) VALUES (?, ?, ?)').run(login, name, role).lastInsertRowid);
}
export function update(id, { name, role, active }) {
  const u = get(id);
  if (!u) throw bad(404, 'No existe ese usuario');
  if ((role && role !== 'owner' && u.role === 'owner') || active === false) {
    const owners = db().prepare("SELECT COUNT(*) n FROM users WHERE role = 'owner' AND active = 1 AND id != ?").get(id).n;
    if (u.role === 'owner' && !owners) throw bad(400, 'Tiene que quedar al menos un Owner activo');
  }
  if (role !== undefined && !ROLES.includes(role)) throw bad(400, 'Rol inválido');
  db().prepare('UPDATE users SET name = ?, role = ?, active = ?, version = version + ? WHERE id = ?').run(
    name !== undefined ? String(name).trim().slice(0, 60) || u.name : u.name,
    role ?? u.role,
    active === undefined ? u.active : active ? 1 : 0,
    (active === false || (role && role !== u.role)) ? 1 : 0,   // desactivar o cambiar de rol cierra sus sesiones
    id);
}
export function remove(id) {
  const u = get(id);
  if (!u) throw bad(404, 'No existe ese usuario');
  if (u.role === 'owner' && !db().prepare("SELECT COUNT(*) n FROM users WHERE role = 'owner' AND active = 1 AND id != ?").get(id).n)
    throw bad(400, 'Tiene que quedar al menos un Owner activo');
  db().prepare('DELETE FROM users WHERE id = ?').run(id);
}
export async function setPassword(id, password) {
  const p = passwordProblem(password);
  if (p) throw bad(400, p);
  const { salt, hash } = await hashPassword(password);
  db().prepare('UPDATE users SET pass_salt = ?, pass_hash = ?, version = version + 1 WHERE id = ?').run(salt, hash, id);
}
export const touchLogin = id => db().prepare("UPDATE users SET last_login = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?").run(id);

// ---------- permisos ----------
export function accessOf(userId) {
  return db().prepare('SELECT target, perm, folders FROM user_access WHERE user_id = ? ORDER BY target').all(userId)
    .map(a => ({ target: a.target, perm: a.perm, folders: a.folders ? JSON.parse(a.folders) : null }));
}
export function setAccess(userId, list) {
  if (!get(userId)) throw bad(404, 'No existe ese usuario');
  const d = db();
  d.exec('BEGIN');
  try {
    d.prepare('DELETE FROM user_access WHERE user_id = ?').run(userId);
    const ins = d.prepare('INSERT INTO user_access (user_id, target, perm, folders) VALUES (?, ?, ?, ?)');
    for (const a of list || []) {
      if (!a?.target || !PERMS.includes(a.perm)) continue;
      const folders = Array.isArray(a.folders) && a.folders.length
        ? JSON.stringify([...new Set(a.folders.map(f => String(f).trim().replace(/\/+$/, '')).filter(f => /^(~|\/)/.test(f)))].slice(0, 50)) : '';
      ins.run(userId, String(a.target).slice(0, 40), a.perm, folders);
    }
    d.exec('COMMIT');
  } catch (e) { d.exec('ROLLBACK'); throw e; }
}

// ---------- invitaciones ----------
export function invite(userId) {
  const token = randomBytes(24).toString('base64url');
  db().prepare('DELETE FROM invites WHERE user_id = ?').run(userId);
  db().prepare('INSERT INTO invites (token_hash, user_id, expires) VALUES (?, ?, ?)').run(sha(token), userId, Date.now() + INVITE_HOURS * 3600e3);
  return { token, expires: Date.now() + INVITE_HOURS * 3600e3 };
}
export function inviteUser(token) {
  const row = db().prepare('SELECT * FROM invites WHERE token_hash = ?').get(sha(token));
  if (!row || row.expires < Date.now()) return null;
  const u = get(row.user_id);
  return u?.active ? u : null;
}
export async function acceptInvite(token, password) {
  const u = inviteUser(token);
  if (!u) throw bad(400, 'La invitación no es válida o ya venció: pide una nueva');
  await setPassword(u.id, password);
  db().prepare('DELETE FROM invites WHERE user_id = ?').run(u.id);
  return get(u.id);
}

// ---------- segundo factor (TOTP, RFC 6238: 6 dígitos cada 30 s) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32encode = buf => { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; };
const b32decode = s => { let bits = ''; for (const c of s.replace(/=+$/, '').toUpperCase()) { const v = B32.indexOf(c); if (v < 0) continue; bits += v.toString(2).padStart(5, '0'); } const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
export function totpCode(secret, t = Date.now(), offset = 0) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(t / 30000) + offset));
  const h = createHmac('sha1', b32decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
export const totpOk = (secret, code) => !!secret && /^\d{6}$/.test(String(code || '').trim()) && [-1, 0, 1].some(o => totpCode(secret, Date.now(), o) === String(code).trim());
export const newTotpSecret = () => b32encode(randomBytes(20));
export const setTotp = (id, secret) => db().prepare('UPDATE users SET totp_secret = ? WHERE id = ?').run(secret || '', id);

// ---------- registro general ----------
export function audit(user, action, target = '', detail = '', ip = '') {
  try { db().prepare('INSERT INTO audit (user, action, target, detail, ip) VALUES (?, ?, ?, ?, ?)').run(user || '', action, String(target).slice(0, 200), String(detail).slice(0, 500), ip || ''); } catch {}
}
export function auditList({ user, limit = 300 } = {}) {
  const q = user ? db().prepare('SELECT * FROM audit WHERE user = ? ORDER BY id DESC LIMIT ?').all(user, limit)
    : db().prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(limit);
  return q;
}
