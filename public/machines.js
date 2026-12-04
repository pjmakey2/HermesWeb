// P-07 · ⚙ Ajustes → Máquinas: agregar, editar, pausar y quitar máquinas administradas.
// Diseño: docs/P-07-maquinas-administradas.md
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (url, method = 'GET', body) => {
  const r = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
};
const PERMS = [
  ['view', 'Ver', 'terminal en vivo, solo lectura'],
  ['control', 'Controlar', 'además: escribir, aprobar permisos de Claude, interrumpir, pegar, dictar'],
  ['admin', 'Administrar', 'además: crear, renombrar y cerrar sesiones'],
];
const ago = ms => { const s = Math.round((Date.now() - ms) / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`; };
let ctx;

export function init(c) { ctx = c; }

// sección dentro de Ajustes
export async function render(el) {
  let d;
  try { d = await api('/api/machines'); } catch (e) { el.innerHTML = `<h3>Máquinas</h3><p class="error">${esc(e.message)}</p>`; return; }
  const rows = d.machines.map(m => {
    const st = m.paused ? 'pausada' : m.status === 'ok' ? `● conectada · ${m.sessions} ${m.sessions === 1 ? 'sesión compartida' : 'sesiones compartidas'}`
      : m.status === 'error' ? `desconectada: ${m.error}${m.lastSeen ? ` (vista hace ${ago(m.lastSeen)})` : ''}` : 'conectando…';
    return `<div class="machine-row">
      <div class="m-main"><div class="m-name">${esc(m.name)} <span class="muted small">${esc(m.remote?.name || '')} · ${esc(m.permLabel)}</span></div>
        <div class="m-sub ${m.status === 'error' && !m.paused ? 'bad' : ''}">${esc(st)}</div>
        <div class="m-sub">Comparte: ${m.folders ? ([...m.folders.map(f => f + (m.perms?.[f] ? ` (${PERM_WORD[m.perms[f]]})` : '')), ...(m.groups || []).map(g => `grupo ${g}`)].join(', ') || 'ninguna sesión') : 'todas las sesiones'}${m.remote?.version ? ' · ' + esc(m.remote.version) : ''}</div></div>
      <button data-edit="${esc(m.id)}">Editar</button></div>`;
  }).join('');
  el.innerHTML = `<h3>Máquinas</h3>
    ${d.managedBy ? `<p>🛡 Esta máquina está administrada por <b>${esc(d.managedBy.name)}</b> (permiso: ${esc(d.managedBy.permLabel)}; comparte: ${esc(d.managedBy.folders ? d.managedBy.folders.join(', ') || 'ninguna' : 'todas las sesiones')}). Para dejar de compartir: <code>npm run managed -- release</code> en esta máquina.</p>` : ''}
    <p class="muted small">Máquinas que administras como Owner (${esc(d.owner)}): ves aquí sus sesiones compartidas, según el permiso que elijas.</p>
    <div class="machines-list">${rows || '<p class="muted small">Todavía no agregaste ninguna.</p>'}</div>
    <div class="row-actions"><button id="mc-add" class="primary">+ Agregar máquina</button></div>`;
  el.querySelector('#mc-add').onclick = () => openAdd(() => render(el));
  el.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => openEdit(d.machines.find(m => m.id === b.dataset.edit), () => render(el)));
}

function dialog() {
  let dlg = $('#dlg-machine');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'dlg-machine';
    dlg.className = 'machine-dlg';
    document.body.appendChild(dlg);
  }
  return dlg;
}

// carpeta con permiso propio: "~/projects/Interno : ver"
const PERM_WORD = { view: 'ver', control: 'controlar', admin: 'administrar' };
const WORD_PERM = { ver: 'view', controlar: 'control', administrar: 'admin' };
const folderLines = g => (g.folders || []).map(f => g.perms?.[f] ? `${f} : ${PERM_WORD[g.perms[f]]}` : f).join('\n');

// permiso + qué compartir + avisos (lo mismo al agregar y al editar)
function grantFields(g = {}, folderHints = [], groupHints = []) {
  const mode = !g.folders ? 'all' : (g.folders.length || g.groups?.length) ? 'folders' : 'none';
  return `
    <fieldset><legend>Permiso sobre las sesiones compartidas</legend>
      ${PERMS.map(([v, t, d]) => `<label class="radio"><input type="radio" name="perm" value="${v}" ${(g.perm || 'view') === v ? 'checked' : ''}> <b>${t}</b> <small>— ${d}</small></label>`).join('')}
    </fieldset>
    <fieldset><legend>Qué sesiones se comparten</legend>
      <label class="radio"><input type="radio" name="share" value="all" ${mode === 'all' ? 'checked' : ''}> Todas</label>
      <label class="radio"><input type="radio" name="share" value="folders" ${mode === 'folders' ? 'checked' : ''}> Solo una selección:</label>
      <label class="small">Carpetas (una por línea; para otro permiso, por ejemplo «~/projects/Interno : ver»)
        <textarea name="folders" rows="3" placeholder="~/projects/ClienteX&#10;~/projects/Interno : ver">${esc(folderLines(g))}</textarea></label>
      ${folderHints.length ? `<p class="muted small">Carpetas con sesiones ahora: ${folderHints.map(f => `<a href="#" data-folder="${esc(f)}">${esc(f)}</a>`).join(' · ')}</p>` : ''}
      <label class="small">Grupos de sesiones guardadas (uno por línea; incluye sus subgrupos)
        <textarea name="groups" rows="2" placeholder="Clientes / ClienteX">${esc((g.groups || []).join('\n'))}</textarea></label>
      ${groupHints.length ? `<p class="muted small">Grupos en esa máquina: ${groupHints.map(x => `<a href="#" data-group="${esc(x)}">${esc(x)}</a>`).join(' · ')}</p>` : ''}
      <label class="radio"><input type="radio" name="share" value="none" ${mode === 'none' ? 'checked' : ''}> Ninguna por ahora</label>
      <p class="muted small">El filtro y el permiso los aplica la otra máquina: lo no compartido nunca sale de ella.</p>
    </fieldset>
    <label class="radio"><input type="checkbox" name="notify" ${g.notify !== false ? 'checked' : ''}> Incluir sus sesiones en mis avisos (terminó / pide permiso)</label>`;
}
function readGrant(f) {
  const share = f.share.value;
  const folders = [], perms = {};
  for (const line of f.folders.value.split('\n').map(x => x.trim()).filter(Boolean)) {
    const m = /^(.*?)\s*:\s*(ver|controlar|administrar)$/i.exec(line);
    const dir = (m ? m[1] : line).trim();
    if (!/^(~|\/)/.test(dir)) throw new Error(`«${dir}» no es una carpeta (debe empezar con ~ o /)`);
    folders.push(dir);
    if (m) perms[dir] = WORD_PERM[m[2].toLowerCase()];
  }
  const groups = f.groups.value.split('\n').map(x => x.trim()).filter(Boolean);
  if (share === 'folders' && !folders.length && !groups.length) throw new Error('Escribe al menos una carpeta o un grupo (o elige "Todas" / "Ninguna")');
  return share === 'all' ? { perm: f.perm.value, folders: null, groups: [], perms, notify: f.notify.checked }
    : share === 'none' ? { perm: f.perm.value, folders: [], groups: [], perms: {}, notify: f.notify.checked }
    : { perm: f.perm.value, folders, groups, perms, notify: f.notify.checked };
}
function wireHints(f) {
  const add = (field, v) => {
    const cur = f[field].value.split('\n').map(x => x.trim()).filter(Boolean);
    if (!cur.includes(v)) f[field].value = [...cur, v].join('\n');
    f.share.value = 'folders';
  };
  f.querySelectorAll('[data-folder]').forEach(a => a.onclick = e => { e.preventDefault(); add('folders', a.dataset.folder); });
  f.querySelectorAll('[data-group]').forEach(a => a.onclick = e => { e.preventDefault(); add('groups', a.dataset.group); });
}

export function openAdd(done) {
  const dlg = dialog();
  dlg.innerHTML = `<form method="dialog" id="mc-form">
    <h2>Agregar máquina</h2>
    <p class="muted small">En la otra máquina: <code>scripts/deploy.sh --managed</code> (o <code>npm run managed -- enroll</code>) muestra su dirección y una clave de un solo uso.</p>
    <label>Dirección <input name="url" required placeholder="https://maquina.<tailnet>.ts.net" autocomplete="off"></label>
    <label>Clave <input name="key" required placeholder="HMK-XXXX-XXXX-XXXX-XXXX" autocomplete="off" spellcheck="false"></label>
    <div class="row-actions"><button type="button" id="mc-probe">Probar conexión</button></div>
    <div id="mc-step2"></div>
    <p class="error" id="mc-error"></p>
    <menu><button value="cancel" formnovalidate>Cancelar</button><button value="ok" class="primary" id="mc-ok" disabled>Agregar</button></menu>
  </form>`;
  const f = dlg.querySelector('form');
  const err = m => { dlg.querySelector('#mc-error').textContent = m || ''; };
  dlg.querySelector('#mc-probe').onclick = async e => {
    err(); e.target.disabled = true; e.target.textContent = 'Probando…';
    try {
      const p = await api('/api/machines/probe', 'POST', { url: f.url.value, key: f.key.value });
      dlg.querySelector('#mc-step2').innerHTML = `
        <div class="probe-card">✓ <b>${esc(p.name)}</b> · ${esc(p.hostname)} · ${esc(p.platform)} · HermesWeb ${esc(p.version)}<br>
          <span class="muted">${p.sessions} ${p.sessions === 1 ? 'sesión abierta' : 'sesiones abiertas'}</span></div>
        <label>Nombre en tu barra lateral <input name="name" value="${esc(p.name)}" maxlength="40"></label>
        ${grantFields({ perm: 'view', folders: [] }, p.folders, p.groups || [])}`;
      wireHints(f);
      dlg.querySelector('#mc-ok').disabled = false;
    } catch (x) { err(x.message); }
    e.target.disabled = false; e.target.textContent = 'Probar conexión';
  };
  f.addEventListener('submit', async e => {
    if (e.submitter?.value !== 'ok') return;
    e.preventDefault(); err();
    try {
      const g = readGrant(f);
      await api('/api/machines', 'POST', { url: f.url.value, key: f.key.value, name: f.name.value, ...g });
      dlg.close();
      ctx.toast(`Máquina «${f.name.value}» agregada`);
      ctx.refresh(); done?.();
    } catch (x) { err(x.message); }
  });
  dlg.showModal();
  f.url.focus();
}

export async function openEdit(m, done) {
  const dlg = dialog();
  let groupHints = [];
  try { const r = await fetch(`/api/machines/${encodeURIComponent(m.id)}/saved-groups`); if (r.ok) groupHints = (await r.json()).map(g => g.path); } catch {}
  dlg.innerHTML = `<form method="dialog" id="mc-form">
    <h2>${esc(m.name)}</h2>
    <p class="muted small">${esc(m.url)} · ${esc(m.remote?.name || '')} ${esc(m.remote?.version || '')}</p>
    <label>Nombre en tu barra lateral <input name="name" value="${esc(m.name)}" maxlength="40"></label>
    ${grantFields({ perm: m.perm, folders: m.folders, groups: m.groups, perms: m.perms, notify: m.notify }, [], groupHints)}
    <div class="row-actions">
      <button type="button" id="mc-pause">${m.paused ? 'Reanudar' : 'Pausar'}</button>
      <button type="button" id="mc-log">Registro de accesos</button>
      <button type="button" id="mc-remove" class="danger">Quitar máquina</button>
    </div>
    <div id="mc-extra"></div>
    <p class="error" id="mc-error"></p>
    <menu><button value="cancel" formnovalidate>Cerrar</button><button value="ok" class="primary">Guardar</button></menu>
  </form>`;
  const f = dlg.querySelector('form');
  wireHints(f);
  const err = x => { dlg.querySelector('#mc-error').textContent = x || ''; };
  const after = msg => { ctx.toast(msg); ctx.refresh(); done?.(); };
  dlg.querySelector('#mc-pause').onclick = async () => {
    try { await api(`/api/machines/${m.id}`, 'PATCH', { paused: !m.paused }); dlg.close(); after(m.paused ? 'Máquina reanudada' : 'Máquina pausada'); }
    catch (x) { err(x.message); }
  };
  dlg.querySelector('#mc-log').onclick = async () => {
    const box = dlg.querySelector('#mc-extra');
    box.innerHTML = '<p class="muted small">Cargando…</p>';
    try {
      const { entries } = await api(`/api/machines/${m.id}/log`);
      const what = e => ({ adopt: 'adoptó la máquina', grant: `cambió el permiso (${e.perm})`, open: `abrió ${e.session} (${e.mode})`, close: `cerró ${e.session}${e.wrote ? ' — escribió' : ''}`,
        paste: `pegó en ${e.session}`, 'open-saved': `abrió la guardada ${e.saved} (${e.session})`, api: `${e.method} ${e.path}`, create: `creó ${e.session}`, rename: `renombró ${e.session} → ${e.to}`, kill: `cerró la sesión ${e.session}`, release: 'liberó la máquina' }[e.action] || e.action);
      box.innerHTML = `<div class="log-list">${entries.map(e => `<div>${esc(new Date(e.ts).toLocaleString())} · ${esc(e.owner || e.by || '')} ${esc(what(e))}</div>`).join('') || '<div>Sin registros.</div>'}</div>`;
    } catch (x) { box.innerHTML = ''; err(x.message); }
  };
  let armed = false;
  dlg.querySelector('#mc-remove').onclick = async e => {
    if (!armed) { armed = true; e.target.textContent = '¿Seguro? Clic otra vez para quitarla'; return; }
    try {
      const r = await api(`/api/machines/${m.id}`, 'DELETE');
      dlg.close();
      after(r.warning || `«${m.name}» quitada: ya no compartirá sesiones contigo`);
    } catch (x) { err(x.message); }
  };
  f.addEventListener('submit', async e => {
    if (e.submitter?.value !== 'ok') return;
    e.preventDefault(); err();
    try {
      await api(`/api/machines/${m.id}`, 'PATCH', { name: f.name.value, ...readGrant(f) });
      dlg.close();
      after('Cambios guardados');
    } catch (x) { err(x.message); }
  });
  dlg.showModal();
}
