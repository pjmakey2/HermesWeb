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
        <div class="m-sub">Comparte: ${m.folders ? (m.folders.length ? esc(m.folders.join(', ')) : 'ninguna sesión') : 'todas las sesiones'}${m.remote?.version ? ' · ' + esc(m.remote.version) : ''}</div></div>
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

// permiso + qué compartir + avisos (lo mismo al agregar y al editar)
function grantFields(g = {}, folderHints = []) {
  const mode = !g.folders ? 'all' : g.folders.length ? 'folders' : 'none';
  return `
    <fieldset><legend>Permiso sobre las sesiones compartidas</legend>
      ${PERMS.map(([v, t, d]) => `<label class="radio"><input type="radio" name="perm" value="${v}" ${(g.perm || 'view') === v ? 'checked' : ''}> <b>${t}</b> <small>— ${d}</small></label>`).join('')}
    </fieldset>
    <fieldset><legend>Qué sesiones se comparten</legend>
      <label class="radio"><input type="radio" name="share" value="all" ${mode === 'all' ? 'checked' : ''}> Todas</label>
      <label class="radio"><input type="radio" name="share" value="folders" ${mode === 'folders' ? 'checked' : ''}> Solo las de estas carpetas (una por línea):</label>
      <textarea name="folders" rows="3" placeholder="~/projects/ClienteX">${esc((g.folders || []).join('\n'))}</textarea>
      ${folderHints.length ? `<p class="muted small">Carpetas con sesiones ahora: ${folderHints.map(f => `<a href="#" data-folder="${esc(f)}">${esc(f)}</a>`).join(' · ')}</p>` : ''}
      <label class="radio"><input type="radio" name="share" value="none" ${mode === 'none' ? 'checked' : ''}> Ninguna por ahora</label>
      <p class="muted small">El filtro y el permiso los aplica la otra máquina: lo no compartido nunca sale de ella.</p>
    </fieldset>
    <label class="radio"><input type="checkbox" name="notify" ${g.notify !== false ? 'checked' : ''}> Incluir sus sesiones en mis avisos (terminó / pide permiso)</label>`;
}
function readGrant(f) {
  const share = f.share.value;
  const folders = f.folders.value.split('\n').map(x => x.trim()).filter(Boolean);
  if (share === 'folders' && !folders.length) throw new Error('Escribe al menos una carpeta (o elige "Todas" / "Ninguna")');
  return { perm: f.perm.value, folders: share === 'all' ? null : share === 'none' ? [] : folders, notify: f.notify.checked };
}
function wireHints(f) {
  f.querySelectorAll('[data-folder]').forEach(a => a.onclick = e => {
    e.preventDefault();
    const cur = f.folders.value.split('\n').map(x => x.trim()).filter(Boolean);
    if (!cur.includes(a.dataset.folder)) f.folders.value = [...cur, a.dataset.folder].join('\n');
    f.share.value = 'folders';
  });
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
        ${grantFields({ perm: 'view', folders: [] }, p.folders)}`;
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

export function openEdit(m, done) {
  const dlg = dialog();
  dlg.innerHTML = `<form method="dialog" id="mc-form">
    <h2>${esc(m.name)}</h2>
    <p class="muted small">${esc(m.url)} · ${esc(m.remote?.name || '')} ${esc(m.remote?.version || '')}</p>
    <label>Nombre en tu barra lateral <input name="name" value="${esc(m.name)}" maxlength="40"></label>
    ${grantFields({ perm: m.perm, folders: m.folders, notify: m.notify })}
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
        paste: `pegó en ${e.session}`, create: `creó ${e.session}`, rename: `renombró ${e.session} → ${e.to}`, kill: `cerró la sesión ${e.session}`, release: 'liberó la máquina' }[e.action] || e.action);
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
