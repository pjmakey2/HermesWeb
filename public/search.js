// P-08 · Buscar en el historial de todas las conversaciones (Alt+Shift+H o 🔍).
// "¿En qué sesión hice X?": busca en lo que escribiste, lo que respondió Claude, los comandos y los
// archivos, en esta máquina y en las administradas. Desde un resultado: ir, abrir o retomar.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// el servidor marca las coincidencias con \u0001…\u0002: se escapa todo y se convierten en <mark>
const snip = s => esc(s).replace(/\u0001/g, '<mark>').replace(/\u0002/g, '</mark>').replace(/\s+/g, ' ');
const KIND = { 'tú': 'Tú', claude: 'Claude', comando: 'Comando', archivo: 'Archivo' };
const when = ts => { if (!ts) return ''; const d = new Date(ts); return isNaN(d) ? '' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); };
let ctx, timer, last = '', results = [];

export function init(c) {
  ctx = c;
  $('#btn-search').onclick = open;
  $('#se-close').onclick = () => $('#dlg-search').close();
  $('#se-q').oninput = () => { clearTimeout(timer); timer = setTimeout(run, 250); };
  $('#se-q').onkeydown = e => { if (e.key === 'Enter') { clearTimeout(timer); run(); } };
  $('#se-items').onclick = e => {
    const b = e.target.closest('[data-act]');
    if (b) act(b.dataset.act, results[Number(b.dataset.i)]);
  };
}

export function open() {
  const d = $('#dlg-search');
  if (!d.open) d.showModal();
  $('#se-q').focus();
  $('#se-q').select();
  if (!$('#se-q').value) status();
}

async function status() {
  try {
    const s = await (await fetch('/api/search/status')).json();
    $('#se-items').innerHTML = `<p class="muted small">${s.running ? `Armando el índice… ${s.done}/${s.files} conversaciones` : `${s.indexed} conversaciones indexadas en esta máquina.`}
      Busca palabras (todas deben aparecer) o una frase exacta "entre comillas". No importan mayúsculas ni acentos.</p>`;
  } catch {}
}

async function run() {
  const q = $('#se-q').value.trim();
  if (q === last) return;
  last = q;
  if (q.length < 2) { results = []; return status(); }
  $('#se-items').innerHTML = '<p class="muted small">Buscando…</p>';
  let d;
  try {
    const r = await fetch('/api/search?q=' + encodeURIComponent(q));
    d = await r.json();
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  } catch (e) { $('#se-items').innerHTML = `<p class="error">${esc(e.message)}</p>`; return; }
  if (q !== last) return;
  results = d.sessions;
  const many = d.sessions.some(s => s.machine);
  $('#se-items').innerHTML = `<p class="muted small">${d.total} ${d.total === 1 ? 'conversación' : 'conversaciones'}${d.total > results.length ? ` (se muestran ${results.length})` : ''}${d.status?.running ? ' · todavía se está armando el índice' : ''}${d.errors?.length ? ` · sin respuesta: ${esc(d.errors.join('; '))}` : ''}</p>` +
    (results.map((s, i) => {
      const where = s.machine ? s.machineName : d.host;
      const canOpen = !s.perm || s.perm === 'admin';
      const action = s.live ? `<button data-act="go" data-i="${i}" class="primary">↗ Ir</button>`
        : s.saved ? `<button data-act="saved" data-i="${i}" ${canOpen ? '' : 'disabled title="Necesitas permiso «administrar» en esa máquina"'}>▶ Abrir</button>`
        : `<button data-act="resume" data-i="${i}" ${canOpen ? '' : 'disabled title="Necesitas permiso «administrar» en esa máquina"'} title="Abre una terminal con claude --resume en su carpeta">▶ Retomar</button>`;
      return `<div class="se-item">
        <div class="se-head"><div class="min0"><b>${esc(s.title || 'Sin título')}</b>
          ${s.saved ? `<span class="badge">★ ${esc(s.saved.replace(/^[^:]*:/, ''))}</span>` : ''}
          ${s.live ? '<span class="badge live">● abierta</span>' : ''}
          ${many ? `<span class="badge machine ${s.machine ? 'remote' : ''}">💻 ${esc(where)}</span>` : ''}
          <div class="muted small mono">${esc(ctx.pretty(s.cwd))} · ${esc(when(s.last))} · ${s.hits} coincidencia${s.hits === 1 ? '' : 's'}</div></div>
          <div class="se-actions">${action}${s.saved ? `<button data-act="card" data-i="${i}">Ficha</button>` : ''}</div></div>
        ${s.matches.map(m => `<div class="se-match"><span class="se-kind ${esc(m.kind)}">${KIND[m.kind] || esc(m.kind)}</span> ${snip(m.snippet)}</div>`).join('')}
      </div>`;
    }).join('') || '<p class="muted">Nada encontrado.</p>');
}

async function act(a, s) {
  if (!s) return;
  if (a === 'go') { $('#dlg-search').close(); return ctx.goTo(s.live); }
  if (a === 'card') { $('#dlg-search').close(); return ctx.showSaved(s.saved); }
  if (a === 'saved') { $('#dlg-search').close(); return ctx.openSaved(s.saved); }
  if (a === 'resume') {
    // conversación no guardada: terminal nueva en su carpeta con claude --resume
    const base = (s.cwd.split('/').filter(Boolean).pop() || 'sesion').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 30);
    const body = { name: `${base}-${s.uuid.slice(0, 4)}`, cwd: s.cwd, command: `claude --resume ${s.uuid}`, machine: s.machine || undefined };
    const r = await fetch('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return ctx.toast(d.error || `HTTP ${r.status}`, true);
    $('#dlg-search').close();
    ctx.toast(`Retomando la conversación en «${body.name}»…`);
    ctx.goTo(s.machine ? `${s.machine}:${body.name}` : body.name);
  }
}
