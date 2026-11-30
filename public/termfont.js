// Fuente y tamaño de las terminales, guardados por equipo (el teléfono y la laptop pueden tener los suyos).
// Las fuentes de la lista se sirven desde HermesWeb (paquetes @fontsource), así están también en el teléfono.
// Zoom: Alt+= / Alt+- / Alt+0 (vuelve al tamaño por defecto elegido en Ajustes), o Ctrl+rueda sobre la terminal.
const KEY = 'hermes.font';
export const FONTS = [
  { id: 'jetbrains', name: 'JetBrains Mono', pkg: 'jetbrains-mono' },
  { id: 'fira', name: 'Fira Code', pkg: 'fira-code' },
  { id: 'source', name: 'Source Code Pro', pkg: 'source-code-pro' },
  { id: 'plex', name: 'IBM Plex Mono', pkg: 'ibm-plex-mono' },
  { id: 'ubuntu', name: 'Ubuntu Mono', pkg: 'ubuntu-mono' },
  { id: 'system', name: 'Monoespaciada del sistema' },
  { id: 'custom', name: 'Otra instalada en este equipo…' },
];
export const MIN = 8, MAX = 32, DEFAULT_SIZE = 14;
const FALLBACK = 'ui-monospace, "DejaVu Sans Mono", Menlo, Consolas, monospace';

let prefs = { font: 'jetbrains', custom: '', size: DEFAULT_SIZE, base: DEFAULT_SIZE };   // base = tamaño por defecto
try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch {}
prefs.size = prefs.base;   // al abrir se arranca en el tamaño por defecto; el zoom es momentáneo
let ctx = { terms: () => [], refit: () => {}, toast: () => {} };

export const get = () => ({ ...prefs });
export const clamp = n => Math.max(MIN, Math.min(MAX, Math.round(Number(n)) || DEFAULT_SIZE));
const fontOf = id => FONTS.find(f => f.id === id) || FONTS[0];

export function family(p = prefs) {
  const f = fontOf(p.font);
  if (f.id === 'system') return FALLBACK;
  if (f.id === 'custom') return p.custom ? `"${p.custom.replace(/"/g, '')}", ${FALLBACK}` : FALLBACK;
  return `"${f.name}", ${FALLBACK}`;
}

const linked = new Set();
async function ensureLoaded(p = prefs) {
  const f = fontOf(p.font);
  if (f.pkg && !linked.has(f.pkg)) {
    linked.add(f.pkg);
    for (const w of ['400', '700']) {
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = `/vendor/fonts/${f.pkg}/${w}.css`;
      const done = new Promise(r => { l.onload = l.onerror = r; });
      document.head.appendChild(l);
      await done;
    }
  }
  const name = f.pkg ? f.name : f.id === 'custom' ? p.custom : '';
  // xterm mide el ancho de las letras al aplicar la fuente: tiene que estar cargada antes
  if (name) await Promise.all(['400', '700'].map(w => document.fonts.load(`${w} ${p.size}px "${name}"`).catch(() => {})));
}

// ¿La fuente "custom" existe en este equipo? (compara el ancho contra la de respaldo)
export function installed(name) {
  if (!name) return false;
  const c = document.createElement('canvas').getContext('2d'), s = 'mmmmmmmmmmlli10OO';
  return ['monospace', 'serif'].some(base => {
    c.font = `40px ${base}`; const a = c.measureText(s).width;
    c.font = `40px "${name}", ${base}`; return c.measureText(s).width !== a;
  });
}

export const options = () => ({ fontFamily: family(), fontSize: prefs.size });

export async function set(change) {
  prefs = { ...prefs, ...change };
  prefs.size = clamp(prefs.size);
  prefs.base = clamp(prefs.base);
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch {}
  await ensureLoaded();
  for (const t of ctx.terms()) { t.term.options.fontFamily = family(); t.term.options.fontSize = prefs.size; }
  ctx.refit();
  document.dispatchEvent(new CustomEvent('hermes:font', { detail: get() }));
}

export function zoom(delta) {
  const size = clamp(delta === 0 ? prefs.base : prefs.size + delta);
  set({ size });
  ctx.toast(`Tamaño de la terminal: ${size}px${size === prefs.base ? ' (por defecto)' : ''}`, false, 1200);
}

export async function init(c) {
  ctx = c;
  await ensureLoaded();
}
