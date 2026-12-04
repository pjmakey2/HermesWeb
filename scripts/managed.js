#!/usr/bin/env node
// Modo "máquina administrada" (P-07, docs/P-07-maquinas-administradas.md)
//
//   npm run managed -- enroll    genera la clave de adopción (un solo uso, vence en 7 días)
//   npm run managed -- status    muestra si la máquina está administrada y por quién
//   npm run managed -- release [Owner]   deja de compartir con ese Owner (o con todos)
//
// Con Docker (lo hace scripts/deploy.sh --managed):  docker exec hermesweb node scripts/managed.js enroll
import { homedir, hostname } from 'node:os';
import path from 'node:path';
import * as managed from '../lib/managed.js';

const CONFIG_DIR = process.env.HERMES_CONFIG_DIR || path.join(homedir(), '.config', 'hermesweb');
const DATA_DIR = process.env.HERMES_DATA_DIR || path.join(homedir(), '.local', 'share', 'hermesweb');
managed.configure({ configDir: CONFIG_DIR, dataDir: DATA_DIR });

const name = process.env.HERMES_HOST_LABEL || hostname();
const url = (process.env.HERMES_PUBLIC_URL || '').replace(/\/$/, '');
const fmt = ms => new Date(ms).toLocaleString();
const cmd = process.argv[2] || 'status';

try {
  if (cmd === 'enroll') {
    const { key, expires } = managed.enroll();
    console.log(`
Máquina lista para ser administrada.
  Nombre:     ${name}
  Dirección:  ${url || '(no configurada: la URL https con la que se entra a este HermesWeb, p. ej. https://<máquina>.<tailnet>.ts.net)'}
  Clave:      ${key}      (un solo uso, vence ${fmt(expires)})

En el HermesWeb del Owner: ⚙ Ajustes → Máquinas → + Agregar máquina, con la dirección y la clave.
`);
  } else if (cmd === 'status') {
    const s = managed.status();
    for (const o of s.owners) {
      console.log(`Administrada por ${o.name} desde ${fmt(o.adoptedAt)}`);
      console.log(`  Permiso:   ${managed.PERM_LABEL[o.perm]}`);
      console.log(`  Comparte:  ${o.folders ? [...o.folders, ...o.groups.map(g => 'grupo ' + g)].join(', ') || 'nada' : 'todas las sesiones'}`);
    }
    if (s.owners.length) { if (s.enroll && !s.enroll.expired) console.log(`Hay una clave de adopción vigente (para sumar otro Owner) hasta ${fmt(s.enroll.expires)}.`); }
    else if (s.enroll) {
      console.log(s.enroll.expired ? 'No administrada. La clave de adopción venció: npm run managed -- enroll' : `No administrada. Hay una clave de adopción vigente hasta ${fmt(s.enroll.expires)}.`);
    } else console.log('No administrada. Para prepararla: npm run managed -- enroll');
  } else if (cmd === 'release') {
    const s = managed.status();
    if (!s.owners.length) { console.log('Esta máquina no está administrada.'); process.exit(0); }
    const gone = managed.release('cli', process.argv[3] || null);
    console.log(`Listo: ${gone.join(', ')} ya no ${gone.length > 1 ? 'tienen' : 'tiene'} acceso a esta máquina.`);
  } else {
    console.error('Uso: npm run managed -- enroll | status | release [Owner]');
    process.exit(2);
  }
} catch (e) {
  console.error('✗ ' + e.message);
  process.exit(1);
}
