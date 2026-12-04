// P-09 · Mi cuenta, Usuarios, Registro y Equipo (Ajustes y botón 👥). Diseño: docs/P-09-equipos.md
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = async (url, method = 'GET', body) => {
  const r = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
};
const PERM_WORD = { view: 'ver', control: 'controlar', admin: 'administrar' };
const ROLES = [['supervisor', 'Supervisor'], ['developer', 'Desarrollador'], ['owner', 'Owner']];
const when = ts => (ts ? new Date(ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const money = n => (n == null ? '—' : `$${n.toFixed(2)}`);
let ctx;
export function init(c) { ctx = c; }

function dialog(id, cls = 'machine-dlg') {
  let d = document.getElementById(id);
  if (!d) { d = document.createElement('dialog'); d.id = id; d.className = cls; document.body.appendChild(d); }
  return d;
}

// ---------- Mi cuenta ----------
export async function renderAccount(el) {
  let me;
  try { me = await api('/api/me'); } catch (e) { el.innerHTML = `<h3>Mi cuenta</h3><p class="error">${esc(e.message)}</p>`; return; }
  el.innerHTML = `<h3>Mi cuenta</h3>
    <p><b>${esc(me.name)}</b> · usuario <code>${esc(me.login)}</code> · ${esc(me.roleLabel)}</p>
    ${me.access ? `<p class="muted small">Tienes acceso a: ${me.access.length ? me.access.map(a => `${esc(a.target === 'local' ? me.host : a.target)} (${PERM_WORD[a.perm]}${a.folders ? ': ' + esc(a.folders.join(', ')) : ''})`).join(' · ') : 'nada todavía (pídeselo al Owner)'}</p>` : ''}
    <div class="row-actions">
      <button id="ac-pass">Cambiar contraseña</button>
      <button id="ac-totp">${me.totp ? 'Quitar el segundo factor' : '🔐 Activar segundo factor'}</button>
    </div>
    <div id="ac-box"></div>
    <p class="muted small">Segundo factor: además de la contraseña, un código de 6 dígitos de una app (Google Authenticator, 1Password, Authy…). Recomendado.</p>`;
  const box = el.querySelector('#ac-box');
  el.querySelector('#ac-pass').onclick = () => {
    box.innerHTML = `<form class="mini-form"><input type="password" name="current" placeholder="Contraseña actual" autocomplete="current-password" required>
      <input type="password" name="password" placeholder="Nueva (mínimo 10)" autocomplete="new-password" minlength="10" required>
      <input type="password" name="password2" placeholder="Repetir la nueva" autocomplete="new-password" minlength="10" required>
      <button class="primary">Guardar</button><p class="error"></p></form>`;
    const f = box.querySelector('form');
    f.onsubmit = async e => {
      e.preventDefault();
      const err = f.querySelector('.error');
      if (f.password.value !== f.password2.value) { err.textContent = 'No coinciden'; return; }
      try { await api('/api/me/password', 'PUT', { current: f.current.value, password: f.password.value }); box.innerHTML = ''; ctx.toast('Contraseña cambiada. Tus otras sesiones se cerraron.'); }
      catch (x) { err.textContent = x.message; }
    };
  };
  el.querySelector('#ac-totp').onclick = async () => {
    if (me.totp) {
      box.innerHTML = `<form class="mini-form"><input name="code" inputmode="numeric" maxlength="6" placeholder="Código actual" required><button class="danger">Quitar</button><p class="error"></p></form>`;
      const f = box.querySelector('form');
      f.onsubmit = async e => { e.preventDefault(); try { await api('/api/me/totp', 'DELETE', { code: f.code.value }); ctx.toast('Segundo factor quitado'); renderAccount(el); } catch (x) { f.querySelector('.error').textContent = x.message; } };
      return;
    }
    const t = await api('/api/me/totp', 'POST');
    box.innerHTML = `<p class="small">En tu app de autenticación: <b>agregar cuenta → ingresar clave manualmente</b> y escribe esta clave:</p>
      <p><code class="totp-secret">${esc(t.secret.replace(/(.{4})/g, '$1 ').trim())}</code> <button type="button" id="ac-copy">Copiar</button></p>
      <p class="muted small">(o, si tu app acepta enlaces: <a href="${esc(t.uri)}">${esc('otpauth://…')}</a>)</p>
      <form class="mini-form"><input name="code" inputmode="numeric" maxlength="6" placeholder="Código que muestra la app" required><button class="primary">Confirmar</button><p class="error"></p></form>`;
    box.querySelector('#ac-copy').onclick = () => navigator.clipboard.writeText(t.secret).then(() => ctx.toast('Clave copiada'));
    const f = box.querySelector('form');
    f.onsubmit = async e => { e.preventDefault(); try { await api('/api/me/totp', 'PUT', { code: f.code.value }); ctx.toast('Segundo factor activado'); renderAccount(el); } catch (x) { f.querySelector('.error').textContent = x.message; } };
  };
}

// ---------- Usuarios (Owner) ----------
export async function renderUsers(el) {
  let d;
  try { d = await api('/api/users'); } catch (e) { el.innerHTML = `<h3>Usuarios</h3><p class="error">${esc(e.message)}</p>`; return; }
  const target = id => d.targets.find(t => t.id === id)?.name || id;
  el.innerHTML = `<h3>Usuarios</h3>
    <p class="muted small">Cada persona entra con su usuario y ve solo lo que le asignes. Lo que una máquina no comparte con este HermesWeb no se puede asignar.</p>
    <div class="machines-list">${d.users.map(u => `<div class="machine-row">
      <div class="m-main"><div class="m-name">${esc(u.name)} <span class="muted small">${esc(u.login)} · ${esc(u.roleLabel)}${u.totp ? ' · 🔐' : ''}</span></div>
        <div class="m-sub ${u.active ? '' : 'bad'}">${!u.active ? 'desactivado' : u.pending ? 'invitación pendiente' : `último ingreso: ${esc(when(u.last_login))}`}</div>
        ${u.role === 'owner' ? '<div class="m-sub">Todo</div>' : `<div class="m-sub">${u.access.length ? u.access.map(a => `${esc(target(a.target))}: ${PERM_WORD[a.perm]}${a.folders ? ' (' + esc(a.folders.join(', ')) + ')' : ''}`).join(' · ') : 'sin acceso asignado'}</div>`}</div>
      <button data-user="${u.id}">Editar</button></div>`).join('')}</div>
    <div class="row-actions"><button id="us-invite" class="primary">+ Invitar</button><button id="us-audit">Registro</button></div>`;
  el.querySelector('#us-invite').onclick = () => openUser(null, d, () => renderUsers(el));
  el.querySelector('#us-audit').onclick = () => openAudit(d.users);
  el.querySelectorAll('[data-user]').forEach(b => b.onclick = () => openUser(d.users.find(u => u.id === Number(b.dataset.user)), d, () => renderUsers(el)));
}

function accessRows(d, list) {
  return `<div id="ux-rows">${(list.length ? list : [{ target: 'local', perm: 'view', folders: null }]).map(a => accessRow(d, a)).join('')}</div>
    <button type="button" id="ux-add-row">+ Otra máquina</button>`;
}
function accessRow(d, a) {
  return `<div class="access-row">
    <select name="target">${d.targets.map(t => `<option value="${esc(t.id)}" ${t.id === a.target ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}<option value="" ${a.target ? '' : 'selected'}>— ninguna —</option></select>
    <select name="perm">${Object.entries(PERM_WORD).map(([k, w]) => `<option value="${k}" ${k === a.perm ? 'selected' : ''}>${w}</option>`).join('')}</select>
    <input name="folders" placeholder="todas las carpetas (o: ~/projects/X, ~/projects/Y)" value="${esc((a.folders || []).join(', '))}">
  </div>`;
}
const readAccess = box => [...box.querySelectorAll('.access-row')].map(r => ({
  target: r.querySelector('[name=target]').value, perm: r.querySelector('[name=perm]').value,
  folders: r.querySelector('[name=folders]').value.split(',').map(x => x.trim()).filter(Boolean),
})).filter(a => a.target);

function openUser(u, d, done) {
  const dlg = dialog('dlg-user');
  dlg.innerHTML = `<form method="dialog" id="ux-form">
    <h2>${u ? esc(u.name) : 'Invitar a alguien'}</h2>
    ${u ? `<p class="muted small">usuario <code>${esc(u.login)}</code></p>` : `<label>Usuario (para entrar) <input name="login" required pattern="[a-z0-9._\\-]{2,32}" placeholder="ana" autocapitalize="none"></label>`}
    <label>Nombre <input name="name" value="${esc(u?.name || '')}" placeholder="Ana Gómez"></label>
    <label>Rol <select name="role">${ROLES.map(([k, w]) => `<option value="${k}" ${(u?.role || 'supervisor') === k ? 'selected' : ''}>${w}</option>`).join('')}</select></label>
    <fieldset id="ux-access"><legend>Qué puede ver y hacer</legend>${accessRows(d, u?.access || [])}
      <p class="muted small">Ver: solo mirar. Controlar: escribir, aprobar, pegar, dictar. Administrar: además crear, cerrar y abrir guardadas. Carpetas: como las ve esa máquina (<code>~/projects/X</code>).</p></fieldset>
    <div id="ux-link"></div>
    ${u ? `<div class="row-actions">
      <button type="button" id="ux-toggle">${u.active ? 'Desactivar' : 'Activar'}</button>
      <button type="button" id="ux-relink">${u.pending ? 'Nuevo enlace de invitación' : 'Restablecer contraseña (enlace)'}</button>
      ${u.totp ? '<button type="button" id="ux-nototp">Quitar segundo factor</button>' : ''}
      <button type="button" id="ux-del" class="danger">Eliminar</button></div>` : ''}
    <p class="error" id="ux-error"></p>
    <menu><button value="cancel" formnovalidate>Cerrar</button><button value="ok" class="primary">${u ? 'Guardar' : 'Crear e invitar'}</button></menu>
  </form>`;
  const f = dlg.querySelector('form'), err = m => { dlg.querySelector('#ux-error').textContent = m || ''; };
  const syncRole = () => { dlg.querySelector('#ux-access').hidden = f.role.value === 'owner'; };
  f.role.onchange = syncRole; syncRole();
  dlg.querySelector('#ux-add-row').onclick = () => dlg.querySelector('#ux-rows').insertAdjacentHTML('beforeend', accessRow(d, { target: '', perm: 'view' }));
  const showLink = (link, expires) => {
    dlg.querySelector('#ux-link').innerHTML = `<div class="probe-card">Mándale este enlace (sirve una vez, hasta el ${esc(when(expires))}). Con él elige su contraseña:
      <p><code class="invite-link">${esc(link)}</code> <button type="button" id="ux-copy">Copiar</button></p></div>`;
    dlg.querySelector('#ux-copy').onclick = () => navigator.clipboard.writeText(link).then(() => ctx.toast('Enlace copiado'));
  };
  if (u) {
    dlg.querySelector('#ux-toggle').onclick = async () => { try { await api(`/api/users/${u.id}`, 'PATCH', { active: !u.active }); dlg.close(); done(); } catch (x) { err(x.message); } };
    dlg.querySelector('#ux-relink').onclick = async () => { try { const r = await api(`/api/users/${u.id}/invite`, 'POST'); showLink(r.link, r.expires); } catch (x) { err(x.message); } };
    dlg.querySelector('#ux-nototp')?.addEventListener('click', async () => { try { await api(`/api/users/${u.id}/totp`, 'DELETE'); dlg.close(); done(); } catch (x) { err(x.message); } });
    let armed = false;
    dlg.querySelector('#ux-del').onclick = async e => {
      if (!armed) { armed = true; e.target.textContent = '¿Seguro? Clic otra vez'; return; }
      try { await api(`/api/users/${u.id}`, 'DELETE'); dlg.close(); done(); } catch (x) { err(x.message); }
    };
  }
  f.addEventListener('submit', async e => {
    if (e.submitter?.value !== 'ok') return;
    e.preventDefault(); err();
    const body = { name: f.name.value.trim(), role: f.role.value, access: f.role.value === 'owner' ? [] : readAccess(dlg) };
    try {
      if (u) { await api(`/api/users/${u.id}`, 'PATCH', body); dlg.close(); ctx.toast('Cambios guardados'); done(); }
      else { const r = await api('/api/users', 'POST', { ...body, login: f.login.value.trim().toLowerCase() }); showLink(r.link, r.expires); dlg.querySelector('[value=ok]').hidden = true; done(); }
    } catch (x) { err(x.message); }
  });
  dlg.showModal();
}

// ---------- Registro (Owner) ----------
export async function openAudit(list = null) {
  const dlg = dialog('dlg-audit', 'wide');
  if (!list) list = (await api('/api/users').catch(() => ({ users: [] }))).users;
  const load = async user => {
    const { entries } = await api('/api/audit?limit=500' + (user ? '&user=' + encodeURIComponent(user) : ''));
    dlg.querySelector('#au-list').innerHTML = entries.map(e => `<div>${esc(when(e.ts))} · <b>${esc(e.user || '—')}</b> ${esc(e.action)} ${esc(e.target)} <span class="muted">${esc(e.detail)} ${esc(e.ip)}</span></div>`).join('') || '<div>Sin registros.</div>';
  };
  dlg.innerHTML = `<div class="dlg-head"><h2>Registro</h2><span class="grow"></span>
    <select id="au-user"><option value="">Todos</option>${list.map(u => `<option value="${esc(u.login)}">${esc(u.name)}</option>`).join('')}</select>
    <button class="icon" id="au-close">×</button></div><div class="log-list" id="au-list">Cargando…</div>`;
  dlg.querySelector('#au-close').onclick = () => dlg.close();
  dlg.querySelector('#au-user').onchange = e => load(e.target.value);
  dlg.showModal();
  load('');
}

// ---------- Equipo (Owner): quién está, en qué máquina, cuánto cuesta ----------
export async function openTeam() {
  const dlg = dialog('dlg-team', 'wide');
  dlg.innerHTML = `<div class="dlg-head"><h2>Equipo</h2><span class="grow"></span><button class="icon" id="tm-close">×</button></div><div id="tm-body"><p class="muted">Cargando…</p></div>`;
  dlg.querySelector('#tm-close').onclick = () => dlg.close();
  dlg.showModal();
  let d;
  try { d = await api('/api/team'); } catch (e) { dlg.querySelector('#tm-body').innerHTML = `<p class="error">${esc(e.message)}</p>`; return; }
  const st = s => [s.busy && `${s.busy} trabajando`, s.ask && `${s.ask} piden permiso`, s.idle && `${s.idle} esperando`, s.shell && `${s.shell} shell`].filter(Boolean).join(' · ') || '—';
  dlg.querySelector('#tm-body').innerHTML = `
    <h3 class="df-h">Máquinas</h3>
    <table class="us-table"><thead><tr><th>Máquina</th><th>Estado</th><th>Sesiones</th><th>Hoy</th><th>7 días</th></tr></thead><tbody>
    ${d.machines.map(m => `<tr><td><b>${esc(m.name)}</b>${m.id === 'local' ? ' <span class="muted small">(esta)</span>' : m.perm ? ` <span class="muted small">${esc(m.perm)}</span>` : ''}</td>
      <td class="${m.status === 'error' ? 'error' : ''}">${m.status === 'ok' ? '● conectada' : m.status === 'paused' ? 'pausada' : esc(m.error || m.status)}</td>
      <td>${m.sessions.total} <span class="muted small">${esc(st(m.sessions))}</span></td>
      <td>${money(m.cost.today)}</td><td>${money(m.cost.week)}${m.cost.partial ? ' <span class="muted small">(lo compartido)</span>' : ''}</td></tr>`).join('')}
    </tbody></table>
    <h3 class="df-h">Personas</h3>
    <table class="us-table"><thead><tr><th>Nombre</th><th>Rol</th><th>Ahora</th><th>Último ingreso</th></tr></thead><tbody>
    ${d.users.map(u => `<tr><td><b>${esc(u.name)}</b> <span class="muted small">${esc(u.login)}${u.totp ? ' · 🔐' : ''}</span></td><td>${esc(u.role)}${u.active ? '' : ' <span class="error">(desactivado)</span>'}</td>
      <td>${u.online ? `<span class="ok">● viendo ${esc(u.online.join(', '))}</span>` : u.pending ? '<span class="muted">invitación pendiente</span>' : '<span class="muted">—</span>'}</td><td class="muted">${esc(when(u.last_login))}</td></tr>`).join('')}
    </tbody></table>
    <p class="muted small">El costo es el que calcula Claude Code en cada máquina (equivalente en precios de API).</p>`;
}
