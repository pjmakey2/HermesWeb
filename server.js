import express from 'express';
import { WebSocketServer } from 'ws';
import pty from 'node-pty';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { statSync, copyFileSync, mkdirSync } from 'node:fs';
import { mkdir, writeFile, readFile, unlink } from 'node:fs/promises';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { getDb, findSession } from './lib/db.js';
import { transcriptPath, info as transcriptInfo } from './lib/transcripts.js';
import { usageReport, refreshUsage, sessionCost } from './lib/usage.js';
import { channels as notifyChannels, markSeen, send as notifySend, startWatcher } from './lib/notify.js';
import { startBackups, backupNow, listBackups, BACKUP_DIR } from './lib/backup.js';
import { sessionDiff } from './lib/gitdiff.js';
import { savedRouter } from './lib/saved.js';
import { shellArgs } from './lib/launch.js';
import * as push from './lib/push.js';
import * as dictate from './lib/dictate.js';
import * as managed from './lib/managed.js';
import * as machines from './lib/machines.js';
import { DATA_DIR, groupTree } from './lib/db.js';
import { startCleanup, UPLOAD_DAYS } from './lib/cleanup.js';
import { loginStatus, startLoginWatcher } from './lib/claudeauth.js';
import {
  AUTH_FILE, CONFIG_DIR, loadAuth, checkPassword, makeSessionCookie, clearSessionCookie, validSession,
  loginBlocked, loginFailed, loginOk,
} from './auth.js';
import { homedir, hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 7681);
// Socket tmux por ruta (no -L): así el contenedor Docker y el host comparten el mismo servidor.
const SOCKET = process.env.HERMES_TMUX_SOCKET || path.join(homedir(), '.local', 'state', 'hermesweb', 'tmux.sock');
mkdirSync(path.dirname(SOCKET), { recursive: true, mode: 0o700 });
// En Docker el servidor tmux corre en el HOST: la config tiene que estar en una ruta que el host
// vea igual (~/.config/hermesweb/tmux.conf, montada en la misma ruta).
const IN_DOCKER = !!process.env.HERMES_IN_DOCKER;
let TMUX_CONF = path.join(__dirname, 'tmux.conf');
if (IN_DOCKER) {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const shared = path.join(CONFIG_DIR, 'tmux.conf');
  copyFileSync(TMUX_CONF, shared);
  TMUX_CONF = shared;
}
const SHELL = process.env.SHELL || '/bin/bash';

// ---------- autenticación ----------
// auth.json se relee si cambia (npm run set-password funciona con el servidor corriendo)
let authCache = { mtime: 0, auth: null };
function getAuth() {
  let mtime = 0;
  try { mtime = statSync(AUTH_FILE).mtimeMs; } catch {}
  if (mtime !== authCache.mtime) authCache = { mtime, auth: mtime ? loadAuth() : null };
  return authCache.auth;
}
if (!getAuth()) {
  console.error('No hay contraseña configurada. Ejecuta primero:  npm run set-password');
  process.exit(1);
}

// Token para el CLI (hcw log/summary/register, skill /session-log): ~/.config/hermesweb/api-token
const API_TOKEN_FILE = path.join(CONFIG_DIR, 'api-token');
let API_TOKEN;
try { API_TOKEN = (await readFile(API_TOKEN_FILE, 'utf8')).trim(); } catch {}
if (!API_TOKEN) {
  API_TOKEN = randomBytes(32).toString('hex');
  await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  await writeFile(API_TOKEN_FILE, API_TOKEN + '\n', { mode: 0o600 });
}
function bearerOk(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
  if (!m) return false;
  const a = Buffer.from(m[1]), b = Buffer.from(API_TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

const isSecure = req => req.secure || req.headers['x-forwarded-proto'] === 'https';
const authed = req => validSession(getAuth(), req.headers.cookie) || bearerOk(req);
// Detrás de un proxy local (tailscale serve, caddy…) el Host puede venir reescrito: se acepta
// X-Forwarded-Host solo si la conexión viene de la propia máquina.
const fromLoopback = req => /^(::ffff:)?127\.|^::1$/.test(req.socket.remoteAddress || '');
const sameOrigin = req => {
  const origin = req.headers.origin;
  if (!origin) return true;
  let o; try { o = new URL(origin).host; } catch { return false; }
  if (o === req.headers.host) return true;
  const fwd = fromLoopback(req) && req.headers['x-forwarded-host'];
  return !!fwd && fwd.split(',')[0].trim() === o;
};

// ---------- tmux ----------
const tmuxRaw = (...args) => exec('tmux', ['-S', SOCKET, '-f', TMUX_CONF, ...args], {
  env: { ...process.env, TERM: 'xterm-256color' },
});
// En Docker nunca hay que arrancar el servidor tmux dentro del contenedor (las sesiones
// morirían con él y claude correría sin tus herramientas): new-session exige que ya exista.
async function tmux(...args) {
  if (IN_DOCKER && args[0] === 'new-session') {
    try { await tmuxRaw('show-options', '-s', 'exit-empty'); }
    catch {
      throw new Error('El servidor tmux del host no está corriendo. En el host: ' +
        `tmux -S ${SOCKET} -f ${TMUX_CONF} start-server  (o scripts/deploy.sh, o el servicio hermes-tmux)`);
    }
  }
  return tmuxRaw(...args);
}

const SEP = '|~|'; // tmux escapa caracteres de control en -F, usar ASCII imprimible
const FIELDS = [
  'session_name', 'session_created', 'session_activity', 'session_attached',
  'pane_current_path', 'pane_current_command', 'pane_title', 'pane_dead', 'window_activity', '@hermes_uuid',
];

async function listSessions() {
  try {
    const { stdout } = await tmux('list-panes', '-a', '-F', FIELDS.map(f => `#{${f}}`).join(SEP));
    const seen = new Map();
    for (const line of stdout.split('\n').filter(Boolean)) {
      const v = line.split(SEP);
      const s = Object.fromEntries(FIELDS.map((f, i) => [f, v[i]]));
      if (seen.has(s.session_name)) continue; // primer pane de cada sesión
      seen.set(s.session_name, {
        name: s.session_name,
        created: Number(s.session_created) * 1000,
        activity: Math.max(Number(s.session_activity), Number(s.window_activity)) * 1000,
        attached: Number(s.session_attached),
        cwd: s.pane_current_path,
        command: s.pane_current_command,
        title: s.pane_title,
        dead: s.pane_dead === '1',
        uuid: s['@hermes_uuid'] || '',
      });
    }
    const list = [...seen.values()].sort((a, b) => a.created - b.created);
    await Promise.all(list.map(async s => { s.state = await detectState(s); }));
    return list;
  } catch (e) {
    if (/no server running|error connecting|No such file|no current target/i.test(e.stderr || e.message)) return [];
    throw e;
  }
}

const SHELLS = new Set(['zsh', 'bash', 'sh', 'fish', 'dash']);

// Lee el pie de la pantalla para saber qué hace Claude:
//   busy  → aparece "esc to interrupt"
//   ask   → está pidiendo permiso / una elección
//   idle  → esperando tu próximo mensaje
//   shell → no hay un programa corriendo (solo el shell)
async function detectState(s) {
  if (s.dead) return 'dead';
  if (SHELLS.has(s.command)) return 'shell';
  try {
    const { stdout } = await tmux('capture-pane', '-p', '-t', `=${s.name}:`);
    const tail = stdout.split('\n').filter(l => l.trim()).slice(-14).join('\n');
    if (/esc to interrupt/i.test(tail)) return 'busy';
    if (/Do you want to|Would you like to|❯\s*1\.\s/.test(tail)) return 'ask';
    return 'idle';
  } catch { return 'idle'; }
}

const validName =n => typeof n === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(n);
const expandHome = p => (p || '').replace(/^~(?=$|\/)/, homedir());
const fail = (status, msg) => Object.assign(new Error(msg), { status });
// ruta JSON: devuelve lo que retorne fn (o { ok: true }) y los errores con su status
const route = fn => async (req, res) => {
  try { res.json((await fn(req)) ?? { ok: true }); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
};

// ---------- HTTP ----------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // las peticiones que cambian algo deben venir de esta misma página
  if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req))
    return res.status(403).json({ error: 'Origen no permitido' });
  next();
});

// PWA: el navegador pide el manifiesto y el service worker sin credenciales
for (const f of ['manifest.webmanifest', 'sw.js', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable.png'])
  app.get('/' + f, (req, res) => res.sendFile(path.join(__dirname, 'public', f)));

app.get('/login', (req, res) => {
  if (authed(req)) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.post('/api/login', async (req, res) => {
  const ip = req.ip;
  const wait = loginBlocked(ip);
  if (wait) return res.status(429).json({ error: `Demasiados intentos. Espera ${wait}s.` });
  const ok = await checkPassword(getAuth(), req.body?.password);
  if (!ok) {
    loginFailed(ip);
    console.warn(`[auth] intento fallido desde ${ip}`);
    return res.status(401).json({ error: 'Contraseña incorrecta' });
  }
  loginOk(ip);
  res.setHeader('Set-Cookie', makeSessionCookie(getAuth(), isSecure(req)));
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', clearSessionCookie(isSecure(req)));
  res.json({ ok: true });
});

const VERSION = process.env.HERMES_VERSION || 'dev';

// P-07: API para el Owner de esta máquina (si está administrada). Va antes del login por cookie:
// se autentica con la credencial del Owner (ver lib/managed.js).
managed.configure({ configDir: CONFIG_DIR, dataDir: DATA_DIR });
managed.setGroupResolver(uuid => savedR?.api.groupOfUuid(uuid) ?? null);
let savedR;   // sesiones guardadas (se monta más abajo); el Owner también las ve
app.use('/api/managed', managed.router({
  listSessions, createSession, renameSession, killSession, pasteText, version: VERSION, hostLabel: () => HOST_LABEL,
  saved: () => savedR.api,
  groups: () => groupTree(),
  forward: (req, res) => app.handle(req, res, () => res.status(404).json({ error: 'No encontrado' })),
}));

app.use((req, res, next) => {
  // req.hermesOwner: pedido del Owner de esta máquina, ya validado por lib/managed.js (credencial + reglas)
  if (authed(req) || req.hermesOwner) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'No autenticado' });
  res.redirect('/login');
});

app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/xterm', express.static(path.join(__dirname, 'node_modules/@xterm/xterm')));
app.use('/vendor/addon-fit', express.static(path.join(__dirname, 'node_modules/@xterm/addon-fit')));
app.use('/vendor/marked', express.static(path.join(__dirname, 'node_modules/marked/lib')));
app.use('/vendor/dompurify', express.static(path.join(__dirname, 'node_modules/dompurify/dist')));
app.use('/vendor/fonts', express.static(path.join(__dirname, 'node_modules/@fontsource'), { maxAge: '30d' }));
app.use('/vendor/addon-web-links', express.static(path.join(__dirname, 'node_modules/@xterm/addon-web-links')));

const HOST_LABEL = process.env.HERMES_HOST_LABEL || hostname();

// sesión remota ("<máquina>:<sesión>"): se reenvía a la máquina administrada dueña (P-07)
const isRemote = n => typeof n === 'string' && n.includes(':');
app.use('/api/sessions/:name', (req, res, next) => {
  const full = req.params.name;
  if (!isRemote(full)) return next();
  const p = machines.parse(full);
  if (!p) return res.status(404).json({ error: 'Máquina desconocida' });
  const sub = req.path === '/' ? '' : req.path;
  const direct = (sub === '' && ['PATCH', 'DELETE'].includes(req.method)) || (sub === '/paste' && req.method === 'POST');
  if (direct) return machines.act(full, req.method, sub, req.body).then(d => res.json(d), e => res.status(e.status || 502).json({ error: e.message }));
  // el resto (cambios, scroll, adjuntar…) pasa por las reglas de la máquina
  sendForward(res, p.m.id, req.method, `/local/sessions/${encodeURIComponent(p.name)}${sub}${query(req)}`, req);
});
const query = req => (req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '');
function sendForward(res, id, method, p, req) {
  machines.forward(id, method, p, req).then(r => res.status(r.status).json(r.data), e => res.status(e.status || 502).json({ error: e.message }));
}

app.get('/api/sessions', async (req, res) => {
  try {
    // ?seen=a,b → sesiones que una pestaña visible está mostrando (para no avisar al celular)
    if (typeof req.query.seen === 'string' && req.query.seen) markSeen(req.query.seen.split(',').filter(n => validName(n) || /^[a-z0-9-]+:[A-Za-z0-9_-]+$/.test(n)));
    const sessions = await listSessions();
    const owner = managed.ownerInfo();   // ¿esta máquina está administrada? (cartel 🛡 e indicador 👁)
    for (const s of sessions) {
      if (owner && managed.shared(s)) { s.shared = true; s.watchers = managed.watchers(s.name); }
      const saved = s.uuid ? findSession(s.uuid) : null;
      s.saved = saved ? { id: saved.id, name: saved.name, title: saved.title } : null;
      const file = s.uuid && transcriptPath(s.uuid);
      const c = file ? sessionCost(file, s.uuid) : null;
      s.cost = c === undefined ? transcriptInfo(file)?.cost ?? null : c;
    }
    res.json({ sessions: [...sessions, ...machines.sessions()], machines: machines.list(), managedBy: owner, home: homedir(), host: HOST_LABEL, version: VERSION, login: loginStatus() });
  }
  catch (e) { res.status(500).json({ error: e.stderr || e.message }); }
});

// P-07 etapa 2: la lista incluye las guardadas compartidas de las máquinas administradas
app.get('/api/saved', route(async req => {
  const [local, remote] = await Promise.all([savedR.api.list(req.query), machines.savedLists(req.query)]);
  return {
    ...local,
    sessions: [...local.sessions, ...remote.sessions],
    counts: { ...local.counts, active: (local.counts.active || 0) + remote.counts.active, archived: (local.counts.archived || 0) + remote.counts.archived },
    host: HOST_LABEL,
    machines: machines.list().filter(m => !m.paused).map(m => ({ id: m.id, name: m.name, perm: m.perm })),
    machineErrors: remote.errors,
  };
}));
// guardada de otra máquina ("<máquina>:<nombre>"): ver la ficha y abrirla allá
app.use('/api/saved/:ref', (req, res, next) => {
  const full = req.params.ref;
  if (!isRemote(full)) return next();
  const sub = req.path === '/' ? '' : req.path;
  const job = req.method === 'GET' && sub === '' ? machines.savedDetail(full)
    : req.method === 'POST' && sub === '/open' ? machines.savedOpen(full) : null;
  if (job) return job.then(d => res.json(d), e => res.status(e.status || 502).json({ error: e.message }));
  // editar, fijar, archivar, eliminar, reseña e historia: los aplica la máquina, según el permiso
  const [id, name] = machines.split(full) || [];
  if (!id) return res.status(404).json({ error: 'Máquina desconocida' });
  sendForward(res, id, req.method, `/local/saved/${encodeURIComponent(name)}${sub}`, req);
});
// guardar una sesión en otra máquina (★ Guardar sobre una sesión remota, o + Nueva con máquina)
app.post('/api/saved', (req, res, next) => {
  const id = req.body?.machine;
  if (!id) return next();
  delete req.body.machine;
  sendForward(res, id, 'POST', '/local/saved', req);
});
app.get('/api/machines/:id/saved-groups', (req, res) => sendForward(res, req.params.id, 'GET', '/local/saved/groups', req));
app.use('/api/saved', savedR = savedRouter({ tmux, listSessions, shell: SHELL }));

// ---------- cambios (git) del directorio de una sesión ----------
app.get('/api/sessions/:name/diff', async (req, res) => {
  const { name } = req.params;
  if (!validName(name)) return res.status(400).json({ error: 'Nombre inválido' });
  const s = (await listSessions()).find(x => x.name === name);
  if (!s) return res.status(404).json({ error: 'No existe la sesión' });
  try { res.json(await sessionDiff(s.cwd)); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- historial de tmux (barra de scroll del teléfono) ----------
// La terminal web no tiene historial propio: lo guarda tmux. La barra mueve el modo copia de tmux.
async function scrollState(t) {
  const { stdout } = await tmux('display-message', '-p', '-t', t, '#{pane_in_mode}|#{scroll_position}|#{history_size}|#{pane_height}');
  const [mode, pos, size, height] = stdout.trim().split('|');
  return { mode: mode === '1', pos: Number(pos) || 0, size: Number(size) || 0, height: Number(height) || 0 };
}
app.get('/api/sessions/:name/scroll', async (req, res) => {
  if (!validName(req.params.name)) return res.status(400).json({ error: 'Nombre inválido' });
  try { res.json(await scrollState(`=${req.params.name}:`)); }
  catch (e) { res.status(404).json({ error: e.stderr || e.message }); }
});
// { to: 0..1 } (fracción del historial, 1 = arriba del todo) | { by: líneas, + hacia arriba } | { bottom: true }
app.post('/api/sessions/:name/scroll', async (req, res) => {
  if (!validName(req.params.name)) return res.status(400).json({ error: 'Nombre inválido' });
  const t = `=${req.params.name}:`, b = req.body || {};
  try {
    const s = await scrollState(t);
    let target = b.bottom ? 0 : b.to != null ? Math.round(Number(b.to) * s.size) : s.pos + Math.round(Number(b.by) || 0);
    target = Math.max(0, Math.min(s.size, target || 0));
    if (target === 0) { if (s.mode) await tmux('send-keys', '-t', t, '-X', 'cancel'); }
    else {
      if (!s.mode) await tmux('copy-mode', '-e', '-t', t);
      const d = target - (s.mode ? s.pos : 0);
      if (d) await tmux('send-keys', '-t', t, '-X', '-N', String(Math.abs(d)), d > 0 ? 'scroll-up' : 'scroll-down');
    }
    res.json(await scrollState(t));
  } catch (e) { res.status(500).json({ error: e.stderr || e.message }); }
});

// ---------- uso y costo ----------
app.get('/api/usage', async (req, res, next) => {
  // uso de una máquina administrada: ?machine=<id>
  if (req.query.machine) return sendForward(res, String(req.query.machine), 'GET', `/usage?days=${Number(req.query.days) || 30}`, req);
  try {
    const days = Math.max(1, Math.min(31, Number(req.query.days) || 30));
    const report = await usageReport({
      days,
      sessionInfo: (uuid, file) => {
        const i = transcriptInfo(file) || {};
        const sv = findSession(uuid);
        return { title: sv?.title || i.title || '', cwd: i.cwd || '', saved: sv ? sv.name : null };
      },
    });
    res.json(req.hermesUsageFilter ? req.hermesUsageFilter(report) : report);   // el Owner ve solo lo compartido
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- ajustes / estado ----------
// HERMES_PEERS="hp=https://hp.tu-tailnet.ts.net,laptop=http://100.x.y.z:7681" → selector de máquinas
const PEERS = (process.env.HERMES_PEERS || '').split(',').map(x => x.trim()).filter(Boolean).map(x => {
  const i = x.indexOf('=');
  return i > 0 ? { name: x.slice(0, i).trim(), url: x.slice(i + 1).trim().replace(/\/$/, '') } : null;
}).filter(p => p && /^https?:\/\//.test(p.url));

app.get('/api/settings', (req, res) => {
  res.json({
    version: VERSION, host: HOST_LABEL, docker: IN_DOCKER, secure: isSecure(req),
    notify: notifyChannels(), pushCount: push.count(), peers: PEERS, login: loginStatus(), uploadDays: UPLOAD_DAYS,
    backups: { dir: BACKUP_DIR, list: listBackups().slice(0, 5), total: listBackups().length },
  });
});
// ---------- P-07: máquinas administradas (lado del Owner) ----------
app.get('/api/machines', (req, res) => res.json({ owner: machines.ownerIdentity().name, machines: machines.list(), managedBy: managed.ownerInfo() }));
app.post('/api/machines/probe', route(req => machines.probe(req.body || {})));
app.post('/api/machines', route(req => machines.add(req.body || {})));
app.patch('/api/machines/:id', route(req => machines.update(req.params.id, req.body || {})));
app.delete('/api/machines/:id', route(req => machines.remove(req.params.id)));
app.get('/api/machines/:id/log', route(req => machines.accessLog(req.params.id)));

// avisos push: cada equipo (teléfono, laptop) se suscribe desde ⚙ Ajustes
app.get('/api/push', (req, res) => res.json({ publicKey: push.publicKey(), count: push.count() }));
app.post('/api/push/subscribe', (req, res) => {
  try { push.subscribe(req.body?.subscription, req.body?.label); res.json({ ok: true, count: push.count() }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/push/unsubscribe', (req, res) => {
  push.unsubscribe(String(req.body?.endpoint || '')); res.json({ ok: true, count: push.count() });
});
app.post('/api/push/check', (req, res) => res.json({ subscribed: push.has(String(req.body?.endpoint || '')) }));
app.post('/api/notify/test', async (req, res) => {
  try { res.json(await notifySend('HermesWeb', `Aviso de prueba desde ${HOST_LABEL}`)); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/backup', (req, res) => {
  try { res.json({ file: backupNow({ force: true }) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- operaciones sobre sesiones locales ----------
// (las usan la web y, en una máquina administrada, el Owner: lib/managed.js)
async function createSession({ name, cwd, command }) {
  if (!validName(name)) throw fail(400, 'Nombre inválido (letras, números, - y _; máx 40)');
  const dir = expandHome(cwd) || homedir();
  try { if (!statSync(dir).isDirectory()) throw new Error(); } catch { throw fail(400, `El directorio no existe: ${dir}`); }
  if ((await listSessions()).some(s => s.name === name)) throw fail(409, `Ya existe la sesión "${name}"`);
  // Shell interactivo de login que corre el comando (ver lib/launch.js).
  // Al salir de claude vuelves al shell en ese directorio.
  let cmd = (command ?? 'claude').trim();
  // Conversación nueva de claude: se le asigna el ID desde ya, así se puede guardar después
  const m = /^claude(\s|$)/.test(cmd) && /(?:--resume|-r)\s+([0-9a-f-]{36})/i.exec(cmd);
  let uuid = m ? m[1] : '';
  if (/^claude(\s|$)/.test(cmd) && !/(^|\s)(-c|--continue|-r|--resume|--session-id|-p|--print)(\s|=|$)/.test(cmd)) {
    uuid = randomUUID();
    cmd = cmd.replace(/^claude/, `claude --session-id ${uuid}`);
  }
  try {
    // el shell termina de arrancar (y hace sus preguntas, si las hay) antes de correr el comando
    await tmux('new-session', '-d', '-s', name, '-c', dir, '-x', '200', '-y', '50', ...shellArgs(SHELL, cmd));
    if (uuid) await tmux('set-option', '-t', `=${name}:`, '@hermes_uuid', uuid.toLowerCase());
  } catch (e) { throw fail(500, e.stderr || e.message); }
}
async function renameSession(name, newName) {
  if (!validName(name) || !validName(newName)) throw fail(400, 'Nombre inválido');
  try { await tmux('rename-session', '-t', `=${name}`, newName); } catch (e) { throw fail(500, e.stderr || e.message); }
}
async function killSession(name) {
  if (!validName(name)) throw fail(400, 'Nombre inválido');
  try { await tmux('kill-session', '-t', `=${name}`); } catch (e) { throw fail(500, e.stderr || e.message); }
}
// Pega texto en la sesión como "bracketed paste" (como Ctrl+V en una terminal)
async function pasteText(name, text) {
  if (!validName(name) || typeof text !== 'string' || !text || text.length > 20000) throw fail(400, 'Petición inválida');
  const buf = `hermes-paste-${randomBytes(4).toString('hex')}`;
  try {
    await tmux('set-buffer', '-b', buf, '--', text);
    await tmux('paste-buffer', '-p', '-d', '-b', buf, '-t', `=${name}:`);
  } catch (e) {
    try { await tmux('delete-buffer', '-b', buf); } catch {}
    throw fail(500, e.stderr || e.message);
  }
}

app.post('/api/sessions', route(async req => {
  const { machine, ...body } = req.body || {};
  if (machine) return machines.createRemote(machine, body);
  await createSession(body);
}));
app.patch('/api/sessions/:name', route(req => renameSession(req.params.name, req.body?.newName)));
app.delete('/api/sessions/:name', route(req => killSession(req.params.name)));

// ---------- subir archivos (imágenes, documentos, audio…) ----------
// Se guardan en ~/.cache/hermesweb/uploads/<sesión>/ y sus rutas se "pegan" en la terminal,
// igual que arrastrar archivos a una consola: Claude adjunta las imágenes como [Image #N] y
// del resto ve la ruta, para que le digas qué hacer con el archivo.
const UPLOAD_DIR = process.env.HERMES_UPLOAD_DIR || path.join(homedir(), '.cache', 'hermesweb', 'uploads');
const UPLOAD_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'heic',                        // imágenes
  'pdf', 'docx', 'doc', 'odt', 'rtf', 'xlsx', 'xls', 'ods', 'pptx', 'odp',  // documentos
  'txt', 'md', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'log', 'html', 'sql',
  'mp3', 'ogg', 'oga', 'opus', 'wav', 'm4a', 'aac', 'flac', 'webm', 'amr',   // audio
  'mp4', 'mov', 'mkv',                                                       // video
  'zip', 'tar', 'gz', 'tgz', '7z',
]);
const MAX_UPLOAD_MB = Number(process.env.HERMES_MAX_UPLOAD_MB || 100);

app.post('/api/sessions/:name/upload',
  express.raw({ type: () => true, limit: `${MAX_UPLOAD_MB}mb` }),
  async (req, res) => {
    const { name } = req.params;
    if (!validName(name)) return res.status(400).json({ error: 'Nombre inválido' });
    let original = 'archivo';
    try { original = decodeURIComponent(req.headers['x-filename'] || 'archivo'); } catch {}
    const parsed = path.parse(original);
    let ext = parsed.ext.slice(1).toLowerCase();
    // pegado del portapapeles sin nombre (p. ej. una captura): la extensión sale del tipo
    if (!ext) ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[(req.headers['content-type'] || '').split(';')[0]] || '';
    if (ext === 'jpeg') ext = 'jpg';
    if (!UPLOAD_EXT.has(ext)) return res.status(415).json({ error: `Tipo de archivo no permitido: ${ext ? '.' + ext : 'sin extensión'}` });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Archivo vacío' });
    try {
      const base = parsed.name.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'archivo';
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
      const dir = path.join(UPLOAD_DIR, name);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, `${stamp}-${randomBytes(3).toString('hex')}-${base}.${ext}`);
      await writeFile(file, req.body, { mode: 0o600 });
      res.json({ path: file, size: req.body.length });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

// ---------- dictado por voz (ver lib/dictate.js) ----------
app.get('/api/dictate', (req, res) => res.json({ available: dictate.available(), model: dictate.MODEL, lang: dictate.LANG }));
app.post('/api/dictate', express.raw({ type: () => true, limit: '25mb' }), async (req, res) => {
  if (!dictate.available()) return res.status(501).json({ error: 'El dictado no está instalado en esta máquina' });
  if (!Buffer.isBuffer(req.body) || req.body.length < 200) return res.status(400).json({ error: 'No se grabó audio' });
  const type = (req.headers['content-type'] || '').split(';')[0];
  const ext = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav' }[type] || 'webm';
  const dir = path.join(UPLOAD_DIR, '.dictado');
  const file = path.join(dir, `${Date.now()}-${randomBytes(4).toString('hex')}.${ext}`);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(file, req.body, { mode: 0o600 });
    const r = await dictate.transcribe(file);
    res.json({ text: r.text, secs: r.secs, audio: r.audio });
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    unlink(file).catch(() => {});   // el audio no se guarda
  }
});

app.get('/api/upload-types', (req, res) => res.json({ ext: [...UPLOAD_EXT], maxMb: MAX_UPLOAD_MB }));

app.post('/api/sessions/:name/paste', route(req => pasteText(req.params.name, req.body?.text)));

// ---------- WebSocket: un cliente tmux (pty real) por pestaña ----------
const server = createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', async (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  const deny = (code = '401 Unauthorized') => { socket.write(`HTTP/1.1 ${code}\r\n\r\n`); socket.destroy(); };
  // P-07: el Owner de esta máquina abre una terminal (con su credencial, no con cookie)
  if (url.pathname === '/api/managed/ws') {
    const owner = managed.authWs(req);
    if (!owner) return deny();
    const name = url.searchParams.get('session');
    const access = validName(name) && await managed.wsAccess(owner, name, listSessions);
    if (!access) return deny('404 Not Found');
    return wss.handleUpgrade(req, socket, head, ws => {
      const watch = managed.wsOpened(owner, name, access.readOnly);
      attachTerminal(ws, url, { readOnly: access.readOnly, onWrite: () => watch.wrote(), onClose: () => watch.closed() });
    });
  }
  if (url.pathname !== '/ws' || !sameOrigin(req) || !authed(req)) return deny();
  wss.handleUpgrade(req, socket, head, ws => {
    const name = url.searchParams.get('session');
    // P-07: sesión de una máquina administrada → se reenvía a esa máquina
    if (isRemote(name)) return machines.proxyTerminal(ws, name, url.searchParams.get('cols') || 120, url.searchParams.get('rows') || 40);
    attachTerminal(ws, url);
  });
});

// readOnly: cliente tmux de solo lectura que además no cambia el tamaño de la ventana de quien
// trabaja en ella (el Owner con permiso "ver")
function attachTerminal(ws, url, { readOnly = false, onWrite, onClose } = {}) {
  const name = url.searchParams.get('session');
  const cols = Math.max(20, Math.min(500, Number(url.searchParams.get('cols')) || 120));
  const rows = Math.max(5, Math.min(200, Number(url.searchParams.get('rows')) || 40));
  if (!validName(name)) return ws.close(4000, 'bad session');

  const term = pty.spawn('tmux', ['-S', SOCKET, '-f', TMUX_CONF, 'attach-session', ...(readOnly ? ['-f', 'read-only,ignore-size'] : []), '-t', `=${name}`], {
    name: 'xterm-256color',
    cols, rows,
    cwd: homedir(),
    env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });

  term.onData(d => { if (ws.readyState === ws.OPEN) ws.send(d); });
  term.onExit(() => { if (ws.readyState === ws.OPEN) ws.close(4001, 'detached'); });

  ws.on('message', (msg, isBinary) => {
    // Frames binarios = teclado (bytes crudos). Frames de texto = control ("\x00" + JSON).
    if (isBinary) {
      if (readOnly) return;               // con permiso "ver" lo que se escribe se descarta aquí
      onWrite?.();
      return term.write(Buffer.from(msg).toString('utf8'));
    }
    const s = msg.toString();
    if (s.charCodeAt(0) !== 0) return;
    try {
      const m = JSON.parse(s.slice(1));
      if (m.type === 'resize') term.resize(
        Math.max(20, Math.min(500, m.cols | 0)), Math.max(5, Math.min(200, m.rows | 0)));
    } catch {}
  });
  ws.on('close', () => { try { term.kill(); } catch {} onClose?.(); }); // solo cierra el cliente; la sesión sigue viva
}

// ---------- arranque ----------
async function initTmux() {
  // si el servidor tmux dedicado ya corre, recarga la config
  try { await tmux('source-file', TMUX_CONF); } catch {}
}

await initTmux();
getDb();
startBackups();
dictate.warm();
startCleanup(UPLOAD_DIR);
startLoginWatcher({ send: notifySend, host: HOST_LABEL });
push.init(CONFIG_DIR, process.env.HERMES_PUBLIC_URL || 'https://github.com/pjmakey2/HermesWeb');
// en Docker el usuario se llama "node": el nombre por defecto sale de $HOME
machines.init({ configDir: CONFIG_DIR, owner: process.env.HERMES_OWNER_NAME || `${path.basename(homedir())} (${HOST_LABEL})` });
// avisos: sesiones propias + las de las máquinas administradas que tienen avisos activados
const watchList = async () => [...await listSessions(), ...machines.sessions({ forNotify: true })];
startWatcher({ listSessions: watchList, host: HOST_LABEL, baseUrl: (process.env.HERMES_PUBLIC_URL || '').replace(/\/$/, '') });
refreshUsage().catch(() => {});   // primera lectura de los transcripts en segundo plano
server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? 'localhost' : HOST;
  console.log(`HermesWeb escuchando en http://${shown}:${PORT}`);
  console.log(`Desde una terminal: hcw a <sesion>   (tmux -S ${SOCKET} attach -t <sesion>)`);
});
