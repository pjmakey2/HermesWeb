# P-07 · Máquinas administradas (y base de P-09 · equipos)

Estado: **etapas 1, 2 y 3 hechas** (F-25 a F-27) · sigue P-09 (equipos)

## Idea

Un HermesWeb **central** (el del Owner, p. ej. llm0) muestra, además de sus propias sesiones, las
sesiones **compartidas** de otras máquinas que administra: la laptop del Owner o, a futuro, las
máquinas de los desarrolladores. Desde una sola página se ven todas, se trabaja en ellas según el
permiso y llegan los avisos de todas.

Cada máquina sigue a cargo de lo suyo: ninguna toca el tmux ni los archivos de la otra. El
central **reenvía** (la lista de sesiones, la terminal, las acciones) al HermesWeb de la máquina
dueña de cada sesión, que es quien aplica los permisos.

```
   Navegador (una página, una contraseña)
            │
            ▼
   HermesWeb central (Owner) ── HTTPS por Tailscale, credencial por relación ──▶ HermesWeb administrado
   tmux propio                                                                    tmux propio, aplica
                                                                                  filtro y permisos
```

## Perfiles

| Perfil | Quién | Qué puede |
|--------|-------|-----------|
| **Owner** | Quien entra al HermesWeb central (en P-07, el usuario de esa instancia) | Agregar y quitar máquinas, decidir qué sesiones se comparten y con qué permiso, ver el registro de accesos |
| **Desarrollador** | El usuario de una máquina administrada | Trabaja en su HermesWeb como siempre. Ve que la máquina es administrada, qué se comparte y cuándo el Owner mira una sesión. No puede cambiar lo que decidió el Owner |

En P-09 el central tendrá varios usuarios con cuenta y rol (varios Owners, líderes que solo ven, etc.).

## Agregar una máquina

### Paso 0 — preparar la máquina (una vez, al instalar HermesWeb en ella)

```bash
scripts/deploy.sh --managed        # o, con HermesWeb ya instalado:  npm run managed -- enroll
```

Deja la máquina en **modo administrado** y genera una **clave de máquina** `HMK-XXXX-XXXX-XXXX-XXXX`:

- solo sirve para que un Owner **adopte** la máquina (no es el `api-token`, que da acceso total);
- es de **un solo uso** y vence a los **7 días**;
- se guarda solo su hash.

Hasta que un Owner la adopte, la máquina no comparte nada.

### Paso 1 — en el central: ⚙ Ajustes → Máquinas → + Agregar máquina

Dirección (`https://<máquina>.<tailnet>.ts.net`) + clave → **Probar conexión**: verifica HTTPS,
clave válida/no usada/no vencida y versión compatible, y muestra la ficha de la máquina (nombre,
sistema, versión, sesiones abiertas, carpetas de proyectos) para confirmar que es la correcta.

### Paso 2 — adopción (automática al confirmar)

- El central y la máquina intercambian una **credencial nueva, exclusiva de esa relación**; la clave
  `HMK-…` queda inválida.
- La máquina anota **quién es su Owner** (id y nombre del central) y desde ahí solo acepta a ese
  Owner. Nadie más puede adoptarla mientras no se libere.

### Paso 3 — permiso por defecto de la máquina

| Permiso | Qué permite |
|---------|-------------|
| **Ver** | Terminal en vivo, solo lectura |
| **Controlar** | Además: escribir, aprobar permisos de Claude, interrumpir, pegar |
| **Administrar** | Además: crear, renombrar y cerrar sesiones, abrir guardadas |

Se puede cambiar por sesión (p. ej. controlar ClienteX, solo ver Interno).

### Paso 4 — qué sesiones se comparten

Todas · solo las de ciertas carpetas (`~/projects/ClienteX`) · solo ciertos grupos de guardadas ·
ninguna por ahora (una por una).

**El filtro y el permiso se aplican en la máquina administrada**: lo no compartido nunca sale de
ella, y con "Ver" su servidor descarta lo que se escriba (tmux en modo solo lectura), aunque alguien
manipule la página del central.

### Paso 5 — avisos y nombre

Incluir sus sesiones en los avisos del Owner (terminó / pide permiso) y el nombre con que aparece en
la barra lateral.

## Después

En ⚙ Ajustes → Máquinas, por máquina: estado (conectada, última vez vista, versión), **editar**
permisos y filtro, **pausar** (deja de verla sin perder la configuración), **registro** de accesos y
**quitar** (revoca la credencial en la máquina administrada y la libera).

## Lo que ve el desarrollador

- Cartel: `🛡 Máquina administrada por <Owner> · comparte: ~/projects/ClienteX · permiso: controlar`
- En la sesión que el Owner está mirando: `👁 <Owner> está viendo esta sesión`
- El **registro de accesos** queda también en su máquina (quién, qué sesión, cuándo, si escribió).

## En la interfaz del central

- Barra lateral agrupada por máquina (`── Juan (dev-juan) ● controlar`); si la máquina está apagada,
  su grupo aparece desconectado y el resto sigue funcionando.
- Las sesiones remotas se identifican como `<máquina>:<sesión>` (los nombres locales no pueden tener
  `:`), así no chocan nombres iguales en máquinas distintas.
- Lanzador `Alt+J`, paneles y avisos funcionan con sesiones de todas las máquinas.
- Botones que el permiso no permite aparecen deshabilitados.

## Seguridad

- Credencial **por relación**, revocable por separado, guardada con permisos `600`; en la máquina
  administrada solo su hash. Nunca se muestra en la web.
- Solo HTTPS (salvo `localhost`, para pruebas) y dentro de Tailscale.
- Permisos y filtro se validan **en la máquina administrada** en cada pedido.
- Registro de accesos en ambos lados.

## Detalle técnico

**Máquina administrada** (`lib/managed.js`):
- `~/.config/hermesweb/managed.json` (600): clave de adopción (hash, vencimiento, usada) y Owner
  (id, nombre, hash de la credencial, permiso, filtro, fecha).
- `POST /api/managed/hello {key}` — ficha de la máquina (requiere clave válida).
- `POST /api/managed/adopt {key, owner, grant}` — adopta y devuelve la credencial.
- Con `Authorization: HermesOwner <credencial>`: `GET /api/managed/sessions` (filtradas),
  `PUT /api/managed/grant`, `DELETE /api/managed/owner` (liberar), acciones sobre sesiones y la
  terminal por WebSocket `/api/managed/ws`.
- Registro: `~/.local/share/hermesweb/access.log` (JSONL).

**Central** (`lib/machines.js`):
- `~/.config/hermesweb/machines.json` (600): máquinas (id, nombre, url, credencial, permiso, filtro,
  avisos, pausada).
- Un sondeo por máquina mantiene su lista de sesiones y su estado; `/api/sessions` la combina.
- `/api/sessions/<máquina>:<sesión>/…` y la terminal se reenvían a la máquina dueña.

## Etapas

| Etapa | Incluye |
|-------|---------|
| **1** ✅ | Clave de adopción y modo administrado · agregar/editar/pausar/quitar máquinas · lista combinada y terminal reenviada · permisos ver/controlar/administrar · filtro por carpetas · crear/renombrar/cerrar remotos · avisos · registro de accesos · cartel 🛡 e indicador 👁 |
| **2** ✅ | Lanzador y sesiones guardadas combinadas (F-26) · selector de máquina en "+ Nueva" (F-25) · permiso por carpeta (en lugar de por sesión: los nombres de sesión cambian, la carpeta no) · compartir por grupos · editar guardadas remotas (F-27) |
| **3** ✅ | Adjuntar, dictado, cambios (git), scroll del teléfono y uso/costo para sesiones remotas (F-27) |
| **P-09** | Varios usuarios y roles en el central · conexión saliente de las máquinas hacia el central (sin exponerlas) |

## Cómo está implementado el acceso del Owner (reglas)

Para no duplicar código, la máquina administrada deja que el Owner use **su misma API local**
(`/api/...`) pero solo a través de `/api/managed/local/…` y de una tabla de reglas
(`RULES` en `lib/managed.js`): cada ruta permitida tiene un permiso mínimo y lo que se comprueba
(que la sesión o la guardada esté compartida, o que la carpeta nueva lo esté). Lo que no está en la
tabla no se puede pedir. Cada pedido que cambia algo queda en el registro de accesos.

| Acción | Permiso mínimo |
|--------|----------------|
| Ver sesiones, guardadas, cambios (git), uso | ver |
| Escribir en la terminal, pegar, adjuntar, dictar, scroll, reseña e historia de guardadas | controlar |
| Crear/renombrar/cerrar sesiones, abrir/guardar/editar/fijar/archivar/eliminar guardadas | administrar |

El permiso que cuenta es el de la carpeta de la sesión si tiene uno propio, si no el de la máquina.
