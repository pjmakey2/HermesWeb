# HermesWeb — funcionalidades y hoja de ruta

Registro de **qué hace HermesWeb, desde qué versión y por qué**, y de lo que está propuesto.
Cada funcionalidad tiene un identificador (`F-NN`) que no cambia; las propuestas usan `P-NN` y, al
implementarse, pasan a la tabla de funcionalidades con su `F-NN` y la versión en que salieron.

**Cómo mantenerlo:** al terminar un cambio se agrega (o actualiza) su fila aquí en el mismo commit;
al hacer el release se completa la columna *Versión*. El detalle de uso de cada función está en el
[README](../README.md); aquí va el registro.

Estados: ✅ liberada · 🚧 hecha, sin liberar · 📋 propuesta · ❌ descartada

## Funcionalidades

| ID | Funcionalidad | Versión | Fecha | Estado | Dónde |
|----|---------------|---------|-------|--------|-------|
| F-01 | Web en tiempo real para sesiones de Claude Code en tmux (crear, ver, renombrar, cerrar) | v0.1.0 | 2026-11-23 | ✅ | `server.js`, `public/app.js` |
| F-02 | Docker: la web en contenedor, tmux y claude en el host (socket compartido); scripts de release y deploy | v0.1.0 | 2026-11-23 | ✅ | `Dockerfile`, `docker-compose.yml`, `scripts/` |
| F-03 | Sesiones guardadas: fichas, grupos, fijadas, reseña, retomar con `--resume` | v0.1.0 | 2026-11-23 | ✅ | `lib/saved.js`, `public/saved.js` |
| F-04 | Paneles: varias sesiones a la vez (1, 2, 3, 4 distribuciones) y redimensionables | v0.1.1 / v0.2.0 | 2026-11-23 | ✅ | `public/app.js` |
| F-05 | Barra de teclas para Claude (Esc, ⇧Tab, flechas, 1/2/3…) | v0.2.0 | 2026-11-23 | ✅ | `public/tools.js` |
| F-06 | Cambios (git diff) del directorio de la sesión | v0.2.0 | 2026-11-23 | ✅ | `lib/gitdiff.js` |
| F-07 | Uso y costo por sesión y por día | v0.2.0 | 2026-11-23 | ✅ | `lib/usage.js` |
| F-08 | Avisos al celular por ntfy o Telegram (terminó / pide permiso) | v0.2.0 | 2026-11-23 | ✅ | `lib/notify.js` |
| F-09 | PWA instalable (HTTPS con `tailscale serve`) y pantalla completa | v0.2.0 | 2026-11-23 | ✅ | `public/sw.js`, `scripts/tailscale-serve.sh` |
| F-10 | Respaldos diarios de la base de sesiones guardadas | v0.2.0 | 2026-11-23 | ✅ | `lib/backup.js` |
| F-11 | Vista para teléfono: panel lateral superpuesto, barra con íconos, una terminal | v0.2.1 | 2026-11-25 | ✅ | `public/style.css` |
| F-12 | Botón **↵ Salto**: salto de línea en el mensaje desde el teléfono | v0.2.2 | 2026-11-25 | ✅ | `public/tools.js` |
| F-13 | Scroll del historial de tmux en el teléfono: arrastrando el dedo sobre la terminal (con inercia) o con la barra (despacio = fino, rápido = más lejos; un toque = una pantalla) | v0.2.3 | 2026-11-25 | ✅ | `public/mscroll.js`, `server.js` |
| F-14 | Lanzador estilo rofi: `Alt+J` terminales abiertas, `Alt+Shift+J` guardadas | v0.3.0 | 2026-11-26 | ✅ | `public/launcher.js` |
| F-15 | Fuente de la terminal, zoom (`Alt+=`/`-`/`0`, Ctrl+rueda) y tamaño por defecto por equipo | v0.4.0 | 2026-11-30 | ✅ | `public/termfont.js` |
| F-16 | Adjuntar archivos (PDF, Word, Excel, audio, video, zip…): la ruta queda en el mensaje para Claude | v0.5.0 | 2026-12-04 | ✅ | `server.js`, `public/app.js` |
| F-17 | Deploy automático también en otras máquinas por SSH (`HERMES_DEPLOY_HOSTS`; laptop configurada el 2026-11-30) | v0.2.0 | 2026-11-23 | ✅ | `scripts/release.sh` |
| F-18 | Título de la barra superior: ruta del proyecto + ID de la sesión de Claude | v0.6.0 | 2026-12-04 | ✅ | `public/app.js`, `public/style.css` |
| F-19 | **Avisos push** del navegador: llegan al teléfono/laptop aunque HermesWeb esté cerrada, sin ntfy ni Telegram (ex P-01) | v0.6.0 | 2026-12-04 | ✅ | `lib/push.js`, `public/push.js`, `public/sw.js` |
| F-20 | **Dictado por voz** (🎤 / `Alt+M`): se transcribe en la máquina con faster-whisper y el texto queda en el mensaje, sin enviar (ex P-02) | v0.6.0 | 2026-12-04 | ✅ | `lib/dictate.js`, `lib/whisper_worker.py`, `public/dictate.js` |
| F-21 | Arranque de sesiones sin caracteres basura: el shell termina de iniciar (y hace sus preguntas, p. ej. dotenv) antes de correr `claude` (ex P-03) | v0.6.0 | 2026-12-04 | ✅ | `lib/launch.js` |
| F-22 | Limpieza automática de adjuntos de más de 30 días (`HERMES_UPLOAD_DAYS`) (ex P-04) | v0.6.0 | 2026-12-04 | ✅ | `lib/cleanup.js` |
| F-23 | Aviso de login de Claude por vencer: cartel arriba, aviso al celular una vez por día y fecha en Ajustes (ex P-05) | v0.6.0 | 2026-12-04 | ✅ | `lib/claudeauth.js`, `public/app.js` |
| F-24 | Costo del panel lateral correcto en sesiones largas o retomadas (ex P-06) | v0.6.0 | 2026-12-04 | ✅ | `lib/usage.js` |
| F-25 | **Máquinas administradas, etapa 1** (P-07): clave de adopción, agregar/editar/pausar/quitar máquinas, sesiones compartidas en la barra lateral, terminal reenviada, permisos ver/controlar/administrar, filtro por carpetas, avisos, registro de accesos, cartel 🛡 e indicador 👁 | v0.6.0 | 2026-12-04 | ✅ | `lib/managed.js`, `lib/machines.js`, `public/machines.js`, `scripts/managed.js` |
| F-26 | **Máquinas administradas, etapa 2 (guardadas)**: las sesiones guardadas de las máquinas aparecen en «Guardadas» con su máquina (💻), filtro por máquina, sección por máquina, ficha de solo lectura y «Abrir en <máquina>» (permiso administrar); también en `Alt+Shift+J` | — | 2026-12-04 | 🚧 | `lib/saved.js`, `lib/managed.js`, `lib/machines.js`, `public/saved.js` |
| F-27 | **Máquinas administradas, etapas 2 y 3 completas**: editar desde el Owner las guardadas de la máquina (fijar, editar, archivar, eliminar: administrar · reseña e historia: controlar), ★ Guardar una sesión remota, adjuntar archivos, cambios (git), scroll del teléfono y uso/costo de la máquina; permiso por carpeta (`carpeta : ver`) y compartir por grupos de guardadas | — | 2026-12-04 | 🚧 | `lib/managed.js` (reglas), `lib/machines.js`, `public/saved.js`, `public/machines.js` |
| F-28 | Corrección: la lista «Elige una sesión para este panel» de un panel vacío fallaba (v0.6.0) | — | 2026-12-04 | 🚧 | `public/app.js` |
| F-29 | **Buscar en el historial** (P-08, `Alt+Shift+H` o 🔍): todas las conversaciones de Claude (lo que escribiste, respuestas, comandos y archivos), de esta máquina y de las administradas; ir, abrir o retomar desde el resultado. Índice SQLite FTS5 incremental, sin acentos ni mayúsculas | — | 2026-12-04 | 🚧 | `lib/search.js`, `public/search.js` |
| F-30 | **Equipos, etapas 9.1–9.3** (P-09): usuarios con rol (Owner, Supervisor, Desarrollador), login por usuario, permisos por usuario y máquina (y carpetas), invitaciones de un solo uso, segundo factor (TOTP), registro general, avisos por usuario, tablero 👥 del equipo, varios Owners por máquina y el usuario real en el 👁 y el registro de la máquina | — | 2026-12-04 | 🚧 | `lib/users.js`, `lib/access.js`, `lib/managed.js`, `public/users.js`, `public/invite.html` |

## Propuestas (backlog)

| ID | Propuesta | Por qué | Prioridad | Estado |
|----|-----------|---------|-----------|--------|
| P-01 | Avisos push con la app cerrada | Los avisos del navegador solo llegaban con la página abierta | Alta | → F-19 |
| P-02 | Dictado por voz desde el teléfono | Escribir instrucciones largas en el teléfono es lento | Alta | → F-20 |
| P-03 | Esperar al shell antes de correr el comando | En carpetas con `.env` (InfraRkf) la pregunta de dotenv se comía el comando | Alta | → F-21 |
| P-04 | Limpieza automática de adjuntos viejos (p. ej. > 30 días) | `~/.cache/hermesweb/uploads` crece sin límite | Media | → F-22 |
| P-05 | Aviso de login de Claude por vencer | Enterarse antes de que las sesiones fallen (*"login expires in 1 day"*) | Media | → F-23 |
| P-06 | Corregir el costo del panel lateral en sesiones largas | El número no coincide con el real | Media | → F-24 |
| P-07 | **Máquinas administradas**: el Owner agrega máquinas (la laptop, las de los desarrolladores) con una clave de adopción y ve/controla sus sesiones compartidas desde un solo HermesWeb. Diseño: [P-07-maquinas-administradas.md](P-07-maquinas-administradas.md) | Ver todo desde una sola página; base para el equipo | Alta | → F-25, F-26, F-27 (completa) |
| P-08 | Búsqueda en el historial de todas las sesiones | Encontrar "¿en qué sesión hice X?" | Media | → F-29 |
| P-09 | **HermesWeb para equipos**: cuentas con rol (Owner, Supervisor, Desarrollador) en cualquier HermesWeb central, permisos por usuario y máquina, invitaciones, varios Owners por máquina, registro, tablero y segundo factor. Diseño: [P-09-equipos.md](P-09-equipos.md) | Supervisar y ayudar a los desarrolladores | Alta | 9.1–9.3 → F-30 · 9.4 📋 |

## Notas de decisiones

- **F-19 (push):** se usa Web Push estándar con claves VAPID propias (`~/.config/hermesweb/push.json`).
  El contenido va cifrado de punta a punta; el servicio push del navegador (Google para Chrome/Android)
  solo lo entrega. Cada equipo se activa en ⚙ Ajustes → Avisos. Convive con ntfy/Telegram (F-08).
- **F-20 (dictado):** se eligió transcribir **en la máquina** (faster-whisper, modelo `small`, CPU int8)
  y no con el reconocimiento de voz del navegador, para que el audio no salga a servicios externos y
  funcione igual en cualquier navegador. El audio se borra al transcribirlo. El modelo (~460 MB) se
  descarga una vez en `~/.cache/hermesweb/models`; en llm0 transcribe ~8 s de audio en ~2–3 s.
  Se desactiva con `HERMES_DICTATE=0`.
- **F-21 (arranque):** antes el comando se "tipeaba" con `send-keys` en un shell recién abierto. Ahora
  se pasa con `-c` a un shell interactivo de login (`zsh -l -i -c 'claude …; exec zsh -l'`), con
  `trap : INT` para que un Ctrl+C no cierre la sesión. Efecto visible: en carpetas con `.env`, dotenv
  pregunta al abrir y otra vez al salir de claude (cuando arranca el shell que queda).
- **F-29 (búsqueda):** el índice va en `~/.local/share/hermesweb/search.db` (aparte de la base de
  sesiones, para no inflar sus respaldos). No indexa la salida de las herramientas: es lo más pesado
  y casi nunca lo que se busca. En llm0: 2,7 GB de transcripts → índice de 90 MB en ~25 s; cada
  búsqueda tarda 10–70 ms.
- **F-30 (equipos):** la contraseña de siempre pasó a ser la del usuario `owner` (en el login, el
  usuario puede quedar vacío). Por defecto se niega: quien no es Owner solo puede las rutas listadas
  en `lib/access.js`, sobre lo que tiene asignado; las sesiones que no puede ver responden "no existe".
  La máquina administrada sigue siendo la última barrera. Ver `docs/P-09-equipos.md`.
- **F-22 (limpieza):** cada 6 horas se borran los adjuntos con más de `HERMES_UPLOAD_DAYS` días
  (por defecto 30) y las carpetas de sesión que quedan vacías. El audio del dictado no se guarda nunca.
- **F-23 (login):** Claude Code guarda en `~/.claude/.credentials.json` un token de acceso que se renueva
  solo y otro de renovación con fecha de vencimiento (`refreshTokenExpiresAt`); cuando ese vence hay
  que hacer `/login`. HermesWeb lee solo esa fecha y el tipo de suscripción, nunca los tokens.
- **F-24 (costo):** el panel tomaba el último registro `cost-state` dentro de los últimos 400 KB del
  transcript. Ese valor es solo el del proceso actual (vuelve a 0 al retomar con `--resume`), y en
  sesiones largas suele quedar más atrás, así que no se mostraba nada. Ahora usa el mismo cálculo
  incremental que la pestaña Uso, sumando cada tramo. Ejemplo real: esta sesión de HermesWeb no
  mostraba costo y ahora muestra $48.34. Sigue siendo el "equivalente en API" que calcula Claude
  Code, y se actualiza cuando Claude escribe esos registros (de a ratos).
