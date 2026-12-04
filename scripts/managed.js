#!/usr/bin/env node
// Modo "máquina administrada" (P-07, docs/P-07-maquinas-administradas.md)
//
//   npm run managed -- enroll    genera la clave de adopción (un solo uso, vence en 7 días)
//   npm run managed -- status    muestra si la máquina está administrada y por quién
//   npm run managed -- release   deja de compartir: el Owner pierde el acceso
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
    if (s.owner) {
      console.log(`Administrada por ${s.owner.name} desde ${fmt(s.owner.adoptedAt)}`);
      console.log(`  Permiso:   ${managed.PERM_LABEL[s.owner.perm]}`);
      console.log(`  Comparte:  ${s.owner.folders ? s.owner.folders.join(', ') : 'todas las sesiones'}`);
    } else if (s.enroll) {
      console.log(s.enroll.expired ? 'No administrada. La clave de adopción venció: npm run managed -- enroll' : `No administrada. Hay una clave de adopción vigente hasta ${fmt(s.enroll.expires)}.`);
    } else console.log('No administrada. Para prepararla: npm run managed -- enroll');
  } else if (cmd === 'release') {
    const s = managed.status();
    if (!s.owner) { console.log('Esta máquina no está administrada.'); process.exit(0); }
    managed.release('cli');
    console.log(`Listo: ${s.owner.name} ya no tiene acceso a esta máquina.`);
  } else {
    console.error('Uso: npm run managed -- enroll | status | release');
    process.exit(2);
  }
} catch (e) {
  console.error('✗ ' + e.message);
  process.exit(1);
}
