// P-08 · Búsqueda en el historial de todas las conversaciones de Claude Code de esta máquina.
// "¿En qué sesión hice X?": índice de texto completo (SQLite FTS5) de lo que escribiste, lo que
// respondió Claude, los comandos que corrió y los archivos que tocó. No indexa la salida de las
// herramientas (es lo más pesado y casi nunca es lo que se busca).
//
// El índice vive aparte (~/.local/share/hermesweb/search.db), se arma en segundo plano y se
// actualiza leyendo solo lo nuevo de cada transcript. Ignora mayúsculas y acentos.
import { DatabaseSync } from 'node:sqlite';
import { createReadStream, mkdirSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { index } from './transcripts.js';

const MAX_TEXT = 4000;
let db, DB_FILE;
let state = { running: false, files: 0, done: 0, lastRun: 0, error: '' };

export function init({ dataDir }) {
  DB_FILE = path.join(dataDir, 'search.db');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  db = new DatabaseSync(DB_FILE);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, uuid TEXT NOT NULL, offset INTEGER NOT NULL, size INTEGER NOT NULL, mtime REAL NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS msgs USING fts5(body, uuid UNINDEXED, ts UNINDEXED, kind UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');`);
  setTimeout(() => refresh().catch(() => {}), 5000).unref();
  setInterval(() => refresh().catch(() => {}), 60_000).unref();
}

const clip = s => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s);
const text = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter(b => b?.type === 'text').map(b => b.text).join('\n') : '');

// lo que vale la pena encontrar de cada registro: [kind, texto]
function extract(rec) {
  if (rec.isSidechain || rec.isMeta) return [];
  if (rec.type === 'user') {
    const t = text(rec.message?.content).trim();
    if (!t || t.startsWith('<') || t.startsWith('Caveat:')) return [];
    return [['tú', t]];
  }
  if (rec.type !== 'assistant' || !Array.isArray(rec.message?.content)) return [];
  const out = [];
  for (const b of rec.message.content) {
    if (b?.type === 'text' && b.text?.trim()) out.push(['claude', b.text.trim()]);
    else if (b?.type === 'tool_use') {
      const i = b.input || {};
      if (i.command) out.push(['comando', String(i.command)]);
      else if (i.file_path) out.push(['archivo', `${b.name} ${i.file_path}`]);
      else if (i.pattern) out.push(['comando', `${b.name} ${i.pattern}`]);
    }
  }
  return out;
}

async function indexFile(file, uuid, st, row) {
  let offset = row && st.size >= row.offset ? row.offset : 0;
  if (offset === 0 && row) db.prepare('DELETE FROM msgs WHERE uuid = ?').run(uuid);   // archivo reescrito
  const rl = createInterface({ input: createReadStream(file, { start: offset, end: st.size - 1 }), crlfDelay: Infinity });
  const ins = db.prepare('INSERT INTO msgs (body, uuid, ts, kind) VALUES (?, ?, ?, ?)');
  let consumed = offset, lastLen = 0, batch = [];
  const flush = () => {
    if (!batch.length) return;
    db.exec('BEGIN');
    try { for (const b of batch) ins.run(...b); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    batch = [];
  };
  for await (const line of rl) {
    lastLen = Buffer.byteLength(line);
    consumed += lastLen + 1;
    if (!line.includes('"user"') && !line.includes('"assistant"')) continue;
    let rec; try { rec = JSON.parse(line); } catch { continue; }
    for (const [kind, t] of extract(rec)) batch.push([clip(t), uuid, rec.timestamp || '', kind]);
    if (batch.length >= 500) flush();
  }
  flush();
  // la última línea sin "\n" puede estar a medio escribir: se relee la próxima vez
  const end = consumed > st.size ? consumed - lastLen - 1 : consumed;
  db.prepare('INSERT OR REPLACE INTO files (path, uuid, offset, size, mtime) VALUES (?, ?, ?, ?, ?)').run(file, uuid, end, st.size, st.mtimeMs);
}

export async function refresh() {
  if (!db || state.running) return;
  state.running = true; state.error = '';
  try {
    const list = [...index()];
    state.files = list.length; state.done = 0;
    const known = new Map(db.prepare('SELECT * FROM files').all().map(r => [r.path, r]));
    for (const [uuid, file] of list) {
      let st; try { st = statSync(file); } catch { state.done++; continue; }
      const row = known.get(file);
      if (!row || row.size !== st.size || row.mtime !== st.mtimeMs) {
        try { await indexFile(file, uuid, st, row); } catch (e) { state.error = e.message; }
      }
      state.done++;
    }
    // conversaciones borradas
    const alive = new Set(list.map(([, f]) => f));
    for (const r of known.values()) if (!alive.has(r.path)) {
      db.prepare('DELETE FROM msgs WHERE uuid = ?').run(r.uuid);
      db.prepare('DELETE FROM files WHERE path = ?').run(r.path);
    }
  } finally { state.running = false; state.lastRun = Date.now(); }
}

export const status = () => ({ ...state, indexed: db ? db.prepare('SELECT COUNT(*) n FROM files').get().n : 0 });

// Términos → consulta FTS5: todas las palabras (como prefijo), o una frase exacta entre comillas
function toFts(q) {
  const phrases = [];
  q = String(q || '').replace(/"([^"]+)"/g, (_, p) => { phrases.push(p); return ' '; });
  const words = q.split(/\s+/).map(w => w.replace(/["*():^{}[\]]/g, '')).filter(w => w.length >= 2);
  const parts = [...phrases.map(p => `"${p.replace(/"/g, '')}"`), ...words.map(w => `"${w}"*`)];
  return parts.join(' AND ');
}

// Resultados agrupados por conversación: los mejores fragmentos de cada una
export function search(q, { limit = 40, perSession = 3 } = {}) {
  const fts = toFts(q);
  if (!db || !fts) return { sessions: [], total: 0 };
  let rows;
  try {
    rows = db.prepare(`SELECT uuid, ts, kind, snippet(msgs, 0, '\u0001', '\u0002', '…', 14) AS snip, bm25(msgs) AS rank
                       FROM msgs WHERE msgs MATCH ? ORDER BY rank LIMIT 2000`).all(fts);
  } catch (e) { throw Object.assign(new Error('Búsqueda inválida'), { status: 400 }); }
  const by = new Map();
  for (const r of rows) {
    let s = by.get(r.uuid);
    if (!s) by.set(r.uuid, (s = { uuid: r.uuid, hits: 0, best: r.rank, last: '', matches: [] }));
    s.hits++;
    if (r.ts > s.last) s.last = r.ts;
    if (s.matches.length < perSession) s.matches.push({ ts: r.ts, kind: r.kind, snippet: r.snip });
  }
  const sessions = [...by.values()].sort((a, b) => a.best - b.best || (b.last > a.last ? 1 : -1)).slice(0, limit);
  return { sessions, total: by.size };
}
