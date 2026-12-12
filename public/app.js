import { Terminal } from '/vendor/xterm/lib/xterm.mjs';
import { FitAddon } from '/vendor/addon-fit/lib/addon-fit.mjs';
import { WebLinksAddon } from '/vendor/addon-web-links/lib/addon-web-links.mjs';
import * as saved from '/saved.js';
import * as tools from '/tools.js';
import * as launcher from '/launcher.js';
import * as termfont from '/termfont.js';
import * as dictate from '/dictate.js';
import * as searchUi from '/search.js';
import * as usersUi from '/users.js';

const $ = s => document.querySelector(s);
const terms = new Map();     // name -> { term, fit, el, ws, retry, closedByUs }
let sessions = [];
let current = null;          // sesión del panel enfocado
let home = '';
let host = '';
let leaving = false;         // true cuando salimos a propósito (no preguntar al cerrar)
const prevBusy = new Map();
const lastSeen = JSON.parse(localStorage.getItem('hermes.lastSeen') || '{}');
const recentDirs = JSON.parse(localStorage.getItem('hermes.recentDirs') || '[]');
const enc = new TextEncoder();

const SHELLS = new Set(['zsh', 'bash', 'sh', 'fish', 'dash']);
const THEME = {
  background: '#000000', foreground: '#d6dbe4', cursor: '#d97757', selectionBackground: '#3a4458',
  black: '#1c2230', red: '#f85149', green: '#3fb950', yellow: '#d29922', blue: '#58a6ff',
  magenta: '#bc8cff', cyan: '#39c5cf', white: '#d6dbe4', brightBlack: '#6e7681',
  brightRed: '#ff7b72', brightGreen: '#56d364', brightYellow: '#e3b341', brightBlue: '#79c0ff',
  brightMagenta: '#d2a8ff', brightCyan: '#56d4dd', brightWhite: '#ffffff',
};

// ---------- layouts (grilla de paneles) ----------
const LAYOUTS = {
  single: { n: 1, label: 'Una sesión' },
  rows2:  { n: 2, label: 'Dos, una arriba de otra' },
  cols2:  { n: 2, label: 'Dos, lado a lado' },
  tri:    { n: 3, label: 'Tres: dos arriba y una abajo' },
  grid4:  { n: 4, label: 'Grilla 2×2' },
};
const savedLayout = JSON.parse(localStorage.getItem('hermes.layout') || '{}');
if (savedLayout.layout === 'cols3') savedLayout.layout = 'tri'; // nombre anterior
let layout = LAYOUTS[savedLayout.layout] && !matchMedia('(max-width: 700px)').matches ? savedLayout.layout : 'single';
let panes = Array.isArray(savedLayout.panes) ? savedLayout.panes : [];
let focused = Number.isInteger(savedLayout.focused) ? savedLayout.focused : 0;
let zoomed = false;
let view = 'terms';          // 'terms' | 'saved'
const paneEls = [];          // [{ root, head, body, name, cwd, size, dot }]

const saveLayout = () => localStorage.setItem('hermes.layout', JSON.stringify({ layout, panes, focused }));
const visibleNames = () => new Set(zoomed ? [panes[focused]].filter(Boolean) : panes.filter(Boolean));

// ---------- P-07: sesiones de máquinas administradas ("<máquina>:<sesión>") ----------
let machines = [], managedBy = null, me = null;   // me: usuario actual (P-09)
const label = s => s?.remote ? s.rname : s?.name || '';            // nombre a mostrar
const PERM_RANK = { view: 0, control: 1, admin: 2 };
const can = (s, perm) => !s?.perm || PERM_RANK[s.perm] >= PERM_RANK[perm];   // sin perm (Owner, locales): todo
const PERM_TXT = { view: '👁 solo ver', control: 'controlar', admin: 'administrar' };

// ---------- estado de una sesión ----------
const stateOf = s => s.state || (SHELLS.has(s.command) ? 'shell' : 'idle');
const STATE_LABEL = { busy: 'trabajando', idle: 'esperando', ask: 'pide permiso', dead: 'terminada' };
const prettyPath = p => (home && p?.startsWith(home) ? '~' + p.slice(home.length) : p || '');
const cleanTitle = t => (t || '').replace(/^[⠀-⣿✳*·\s]+/, '').trim();
// "esperando · 3m · $1.20 · Título o carpeta" (barra lateral y lanzador)
function describe(s) {
  const title = cleanTitle(s.title);
  const what = s.saved ? (s.saved.title || s.saved.name)
    : title && !/^(claude( code)?|zsh|bash)$/i.test(title) ? title : prettyPath(s.cwd);
  return `${STATE_LABEL[stateOf(s)] || s.command} · ${ago(s.activity)}${s.cost ? ` · $${s.cost.toFixed(2)}` : ''} · ${what}`;
}

function ago(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

// ---------- lista ----------
// P-07: esta máquina está administrada → se avisa al desarrollador qué se comparte y con quién
function managedBanner() {
  const el = $('#managed-banner');
  if (!managedBy?.length) { el.hidden = true; return; }
  const one = o => `${o.name} (comparte: ${o.folders ? [...o.folders, ...(o.groups || []).map(g => `grupo ${g}`)].join(', ') || 'nada por ahora' : 'todas las sesiones'} · ${o.permLabel})`;
  el.textContent = `🛡 Máquina administrada por ${managedBy.map(one).join(' · ')}`;
  el.hidden = false;
}

// P-09: lo que no es del Owner se oculta (el servidor igual lo impide)
function applyRole() {
  const owner = me?.role === 'owner';
  document.body.classList.toggle('not-owner', !owner);
  const canCreate = owner || me?.local === 'admin' || machines.some(m => m.perm === 'admin');
  $('#btn-new').hidden = $('#btn-new-2').hidden = !canCreate;
  $('#btn-team').hidden = !owner;
  $('#btn-saved-new').hidden = !(owner || me?.local === 'admin');
}
$('#btn-team').onclick = () => usersUi.openTeam();

// cartel cuando el login de Claude Code está por vencer (o venció) en esta máquina
function loginWarn(l) {
  const el = $('#login-warn');
  const hiddenUntil = Number(localStorage.getItem('hermes.loginWarnHidden') || 0);
  if (!l?.warn || (Date.now() < hiddenUntil && !l.expired)) { el.hidden = true; return; }
  const days = Math.ceil(l.daysLeft);
  const when = l.expired ? 'venció' : l.daysLeft < 1 ? 'vence hoy' : `vence en ${days} día${days > 1 ? 's' : ''}`;
  el.querySelector('span').innerHTML = `⚠ El login de Claude Code ${when}<span class="lw-long"> (${new Date(l.expiresAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })})</span>. ` +
    'Ejecuta <code>/login</code> en una sesión<span class="lw-long"> de Claude para renovarlo</span>.';
  el.classList.toggle('expired', l.expired);
  el.hidden = false;
}
$('#login-warn button').onclick = () => {
  const t = new Date(); t.setHours(24, 0, 0, 0);
  localStorage.setItem('hermes.loginWarnHidden', String(t.getTime()));
  $('#login-warn').hidden = true;
};

let firstLoad = true;
async function refresh() {
  try {
    // le dice al servidor qué sesiones se están mirando (para no mandar avisos al celular)
    const seen = document.hidden ? '' : [...visibleNames()].join(',');
    const r = await fetch('/api/sessions' + (seen ? '?seen=' + encodeURIComponent(seen) : ''));
    if (r.status === 401) { leaving = true; location.replace('/login' + location.hash); return; }
    const data = await r.json();
    home = data.home;
    if (data.host && host !== data.host) { host = data.host; $('#host').textContent = '@ ' + host; }
    sessions = data.sessions;
    machines = data.machines || [];
    managedBy = data.managedBy || null;
    if (data.me && JSON.stringify(data.me) !== JSON.stringify(me)) { me = data.me; applyRole(); }
    loginWarn(data.login);
    managedBanner();
  } catch { return; }

  const exists = n => sessions.some(s => s.name === n);
  // sesiones que ya no existen: liberar su panel y su terminal
  let changed = false;
  panes = panes.map(n => { if (n && !exists(n)) { changed = true; return null; } return n; });
  for (const name of [...terms.keys()]) if (!exists(name)) destroyTerm(name);
  if (firstLoad) { firstLoad = false; fillEmptyPanes(); changed = true; }
  if (changed) placeTerms();

  const visible = visibleNames();
  for (const s of sessions) {
    const st = stateOf(s);
    const prev = prevBusy.get(s.name);
    if (prev && prev !== st && (document.hidden || !visible.has(s.name))) {
      if (st === 'idle' && prev === 'busy') notify(s.name, `Terminó: ${cleanTitle(s.title) || 'espera tu respuesta'}`);
      if (st === 'ask') notify(s.name, 'Claude está pidiendo permiso');
    }
    prevBusy.set(s.name, st);
    if (visible.has(s.name) && !document.hidden) lastSeen[s.name] = Date.now();
  }
  localStorage.setItem('hermes.lastSeen', JSON.stringify(lastSeen));
  render();
}

function render() {
  const visible = visibleNames();
  $('#n-live').textContent = sessions.length || '';
  const ul = $('#sessions');
  ul.innerHTML = '';
  // con máquinas administradas: un encabezado por máquina (las desconectadas también aparecen)
  const head = (title, sub, cls = '') => {
    const h = document.createElement('li');
    h.className = 'mach-head ' + cls;
    h.innerHTML = '<span class="mh-name"></span><span class="mh-sub"></span>';
    h.querySelector('.mh-name').textContent = title;
    h.querySelector('.mh-sub').textContent = sub;
    ul.appendChild(h);
  };
  if (machines.length) head(`${host || 'Esta máquina'}`, 'esta máquina');
  let lastMachine = null;
  const shownMachines = new Set();
  sessions.forEach((s, i) => {
    if (machines.length && s.remote && s.machine !== lastMachine) {
      const m = machines.find(x => x.id === s.machine);
      head(m?.name || s.machineName, `${m?.remote?.name || ''} · ${PERM_TXT[s.perm] || ''}`, 'ok');
      shownMachines.add(s.machine);
    }
    lastMachine = s.remote ? s.machine : null;
    const li = document.createElement('li');
    const st = stateOf(s);
    const paneIdx = panes.indexOf(s.name);
    li.className = [
      s.name === current ? 'active' : '',
      s.name !== current && paneIdx >= 0 && LAYOUTS[layout].n > 1 ? 'shown' : '',
      !visible.has(s.name) && s.activity > (lastSeen[s.name] || 0) ? 'unseen' : '',
    ].join(' ');
    li.title = `${s.cwd}\nComando: ${s.command}\nCreada hace ${ago(s.created)}`;
    li.innerHTML = `<span class="dot ${st}"></span><span class="name"></span><span class="key">${i < 9 ? 'Alt+' + (i + 1) : ''}</span><span class="sub"></span>`;
    li.querySelector('.name').textContent = label(s);
    li.querySelector('.sub').textContent = describe(s);
    if (s.watchers) li.querySelector('.name').insertAdjacentHTML('beforeend', ` <span class="watch-mark" title="${(s.watchedBy?.join(', ') || 'El Owner').replace(/"/g, '&quot;')} ${s.watchers > 1 ? 'están viendo' : 'está viendo'} esta sesión">👁</span>`);
    if (s.remote) li.classList.add('remote');
    if (s.saved) li.querySelector('.name').insertAdjacentHTML('beforeend', ' <span class="saved-mark" title="Guardada en el catálogo">★</span>');
    li.onclick = () => { if (view !== 'terms') setView('terms'); select(s.name); if (phone.matches) setSidebar(true); };
    ul.appendChild(li);
  });
  // máquinas sin sesiones a la vista: desconectadas, pausadas o sin nada compartido
  for (const m of machines) {
    if (shownMachines.has(m.id)) continue;
    const why = m.status === 'error' ? `desconectada: ${m.error}` : m.status === 'paused' ? 'pausada' : m.status === 'ok' ? 'sin sesiones compartidas abiertas' : 'conectando…';
    head(m.name, why, m.status === 'error' ? 'bad' : 'idle');
  }

  // cabeceras de los paneles
  paneEls.forEach((p, i) => {
    const s = sessions.find(x => x.name === panes[i]);
    p.root.classList.toggle('focused', i === focused);
    p.root.classList.toggle('vacant', !s);
    p.name.textContent = s ? label(s) : 'vacío';
    p.cwd.textContent = s ? (s.remote ? `${s.machineName} · ` : '') + prettyPath(s.cwd) + (s.remote && s.perm === 'view' ? '  · 👁 solo ver' : '') : '';
    p.root.classList.toggle('readonly', !!s && !can(s, 'control'));
    p.dot.className = 'dot ' + (s ? stateOf(s) : '');
    p.dot.title = s ? STATE_LABEL[stateOf(s)] || s.command : '';
    if (!s) renderPicker(p, i);
  });

  const s = sessions.find(x => x.name === current);
  // título: ruta del proyecto + id de la sesión de Claude (el nombre ya está en el panel lateral)
  $('#cur-name').textContent = s ? (s.remote ? `${s.machineName}: ` : '') + prettyPath(s.cwd) : '—';
  $('#cur-name').title = s ? `${label(s)} · ${s.cwd}${s.remote ? ` · en ${s.machineName} (${PERM_TXT[s.perm]})` : ''}` : '';
  $('#cur-cwd').textContent = s?.uuid || '';
  $('#cur-cwd').title = s?.uuid ? 'ID de la sesión de Claude' : '';
  for (const b of ['#btn-dictate', '#btn-upload', '#btn-diff', '#btn-copy', '#btn-rename', '#btn-kill']) $(b).disabled = !s;
  // P-07: según el permiso en la máquina dueña; adjuntar y cambios todavía no van a otra máquina
  if (s?.remote) {
    $('#btn-dictate').disabled = $('#btn-upload').disabled = !can(s, 'control');
    $('#btn-rename').disabled = $('#btn-kill').disabled = !can(s, 'admin');
  }
  // terminal de solo lectura cuando el permiso es "ver"
  for (const t of terms.values()) {
    const ss = sessions.find(x => x.name === t.name);
    if (ss) t.term.options.disableStdin = !can(ss, 'control');
  }
  tools.updateQuickbar();
  const sv = $('#btn-save-live');
  sv.disabled = !s || (s.remote && !s.saved && !can(s, 'admin')) || (!s.uuid && !s.saved);
  sv.innerHTML = `★<span class="lbl"> ${s?.saved ? 'Ficha' : 'Guardar'}</span>`;
  sv.title = s?.saved ? `Ver la ficha de «${s.saved.name}»`
    : s?.uuid ? 'Guardar esta sesión en el catálogo (con su ID de conversación)'
    : 'Solo se pueden guardar conversaciones nuevas abiertas desde HermesWeb o hcw (su ID se conoce)';
  $('#empty').style.display = sessions.length ? 'none' : 'flex';
  document.querySelectorAll('#layouts button[data-layout]').forEach(b => b.classList.toggle('on', b.dataset.layout === layout));
  $('#btn-zoom').classList.toggle('on', zoomed);
  $('#btn-zoom').disabled = LAYOUTS[layout].n === 1;
  document.title = (sessions.some(x => !visible.has(x.name) && x.activity > (lastSeen[x.name] || 0)) ? '● ' : '') +
    (host ? `${host} · HermesWeb` : 'HermesWeb');
}

// Panel vacío: lista para elegir qué sesión mostrar
function renderPicker(p, i) {
  const free = sessions.filter(s => !panes.includes(s.name));
  const key = free.map(s => s.name).join('|');
  if (p.picker.dataset.key === key) return;
  p.picker.dataset.key = key;
  p.picker.innerHTML = '';
  const msg = document.createElement('p');
  msg.textContent = free.length ? 'Elige una sesión para este panel' : 'Todas las sesiones ya están a la vista';
  p.picker.appendChild(msg);
  for (const s of free) {
    const b = document.createElement('button');
    b.innerHTML = `<span class="dot ${stateOf(s)}"></span>`;
    b.append(label(s) + (s.remote ? ` · ${s.machineName}` : ''));
    b.onclick = e => { e.stopPropagation(); assign(i, s.name); };
    p.picker.appendChild(b);
  }
  const nb = document.createElement('button');
  nb.textContent = '+ Nueva sesión';
  nb.className = 'ghost';
  nb.onclick = e => { e.stopPropagation(); focusPane(i); openNew(); };
  p.picker.appendChild(nb);
}

// ---------- grilla ----------
function buildGrid() {
  const n = LAYOUTS[layout].n;
  panes = Array.from({ length: n }, (_, i) => panes[i] ?? null);
  if (focused >= n) focused = 0;
  if (n === 1) zoomed = false;
  const grid = $('#grid');
  grid.className = `l-${layout}${zoomed ? ' zoomed' : ''}`;
  while (paneEls.length > n) { const p = paneEls.pop(); p.ro.disconnect(); p.root.remove(); }
  while (paneEls.length < n) {
    const i = paneEls.length;
    const root = document.createElement('section');
    root.className = 'pane';
    root.innerHTML = `
      <header class="pane-head">
        <span class="dot"></span><strong class="p-name"></strong><span class="p-cwd"></span>
        <span class="p-size"></span>
        <button class="p-close" title="Quitar del panel (la sesión sigue corriendo)">×</button>
      </header>
      <div class="pane-body"><div class="picker"></div></div>`;
    grid.appendChild(root);
    const p = {
      root, head: root.querySelector('.pane-head'), body: root.querySelector('.pane-body'),
      name: root.querySelector('.p-name'), cwd: root.querySelector('.p-cwd'),
      size: root.querySelector('.p-size'), dot: root.querySelector('.dot'), picker: root.querySelector('.picker'),
    };
    root.addEventListener('mousedown', () => { if (focused !== i) focusPane(i, false); });
    root.addEventListener('focusin', () => { if (focused !== i) focusPane(i, false); });
    p.head.addEventListener('dblclick', () => toggleZoom());
    root.querySelector('.p-close').onclick = e => { e.stopPropagation(); assign(i, null); };
    p.ro = new ResizeObserver(() => fitPane(i));
    p.ro.observe(p.body);
    paneEls.push(p);
  }
  placeTerms();
}

function fillEmptyPanes() {
  const free = sessions.map(s => s.name).filter(n => !panes.includes(n));
  panes = panes.map(n => n ?? free.shift() ?? null);
}

// mueve cada terminal a su panel; las que no están a la vista quedan en reserva (siguen conectadas)
function placeTerms() {
  const pool = $('#pool');
  const shown = new Set();
  panes.forEach((name, i) => {
    const p = paneEls[i];
    if (!p) return;
    if (!name) { for (const el of p.body.querySelectorAll('.term')) pool.appendChild(el); return; }
    const t = terms.get(name) || makeTerm(name, p.body);
    for (const el of p.body.querySelectorAll('.term')) if (el !== t.el) pool.appendChild(el);
    if (t.el.parentNode !== p.body) p.body.appendChild(t.el);
    shown.add(name);
  });
  for (const t of terms.values()) if (!shown.has(t.name) && t.el.parentNode !== pool) pool.appendChild(t.el);
  current = panes[focused] ?? null;
  $('#grid').className = `l-${layout}${zoomed ? ' zoomed' : ''}`;
  applySplit();
  saveLayout();
  requestAnimationFrame(() => paneEls.forEach((_, i) => fitPane(i)));
  render();
}

function fitPane(i) {
  const p = paneEls[i], t = terms.get(panes[i]);
  if (!p || !t || !p.body.offsetWidth || !p.body.offsetHeight) return;
  const before = `${t.term.cols}x${t.term.rows}`;
  try { t.fit.fit(); } catch { return; }
  p.size.textContent = `${t.term.cols}×${t.term.rows}`;
  if (`${t.term.cols}x${t.term.rows}` !== before) sendResize(t);
}

function focusPane(i, focusTerm = true) {
  focused = i;
  current = panes[i] ?? null;
  if (view === 'terms') history.replaceState(null, '', current ? '#' + encodeURIComponent(current) : location.pathname);
  const t = terms.get(current);
  if (t) {
    lastSeen[current] = Date.now();
    showConn(t);
    if (focusTerm) requestAnimationFrame(() => t.term.focus());
  } else {
    $('#conn').textContent = '';
  }
  saveLayout();
  render();
}

function assign(i, name) {
  if (name) {
    const j = panes.indexOf(name);
    if (j >= 0 && j !== i) panes[j] = panes[i];   // intercambiar si ya estaba en otro panel
  }
  panes[i] = name;
  placeTerms();
  focusPane(i);
}

// Elegir una sesión (barra lateral, Alt+número, nueva sesión, notificación)
function select(name) {
  if (!name) return focusPane(focused);
  const j = panes.indexOf(name);
  if (j >= 0) { if (zoomed && j !== focused) { zoomed = false; placeTerms(); } return focusPane(j); }
  assign(focused, name);
}

function setLayout(l) {
  if (!LAYOUTS[l]) return;
  layout = l;
  zoomed = false;
  buildGrid();
  fillEmptyPanes();
  placeTerms();
  focusPane(Math.min(focused, LAYOUTS[l].n - 1));
}

function toggleZoom() {
  if (LAYOUTS[layout].n === 1) return;
  zoomed = !zoomed;
  placeTerms();
  focusPane(focused);
}

// Alt+Shift+flechas: mover el foco al panel en esa dirección
function moveFocus(dir) {
  if (zoomed || paneEls.length < 2) return;
  const r0 = paneEls[focused].root.getBoundingClientRect();
  const c0 = { x: r0.left + r0.width / 2, y: r0.top + r0.height / 2 };
  let best = -1, bestD = Infinity;
  paneEls.forEach((p, i) => {
    if (i === focused) return;
    const r = p.root.getBoundingClientRect();
    const c = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    const dx = c.x - c0.x, dy = c.y - c0.y;
    const ok = { left: dx < -10, right: dx > 10, up: dy < -10, down: dy > 10 }[dir];
    if (!ok) return;
    const d = Math.abs(dx) + Math.abs(dy) * (dir === 'left' || dir === 'right' ? 2 : 0.5);
    if (d < bestD) { bestD = d; best = i; }
  });
  if (best >= 0) focusPane(best);
}

// ---------- paneles redimensionables ----------
// Proporciones por distribución: r = alto de la fila de arriba, c = ancho de la columna izquierda
const SPLITS = { rows2: ['r'], cols2: ['c'], tri: ['r', 'c'], grid4: ['r', 'c'] };
const split = JSON.parse(localStorage.getItem('hermes.split') || '{}');
const ratio = (k) => split[layout]?.[k] ?? 0.5;

function applySplit() {
  const g = $('#grid');
  const axes = (!zoomed && SPLITS[layout]) || [];
  g.style.gridTemplateRows = axes.includes('r') ? `${ratio('r')}fr ${1 - ratio('r')}fr` : '';
  g.style.gridTemplateColumns = axes.includes('c') ? `${ratio('c')}fr ${1 - ratio('c')}fr` : '';
  requestAnimationFrame(placeSplitters);
}

function placeSplitters() {
  const box = $('#splitters');
  const axes = (!zoomed && view === 'terms' && SPLITS[layout]) || [];
  // reutilizar los divisores existentes (recrearlos cortaría un arrastre en curso)
  if (box.dataset.key !== `${layout}:${axes.join('')}`) {
    box.dataset.key = `${layout}:${axes.join('')}`;
    box.innerHTML = '';
    for (const k of axes) {
      const el = document.createElement('div');
      el.className = 'splitter ' + (k === 'c' ? 'v' : 'h');
      el.dataset.k = k;
      el.title = 'Arrastra para cambiar el tamaño · doble clic: mitad y mitad';
      el.addEventListener('pointerdown', e => startDrag(e, k, el));
      el.addEventListener('dblclick', () => { (split[layout] ||= {})[k] = 0.5; saveSplit(); applySplit(); });
      box.appendChild(el);
    }
  }
  if (!axes.length || !paneEls[0]) return;
  const base = $('#terminals').getBoundingClientRect();
  const a = paneEls[0].root.getBoundingClientRect();
  const g = $('#grid').getBoundingClientRect();
  for (const el of box.children) {
    if (el.dataset.k === 'c') {   // vertical: entre las columnas (en "tri" solo en la fila de arriba)
      Object.assign(el.style, { left: `${a.right - base.left - 3}px`, top: `${a.top - base.top}px`,
        height: `${layout === 'tri' ? a.height : g.height}px` });
    } else {                      // horizontal: entre las filas
      Object.assign(el.style, { top: `${a.bottom - base.top - 3}px`, left: `${g.left - base.left}px`, width: `${g.width}px` });
    }
  }
}

function startDrag(e, k, el) {
  e.preventDefault();
  try { el.setPointerCapture(e.pointerId); } catch {}
  el.classList.add('dragging');
  document.body.classList.add(k === 'c' ? 'resizing-v' : 'resizing-h');
  const g = $('#grid').getBoundingClientRect();
  const move = ev => {
    const v = k === 'c' ? (ev.clientX - g.left) / g.width : (ev.clientY - g.top) / g.height;
    (split[layout] ||= {})[k] = Math.round(Math.max(0.15, Math.min(0.85, v)) * 1000) / 1000;
    applySplit();
  };
  let done = false;
  const up = () => {
    if (done) return;
    done = true;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    el.removeEventListener('lostpointercapture', up);
    document.body.classList.remove('resizing-v', 'resizing-h');
    saveSplit();
    applySplit();
  };
  // en window (no solo en el divisor): el divisor se reubica mientras se arrastra
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
}
const saveSplit = () => localStorage.setItem('hermes.split', JSON.stringify(split));
new ResizeObserver(() => requestAnimationFrame(placeSplitters)).observe($('#terminals'));

// ---------- terminales ----------
function makeTerm(name, parent) {
  const el = document.createElement('div');
  el.className = 'term';
  parent.appendChild(el);   // abrir xterm en un contenedor visible (necesita medir la fuente)
  const term = new Terminal({
    ...termfont.options(), cursorBlink: true, theme: THEME, scrollback: 2000, allowProposedApi: true,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon());
  term.open(el);
  term.attachCustomKeyEventHandler(e => {
    if (e.type !== 'keydown') return true;
    if (globalShortcut(e)) return false;
    // Ctrl+Shift+C copia la selección (Shift+arrastrar para seleccionar)
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyC' && term.hasSelection()) {
      navigator.clipboard.writeText(term.getSelection()); e.preventDefault(); return false;
    }
    return true;
  });
  const t = { name, term, fit, el, ws: null, retry: 0, closedByUs: false };
  term.onData(d => t.ws?.readyState === 1 && t.ws.send(enc.encode(d)));
  term.onBinary(d => t.ws?.readyState === 1 &&
    t.ws.send(Uint8Array.from(d, c => c.charCodeAt(0) & 0xff)));
  terms.set(name, t);
  connect(t);
  return t;
}

function connect(t) {
  const { cols, rows } = t.term;
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?` +
    new URLSearchParams({ session: t.name, cols, rows }));
  ws.binaryType = 'arraybuffer';
  t.ws = ws;
  setConn(t, 'conectando…', '');
  ws.onopen = () => { t.retry = 0; setConn(t, 'conectado', 'ok'); sendResize(t); };
  ws.onmessage = e => t.term.write(typeof e.data === 'string' ? e.data : new Uint8Array(e.data));
  ws.onclose = () => {
    if (t.closedByUs) return;
    setConn(t, 'desconectado', 'bad');
    const delay = Math.min(10000, 500 * 2 ** t.retry++);
    setTimeout(async () => {
      await refresh();
      if (terms.get(t.name) === t && sessions.some(s => s.name === t.name)) connect(t);
    }, delay);
  };
}

function setConn(t, text, cls) {
  t.connText = text; t.connCls = cls;
  if (t.name === current) showConn(t);
  const i = panes.indexOf(t.name);
  if (paneEls[i]) paneEls[i].root.classList.toggle('offline', cls === 'bad');
}
function showConn(t) { $('#conn').textContent = t.connText || ''; $('#conn').className = 'conn ' + (t.connCls || ''); }

function sendResize(t) {
  if (t.ws?.readyState === 1) t.ws.send('\x00' + JSON.stringify({ type: 'resize', cols: t.term.cols, rows: t.term.rows }));
}

function destroyTerm(name) {
  const t = terms.get(name);
  if (!t) return;
  t.closedByUs = true;
  t.ws?.close();
  t.term.dispose();
  t.el.remove();
  terms.delete(name);
}

// ---------- barra lateral contraíble ----------
// En el teléfono el panel es un menú superpuesto: arranca cerrado y no se recuerda
const phone = matchMedia('(max-width: 700px)');
function setSidebar(collapsed) {
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  if (!phone.matches) localStorage.setItem('hermes.sidebarCollapsed', collapsed ? '1' : '');
  requestAnimationFrame(() => paneEls.forEach((_, i) => fitPane(i)));
}
const toggleSidebar = () => setSidebar(!document.body.classList.contains('sidebar-collapsed'));
$('#btn-collapse').onclick = toggleSidebar;
$('#btn-expand').onclick = toggleSidebar;
setSidebar(phone.matches || !!localStorage.getItem('hermes.sidebarCollapsed'));
$('#scrim').onclick = () => setSidebar(true);
// en el teléfono no hay lugar para varias terminales a la vez
const phoneLayout = () => { if (phone.matches && layout !== 'single') setLayout('single'); };
phone.addEventListener('change', () => { phoneLayout(); setSidebar(phone.matches || !!localStorage.getItem('hermes.sidebarCollapsed')); });

// ---------- notificaciones ----------
function notify(title, body) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const n = new Notification(title, { body, tag: title });
  n.onclick = () => { window.focus(); setView('terms'); select(title); n.close(); };
}
document.addEventListener('click', () => {
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
}, { once: true });

// ---------- atajos ----------
const LAYOUT_KEYS = ['single', 'rows2', 'cols2', 'tri', 'grid4'];
function openKeys() { const d = $('#dlg-keys'); if (!d.open) d.showModal(); }
$('#btn-keys').onclick = openKeys;
$('#keys-close').onclick = () => $('#dlg-keys').close();

// Se llama desde la terminal (xterm) y otra vez cuando el mismo evento sube al document:
// la marca evita ejecutar dos veces un atajo que alterna (zoom, barra lateral, pantalla completa…).
function globalShortcut(e) {
  if (e.__hermes !== undefined) return e.__hermes;
  return (e.__hermes = handleShortcut(e));
}

function handleShortcut(e) {
  if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyH') { e.preventDefault(); openKeys(); return true; }
  // "?" abre la ayuda si no se está escribiendo (en una terminal "?" va a la terminal)
  if (e.key === '?' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.target.closest?.('.xterm')
      && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) && !document.querySelector('dialog[open]')) {
    e.preventDefault(); openKeys(); return true;
  }
  if (view === 'saved' && !e.altKey && !e.ctrlKey && !e.metaKey && saved.onKey(e)) return true;
  if (!e.altKey || e.ctrlKey || e.metaKey) return false;
  // tamaño de la letra de las terminales: Alt+= / Alt+- / Alt+0
  // (por carácter y por tecla: en el teclado español "+" y "-" están en otro lugar que en el inglés)
  if (e.key === '+' || e.key === '=' || e.code === 'Equal' || e.code === 'NumpadAdd') { e.preventDefault(); termfont.zoom(+1); return true; }
  if (e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract') { e.preventDefault(); termfont.zoom(-1); return true; }
  if ((e.key === '0' || e.code === 'Numpad0') && !e.shiftKey) { e.preventDefault(); termfont.zoom(0); return true; }
  if (e.code === 'KeyJ') { e.preventDefault(); launcher.open(e.shiftKey ? 'saved' : 'terms'); return true; }
  if (e.code === 'KeyG' && !e.shiftKey) { e.preventDefault(); setView(view === 'terms' ? 'saved' : 'terms'); return true; }
  if (view === 'saved' && e.code === 'KeyN' && !e.shiftKey) { e.preventDefault(); saved.openForm(); return true; }
  if (e.shiftKey) {
    const dir = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[e.code];
    if (dir) { e.preventDefault(); moveFocus(dir); return true; }
    const m = /^Digit([1-5])$/.exec(e.code);
    if (m) { e.preventDefault(); setLayout(LAYOUT_KEYS[m[1] - 1]); return true; }
    if (e.code === 'KeyD') { e.preventDefault(); tools.openDiff(); return true; }
    if (e.code === 'KeyF') { e.preventDefault(); tools.toggleFullscreen(); return true; }
    // buscar en el historial: Alt+Shift+H (Alt+F queda para la terminal: avanzar una palabra)
    if (e.code === 'KeyH') { e.preventDefault(); searchUi.open(); return true; }
    if (e.code === 'KeyK') { e.preventDefault(); tools.toggleQuickbar(); return true; }
    return false;
  }
  if (e.code === 'KeyM') { e.preventDefault(); dictate.toggle(); return true; }
  if (e.code === 'KeyN') { e.preventDefault(); openNew(); return true; }
  if (e.code === 'KeyS') { e.preventDefault(); toggleSidebar(); return true; }
  if (e.code === 'KeyZ') { e.preventDefault(); toggleZoom(); return true; }
  const m = /^Digit([1-9])$/.exec(e.code);
  if (m && sessions[m[1] - 1]) { e.preventDefault(); setView('terms'); select(sessions[m[1] - 1].name); return true; }
  return false;
}

// ---------- vistas: terminales / guardadas ----------
let savedTimer;
function setView(v) {
  view = v;
  $('#terms-view').hidden = v !== 'terms';
  $('#saved-view').hidden = v !== 'saved';
  document.querySelectorAll('#views button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  clearInterval(savedTimer);
  if (v === 'saved') {
    if (!location.hash.startsWith('#saved')) history.replaceState(null, '', '#saved');
    saved.load();
    savedTimer = setInterval(() => { if (!document.hidden && !document.querySelector('dialog[open]')) saved.load(); }, 5000);
  } else {
    history.replaceState(null, '', current ? '#' + encodeURIComponent(current) : location.pathname);
    requestAnimationFrame(() => { paneEls.forEach((_, i) => fitPane(i)); placeSplitters(); terms.get(current)?.term.focus(); });
  }
}
document.querySelectorAll('#views button').forEach(b => b.onclick = () => { setView(b.dataset.view); if (phone.matches) setSidebar(true); });
$('#btn-expand-2').onclick = () => toggleSidebar();

saved.init({
  toast: (msg, err) => toast(msg, err),
  home: '',
  async onOpen(name) {
    setView('terms');
    await refresh();
    select(name);
  },
});

$('#btn-save-live').onclick = () => {
  const s = sessions.find(x => x.name === current);
  if (!s) return;
  if (s.saved) { setView('saved'); saved.show(s.saved.name); return; }
  saved.openForm(null, { session_uuid: s.uuid, cwd: s.cwd, name: label(s), title: cleanTitle(s.title).replace(/^Claude Code$/, ''), session_live: true, machine: s.remote ? s.machine : undefined });
};
document.addEventListener('keydown', globalShortcut);

document.querySelectorAll('#layouts button[data-layout]').forEach(b => {
  b.title = `${LAYOUTS[b.dataset.layout].label} (Alt+Shift+${LAYOUT_KEYS.indexOf(b.dataset.layout) + 1})`;
  b.onclick = () => setLayout(b.dataset.layout);
});
$('#btn-zoom').onclick = toggleZoom;

// ---------- acciones ----------
function openNew() {
  const f = $('#form-new');
  f.reset();
  f.name.value = '';
  $('#new-error').textContent = '';
  const dirs = [...new Set([...recentDirs, ...sessions.map(s => prettyPath(s.cwd))])].slice(0, 15);
  $('#recent-dirs').innerHTML = dirs.map(d => `<option value="${d.replace(/"/g, '&quot;')}">`).join('');
  f.cwd.value = dirs[0] || '~';
  // P-07: también se puede crear en una máquina administrada con permiso "administrar"
  const adm = machines.filter(m => m.status === 'ok' && m.perm === 'admin');
  $('#new-machine-row').hidden = !adm.length;   // (sin máquinas con "administrar": solo esta)
  const localOk = !me || me.role === 'owner' || me.local === 'admin';
  f.machine.innerHTML = (localOk ? `<option value="">${host || 'Esta máquina'}</option>` : '') +
    adm.map(m => `<option value="${m.id}">${m.name.replace(/</g, '&lt;')}${m.folders ? ' — en ' + m.folders.join(', ').replace(/</g, '&lt;') : ''}</option>`).join('');
  $('#dlg-new').showModal();
  f.name.focus();
}
$('#btn-new').onclick = openNew;
$('#btn-new-2').onclick = openNew;
document.querySelectorAll('.presets button').forEach(b => b.onclick = () => { $('#form-new').command.value = b.dataset.cmd; });

$('#form-new').addEventListener('submit', async e => {
  if (e.submitter?.value !== 'ok') return;
  e.preventDefault();
  const f = e.target;
  const body = { name: f.name.value.trim(), cwd: f.cwd.value.trim(), command: f.command.value, machine: f.machine.value || undefined };
  const r = await fetch('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) { $('#new-error').textContent = data.error; return; }
  if (body.cwd) {
    const i = recentDirs.indexOf(body.cwd);
    if (i >= 0) recentDirs.splice(i, 1);
    recentDirs.unshift(body.cwd);
    localStorage.setItem('hermes.recentDirs', JSON.stringify(recentDirs.slice(0, 15)));
  }
  $('#dlg-new').close();
  await refresh();
  // va al panel enfocado si está vacío, si no al primer panel vacío, si no reemplaza el enfocado
  const firstFree = panes.indexOf(null);
  const full = body.machine ? `${body.machine}:${body.name}` : body.name;
  assign(panes[focused] == null ? focused : firstFree >= 0 ? firstFree : focused, full);
});

$('#btn-kill').onclick = async () => {
  if (!current || !confirm(`¿Cerrar la sesión "${current}"? Se termina el proceso que corre en ella.`)) return;
  const name = current;
  await fetch('/api/sessions/' + encodeURIComponent(name), { method: 'DELETE' });
  panes = panes.map(n => (n === name ? null : n));
  destroyTerm(name);
  placeTerms();
  focusPane(focused);
  refresh();
};

$('#btn-rename').onclick = async () => {
  const old = current;
  const newName = prompt('Nuevo nombre', old)?.trim();
  if (!newName || newName === old) return;
  const r = await fetch('/api/sessions/' + encodeURIComponent(old), {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ newName }),
  });
  if (!r.ok) return alert((await r.json()).error);
  destroyTerm(old);
  panes = panes.map(n => (n === old ? newName : n));
  await refresh();
  placeTerms();
  focusPane(focused);
};

$('#btn-logout').onclick = async () => {
  leaving = true;
  for (const name of [...terms.keys()]) destroyTerm(name);
  await fetch('/api/logout', { method: 'POST' });
  location.replace('/login');
};

$('#btn-copy').onclick = () => {
  navigator.clipboard.writeText(`hcw a ${current}`);
  $('#btn-copy').textContent = '¡Copiado!';
  setTimeout(() => ($('#btn-copy').textContent = 'hcw a'), 1200);
};

// ---------- archivos: botón, Ctrl+V y arrastrar ----------
// Imágenes, PDF, Word, Excel, audio (mp3, ogg…), etc. La lista exacta la decide el servidor.
const UPLOAD_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'heic', 'pdf', 'docx', 'doc', 'odt', 'rtf', 'xlsx', 'xls', 'ods',
  'pptx', 'odp', 'txt', 'md', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'log', 'html', 'sql', 'mp3', 'ogg', 'oga', 'opus', 'wav',
  'm4a', 'aac', 'flac', 'webm', 'amr', 'mp4', 'mov', 'mkv', 'zip', 'tar', 'gz', 'tgz', '7z']);
let MAX_UPLOAD_MB = 100;
fetch('/api/upload-types').then(r => r.ok && r.json()).then(d => {
  if (!d) return;
  UPLOAD_EXT.clear(); d.ext.forEach(x => UPLOAD_EXT.add(x)); MAX_UPLOAD_MB = d.maxMb;
  $('#file-input').accept = [...UPLOAD_EXT].map(x => '.' + x).join(',') + ',image/*,audio/*';
}).catch(() => {});
const PASTE_IMAGE = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const extOf = f => (/\.([^.]+)$/.exec(f.name || '')?.[1] || '').toLowerCase();
const allowed = f => UPLOAD_EXT.has(extOf(f)) || (!extOf(f) && PASTE_IMAGE.includes(f.type));
const isImage = f => PASTE_IMAGE.includes(f.type) || /^(png|jpe?g|gif|webp)$/.test(extOf(f));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
let toastTimer;
function toast(msg, isError = false, ms = 3500) {
  let el = $('#toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
  el.textContent = msg;
  el.className = 'show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => (el.className = ''), ms);
}

async function uploadFiles(files, session = current) {
  files = [...files];
  const ok = files.filter(allowed);
  const bad = files.filter(f => !allowed(f));
  if (!session || !ok.length) {
    if (files.length) toast(`No se puede adjuntar ${bad.map(f => f.name || 'ese archivo').join(', ')}: tipo no permitido`, true, 6000);
    return;
  }
  const big = ok.filter(f => f.size > MAX_UPLOAD_MB * 1024 * 1024);
  const send = ok.filter(f => !big.includes(f));
  toast(`Subiendo ${plural(send.length, 'archivo', 'archivos')} a ${session}…`, false, 0);
  const results = await Promise.allSettled(send.map(async f => {
    const r = await fetch(`/api/sessions/${encodeURIComponent(session)}/upload`, {
      method: 'POST',
      headers: { 'content-type': f.type || 'application/octet-stream', 'x-filename': encodeURIComponent(f.name || 'pegada') },
      body: f,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`${f.name}: ${data.error || (r.status === 413 ? `demasiado grande (máx ${MAX_UPLOAD_MB} MB)` : r.status)}`);
    return data.path;
  }));
  const paths = results.filter(r => r.status === 'fulfilled').map(r => r.value);
  const errors = [
    ...results.filter(r => r.status === 'rejected').map(r => r.reason.message),
    ...big.map(f => `${f.name}: demasiado grande (máx ${MAX_UPLOAD_MB} MB)`),
    ...bad.map(f => `${f.name}: tipo no permitido`),
  ];
  if (paths.length) {
    // como arrastrar archivos a la consola: rutas separadas por espacio, sin Enter
    await fetch(`/api/sessions/${encodeURIComponent(session)}/paste`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: paths.join(' ') + ' ' }),
    });
  }
  if (errors.length) toast(errors.join(' · '), true, 7000);
  else {
    const imgs = send.filter(isImage).length;
    toast(`${plural(paths.length, 'archivo adjuntado', 'archivos adjuntados')} en ${session}` +
      (imgs === paths.length ? ' — escribe tu mensaje y Enter' : ' — la ruta quedó en el mensaje: dile a Claude qué hacer y Enter'), false, 5000);
  }
  terms.get(session)?.term.focus();
}

$('#btn-upload').onclick = () => $('#file-input').click();
$('#file-input').onchange = e => { uploadFiles(e.target.files); e.target.value = ''; };

// Ctrl+V con una imagen o archivos copiados en el portapapeles → panel enfocado
document.addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length || !current) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  uploadFiles(files);
}, true);

// Arrastrar archivos: van al panel sobre el que se sueltan
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
const paneOf = e => paneEls.findIndex(p => p.root.contains(e.target));
let dragPane = null;
$('#grid').addEventListener('dragover', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  const i = paneOf(e);
  const p = paneEls[i];
  if (dragPane !== p) { dragPane?.root.classList.remove('dragover'); dragPane = panes[i] ? p : null; dragPane?.root.classList.add('dragover'); }
});
$('#grid').addEventListener('dragleave', e => {
  if (!$('#grid').contains(e.relatedTarget)) { dragPane?.root.classList.remove('dragover'); dragPane = null; }
});
$('#grid').addEventListener('drop', e => {
  e.preventDefault();
  dragPane?.root.classList.remove('dragover'); dragPane = null;
  const i = paneOf(e);
  if (i < 0 || !panes[i] || !e.dataTransfer?.files?.length) return;
  focusPane(i);
  uploadFiles(e.dataTransfer.files, panes[i]);
});

// Evitar cerrar la pestaña por accidente (Ctrl+W) con sesiones abiertas
window.addEventListener('beforeunload', e => { if (!leaving && terms.size) e.preventDefault(); });

tools.init({
  refresh: () => refresh(),
  current: () => current,
  currentSession: () => sessions.find(s => s.name === current),
  host: () => host,
  pretty: prettyPath,
  toast: (m, err, ms) => toast(m, err, ms),
  // envía bytes a la sesión como si se tipearan en su terminal
  send: (name, data) => { const t = terms.get(name); if (t?.ws?.readyState === 1) t.ws.send(enc.encode(data)); },
  focusTerm: () => terms.get(current)?.term.focus(),
  // terminal de un elemento .term, con el alto de su renglón en px (scroll táctil)
  termOf: el => {
    const t = [...terms.values()].find(x => x.el === el);
    return t && { name: t.name, cell: (el.querySelector('.xterm-screen')?.clientHeight || 0) / t.term.rows || 16 };
  },
  refit: () => requestAnimationFrame(() => { paneEls.forEach((_, i) => fitPane(i)); placeSplitters(); }),
});

searchUi.init({
  pretty: p => prettyPath(p),
  toast: (m, err) => toast(m, err),
  async goTo(name) { setView('terms'); await refresh(); select(name); },
  showSaved(name) { setView('saved'); saved.show(name); },
  async openSaved(name) {
    try {
      const r = await fetch(`/api/saved/${encodeURIComponent(name)}/open`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'No se pudo abrir');
      setView('terms'); await refresh(); select(d.name);
    } catch (e) { toast(e.message, true); }
  },
});

dictate.init({
  current: () => current,
  toast: (m, err, ms) => toast(m, err, ms),
  focusTerm: name => terms.get(name)?.term.focus(),
  // como al pegar: queda escrito en el mensaje de Claude, sin Enter
  paste: async (name, text) => {
    const r = await fetch(`/api/sessions/${encodeURIComponent(name)}/paste`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
  },
});

launcher.init({
  sessions: () => sessions,
  label: s => label(s) + (s.remote ? ` · ${s.machineName}` : ''),
  current: () => current,
  describe, stateOf,
  pretty: prettyPath,
  toast: (m, err) => toast(m, err),
  focusTerm: () => terms.get(current)?.term.focus(),
  select: name => { setView('terms'); select(name); if (phone.matches) setSidebar(true); },
  async openSaved(name, live) {
    if (live) { setView('terms'); select(live); return; }
    try {
      const r = await fetch(`/api/saved/${encodeURIComponent(name)}/open`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'No se pudo abrir');
      toast(d.already ? `Ya estaba abierta en «${d.name}»` : d.mode === 'resume' ? `Retomando «${name}»…` : `Iniciando «${name}»…`);
      setView('terms'); await refresh(); select(d.name);
    } catch (e) { toast(e.message, true); }
  },
});

// Ctrl+rueda (o pellizco en el touchpad) sobre las terminales: zoom de la letra
$('#terminals').addEventListener('wheel', e => {
  if (!e.ctrlKey) return;
  e.preventDefault(); e.stopPropagation();
  termfont.zoom(e.deltaY < 0 ? +1 : -1);
}, { passive: false, capture: true });

// ---------- arranque ----------
await termfont.init({
  terms: () => [...terms.values()],
  refit: () => requestAnimationFrame(() => { paneEls.forEach((_, i) => fitPane(i)); placeSplitters(); }),
  toast: (m, err, ms) => toast(m, err, ms),
});
buildGrid();
await refresh();
const fromHash = decodeURIComponent(location.hash.slice(1));
if (fromHash.startsWith('saved')) {
  focusPane(focused);
  setView('saved');
  const name = fromHash.split('=')[1];
  if (name) saved.show(name);
} else if (fromHash && sessions.some(s => s.name === fromHash)) select(fromHash);
else focusPane(focused);
saved.load();
function openHash(h) {
  if (h.startsWith('saved')) { setView('saved'); const n = h.split('=')[1]; if (n) saved.show(n); }
  else if (h && sessions.some(s => s.name === h)) { setView('terms'); select(h); }
}
window.addEventListener('hashchange', () => openHash(decodeURIComponent(location.hash.slice(1))));
// se tocó un aviso push con HermesWeb ya abierta (lo manda sw.js)
navigator.serviceWorker?.addEventListener('message', e => {
  if (e.data?.type === 'open') refresh().then(() => openHash(decodeURIComponent((e.data.hash || '').slice(1))));
});
setInterval(refresh, 2000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
