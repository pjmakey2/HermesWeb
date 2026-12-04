// Borra los archivos adjuntos viejos (~/.cache/hermesweb/uploads/<sesión>/…): Claude ya los leyó
// cuando se los pasaste, y si no se limpian la carpeta crece sin límite.
//   HERMES_UPLOAD_DAYS  días que se conservan (por defecto 30; 0 = no borrar nunca)
import { readdir, stat, unlink, rmdir } from 'node:fs/promises';
import path from 'node:path';

export const UPLOAD_DAYS = Number(process.env.HERMES_UPLOAD_DAYS ?? 30);

export async function cleanUploads(dir, days = UPLOAD_DAYS) {
  const result = { removed: 0, bytes: 0 };
  if (!(days > 0)) return result;
  const limit = Date.now() - days * 864e5;
  let subdirs;
  try { subdirs = await readdir(dir, { withFileTypes: true }); } catch { return result; }
  for (const d of subdirs) {
    if (!d.isDirectory()) continue;
    const sub = path.join(dir, d.name);
    let entries; try { entries = await readdir(sub, { withFileTypes: true }); } catch { continue; }
    let left = entries.length;
    for (const e of entries) {
      if (!e.isFile()) continue;
      const f = path.join(sub, e.name);
      try {
        const st = await stat(f);
        if (st.mtimeMs >= limit) continue;
        await unlink(f);
        result.removed++; result.bytes += st.size; left--;
      } catch {}
    }
    if (!left) await rmdir(sub).catch(() => {});   // carpeta de una sesión que quedó vacía
  }
  return result;
}

export function startCleanup(dir, every = 6 * 3600_000) {
  const run = () => cleanUploads(dir).then(r => {
    if (r.removed) console.log(`[limpieza] ${r.removed} adjunto${r.removed > 1 ? 's' : ''} de más de ${UPLOAD_DAYS} días borrado${r.removed > 1 ? 's' : ''} (${(r.bytes / 1e6).toFixed(1)} MB)`);
  }).catch(e => console.warn('[limpieza]', e.message));
  setTimeout(run, 60_000).unref();          // un minuto después de arrancar
  setInterval(run, every).unref();
}
