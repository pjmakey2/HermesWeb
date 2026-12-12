# HermesWeb

Panel web en tiempo real para tus sesiones de Claude Code (o cualquier comando de consola).
Cada sesión es una terminal real (pty + xterm.js) respaldada por **tmux**, así que:

- las sesiones siguen vivas aunque cierres el navegador o reinicies el servidor web,
- puedes abrir la misma sesión desde el navegador **y** desde una terminal a la vez.

Registro de funcionalidades por versión y propuestas: [docs/FUNCIONALIDADES.md](docs/FUNCIONALIDADES.md).

## Uso

### Con Docker (recomendado)

```bash
scripts/deploy.sh            # último release: construye la imagen, pide la contraseña la 1.ª vez y levanta
```

El contenedor corre **solo la web**; el servidor tmux y las sesiones de claude corren en el **host**
(servicio de usuario `hermes-tmux`, socket `~/.local/state/hermesweb/tmux.sock`). Así claude sigue
usando tus proyectos, herramientas y `~/.claude`, y las sesiones sobreviven a reinicios o
actualizaciones del contenedor. El contenedor usa tu uid y ve tu `$HOME` en la misma ruta
(solo lectura, salvo las carpetas de HermesWeb).

- Configuración en `~/.config/hermesweb/deploy.env` (`HERMES_BIND`, `HERMES_PORT`, `HERMES_HOST_LABEL`).
- Para que el tmux del host arranque al prender la máquina sin iniciar sesión: `loginctl enable-linger $USER`.
- Estado: `scripts/deploy.sh --status` · logs: `docker logs -f hermesweb` · volver atrás: `scripts/deploy.sh v0.1.0`.
- Cambiar la contraseña: `docker exec -it hermesweb node set-password.js`.

### Sin Docker

```bash
npm install
npm run set-password   # la primera vez (y para cambiarla)
npm start
```

Abre `http://127.0.0.1:7681` e ingresa la contraseña. La sesión del navegador dura 30 días
(`HERMES_SESSION_DAYS`). Cambiar la contraseña cierra todas las sesiones web abiertas
(no hace falta reiniciar el servidor).

### Desde una terminal: `hcw`
`bin/hcw` (enlazado en `~/.local/bin/hcw`) abre Claude en tu terminal como siempre, pero dentro
del tmux de HermesWeb, así la sesión también aparece en la web.

```bash
hcw                    # = claude, sesión nombrada según la carpeta
hcw -c                 # cualquier argumento de claude: -c, --resume, --model ...
hcw -n api --resume    # nombre explícito
hcw ls                 # listar sesiones
hcw a [nombre]         # engancharse a una existente (sin nombre: menú)
```
- Cerrar la ventana de la terminal **no** mata a Claude: retomala con `hcw a` o desde la web.
- Para soltar la terminal sin cerrar: `Ctrl+]` y luego `d` (el prefijo de tmux es `Ctrl+]`
  porque Claude usa `Ctrl+B`).
- Al salir de Claude (`/exit`) la sesión termina y desaparece del panel.

Las sesiones usan un servidor tmux propio (socket `~/.local/state/hermesweb/tmux.sock`); no se mezclan con tu tmux normal.

### Sesiones guardadas (pestaña «Guardadas» o `Alt+G`)
Catálogo de sesiones de Claude con nombre, título, carpeta, grupo, **reseña** e **historia**
(reemplaza a la sección de sesiones de ManagWorkDashboard).

- **+ Nueva**: el ID de la conversación (UUID) **se genera en el formulario**. El primer «Abrir»
  crea la conversación con `claude --session-id <uuid>` y los siguientes la retoman con
  `claude --resume <uuid>`; no hay que copiar IDs a mano. «Lanzador» = conversación nueva en cada
  apertura (con un prompt inicial). Se pueden agregar argumentos extra (`--model opus`).
- **▶ Abrir** lanza la sesión en una terminal de HermesWeb (tmux) en el directorio correcto
  —para `--resume` se usa el directorio donde nació la conversación, que es el único desde el que
  Claude la encuentra— y la muestra en el panel enfocado. Si ya está abierta, solo la enfoca.
- Estado de cada sesión: **● abierta** (corre ahora en una terminal), **sin iniciar** (su ID todavía
  no tiene conversación en esta máquina), **lanzador**. La actividad sale del transcript.
- **Descubrir**: conversaciones de `~/.claude/projects` que todavía no guardaste (título, carpeta,
  tamaño, costo); «Guardar» precarga el formulario.
- **★ Guardar** en la barra de terminales: guarda la terminal enfocada. Las conversaciones nuevas
  abiertas desde la web o con `hcw` reciben su UUID al nacer, así que se pueden guardar en cualquier
  momento (las abiertas con `-c`/`--continue` no, porque no se sabe cuál retoman).
- Ficha: reseña e historia en markdown, editables; fijar (★ arriba), archivar, copiar comando.
- Buscar (`/`) en nombre, título, carpeta, reseña e historia. Orden por grupo, actividad o nombre.

Desde la terminal o desde la propia sesión de Claude (la skill `/session-log` usa esto):
```bash
hcw saved [filtro] [-a]          # listar guardadas
hcw o <nombre>                   # abrir/retomar y engancharse
hcw show <nombre>                # reseña + historia
hcw register --name N --title T --group G   # guardar la sesión actual ($CLAUDE_CODE_SESSION_ID)
hcw summary <<'EOF' … EOF        # reseña de la sesión actual
hcw log -t "Título" -k decisión <<'EOF' … EOF   # entrada de historia
```
El CLI se autentica con `~/.config/hermesweb/api-token` (se crea al arrancar el servidor).
Datos en `~/.local/share/hermesweb/hermes.db` (SQLite). Importar desde ManagWorkDashboard
(solo lee su base; se puede repetir, no duplica): `npm run import-mwd`.

### Adjuntar archivos
Botón **📎 Adjuntar** (varios a la vez), `Ctrl+V` con una imagen o archivos en el portapapeles
(p. ej. captura con `Win+Shift+S`) o arrastrar archivos sobre la terminal. Se guardan en
`~/.cache/hermesweb/uploads/<sesión>/` y sus rutas quedan escritas en el mensaje para Claude, sin
enviar: las imágenes las adjunta como `[Image #N]`; del resto ve la ruta y le dices qué hacer
("resume este PDF", "transcribe el audio"…). Imágenes, PDF, Word/Excel/PowerPoint, texto, audio
(mp3, ogg, opus, wav, m4a…), video y comprimidos; máx 100 MB c/u (`HERMES_MAX_UPLOAD_MB`).

### Buscar en el historial (`Alt+Shift+H` o 🔍)
"¿En qué sesión hice…?": busca en todas las conversaciones de Claude de esta máquina (y de las
administradas): lo que escribiste, lo que respondió, los comandos que corrió y los archivos que
tocó. Palabras sueltas (deben aparecer todas) o una "frase exacta"; sin importar acentos ni
mayúsculas. Desde cada resultado: ↗ Ir (si está abierta), ▶ Abrir (si está guardada) o ▶ Retomar
(abre una terminal con `claude --resume` en su carpeta).

### Equipos: varios usuarios
⚙ Ajustes → **Usuarios → + Invitar**: usuario, nombre, rol (Supervisor, Desarrollador u Owner) y
qué puede ver y hacer en cada máquina (ver / controlar / administrar, y opcionalmente solo algunas
carpetas). Se genera un enlace de un solo uso (48 h) con el que la persona elige su contraseña.
Cada uno entra con su usuario (el Owner puede dejarlo vacío) y ve solo lo suyo; en **Mi cuenta**
cambia su contraseña y activa el **segundo factor** (app de autenticación). El botón **👥 Equipo**
muestra las máquinas, las sesiones por estado, el costo y quién está conectado; **Registro** guarda
quién hizo qué. Diseño: [docs/P-09-equipos.md](docs/P-09-equipos.md).

### Login de Claude por vencer
Cuando faltan 3 días o menos para que venza el login de Claude Code en la máquina, aparece un cartel
arriba y llega un aviso al celular (una vez por día): ejecuta `/login` en cualquier sesión. La
fecha también se ve en ⚙ Ajustes. HermesWeb solo lee la fecha de `~/.claude/.credentials.json`.

### Dictado por voz (`🎤` o `Alt+M`)
Toca 🎤, habla, y vuelve a tocarlo (o `Alt+M`); `Esc` descarta. El audio se transcribe **en esta
máquina** con faster-whisper (no sale a servicios externos) y el texto queda en el mensaje de
Claude, sin enviar, para que lo revises y des Enter. El micrófono necesita HTTPS (o localhost).
La imagen Docker ya lo trae; el modelo (~460 MB) se descarga la primera vez en
`~/.cache/hermesweb/models`. Sin Docker: un venv con `pip install -r lib/whisper-requirements.txt`
y `HERMES_WHISPER_PYTHON=<venv>/bin/python`.

### Paneles (ver varias sesiones a la vez)
Los botones de distribución (arriba a la derecha) reparten la pantalla: una sesión, dos apiladas,
dos lado a lado, tres (dos arriba y una abajo a todo el ancho) o grilla 2×2. Cada panel tiene su barra con nombre, carpeta y
tamaño; el panel enfocado se resalta y es el que reciben las acciones de la barra superior
(imágenes, renombrar, cerrar). Al elegir una sesión en la barra lateral, va al panel enfocado
(si ya está visible en otro panel, solo se enfoca). La × de un panel lo vacía sin cerrar la sesión.
La distribución se recuerda entre visitas. Arrastrando el borde entre paneles se cambia su tamaño
(doble clic en el borde: mitad y mitad); las proporciones también se recuerdan.

### Barra de teclas para Claude (`⌨` o `Alt+Shift+K`)
Botones para lo que en una tablet cuesta teclear: `Esc` (interrumpir), `⇧Tab` (cambiar de modo),
flechas, `Enter`, `/compact` y `Ctrl+C`, enviados a la sesión del panel enfocado. Cuando esa sesión
**pide permiso**, la barra aparece sola (aunque esté oculta) con las respuestas **1 / 2 / 3** resaltadas.

### Cambios (`± Cambios` o `Alt+Shift+D`)
Muestra qué cambió en el repositorio git del directorio de la sesión: rama, archivos modificados y
nuevos con sus líneas `+/−`, el diff coloreado por archivo y los últimos commits. Solo lectura.

### Uso y costo (`$ Uso`, abajo a la izquierda)
Costo y tokens de Claude Code de hoy, 7 y 30 días, un gráfico por día y las sesiones que más
consumieron. Se lee de los transcripts de `~/.claude/projects` (incremental; la primera vez tarda
unos segundos). El costo es el que calcula Claude Code (equivalente en precios de API: con
suscripción no es lo que pagas) y se actualiza de a ratos; los tokens son exactos. Cada sesión
abierta muestra también su costo en la barra lateral.

### App y pantalla completa (`⚙ Ajustes`)
- **Instalar como app** (PWA): ventana propia, sin barra del navegador. Requiere HTTPS o localhost.
- **Pantalla completa** (`⛶` o `Alt+Shift+F`): usa *Keyboard Lock*, así `Ctrl+W`, `Ctrl+T`, `Ctrl+N`…
  llegan a la terminal en vez de cerrar o abrir pestañas. Para salir: mantener `Esc`.

### Avisos al celular
Cuando una sesión **termina** de trabajar (tras ≥20 s) o **pide permiso**, y ninguna pestaña de
HermesWeb la está mostrando hace más de un minuto, el servidor manda un aviso.

**Push (recomendado, sin configurar nada):** en cada equipo donde los quieras (teléfono, laptop),
**⚙ Ajustes → Avisos → 🔔 Activar avisos en este equipo**. Llegan aunque HermesWeb esté cerrada;
tocar el aviso abre esa sesión. Necesita HTTPS (o localhost). Las suscripciones y las claves
quedan en `~/.config/hermesweb/push.json`.

**ntfy o Telegram (opcional):** en `~/.config/hermesweb/deploy.env` y volver a desplegar:

```bash
HERMES_NTFY_URL=https://ntfy.sh/<un-tópico-largo-y-secreto>   # app ntfy en el celular, suscrita a ese tópico
# o Telegram:
HERMES_TELEGRAM_TOKEN=<token del bot>
HERMES_TELEGRAM_CHAT=<tu chat id>
HERMES_PUBLIC_URL=https://<máquina>.<tailnet>.ts.net          # para que el aviso abra la sesión
```

En **⚙ Ajustes → Enviar prueba** se comprueba. El tópico de ntfy.sh es público para quien lo
conozca: usa un nombre largo y aleatorio (o tu propio servidor ntfy con `HERMES_NTFY_TOKEN`).

### Varias máquinas: máquinas administradas
Un HermesWeb (el del **Owner**) puede mostrar y manejar las sesiones **compartidas** de otras
máquinas: tu laptop o, a futuro, las de los desarrolladores. Diseño completo:
[docs/P-07-maquinas-administradas.md](docs/P-07-maquinas-administradas.md).

1. En la otra máquina, con su `HERMES_PUBLIC_URL` (https por Tailscale) en `deploy.env`:
   `scripts/deploy.sh --managed` → muestra su dirección y una clave `HMK-…` (un solo uso, 7 días).
2. En el tuyo: **⚙ Ajustes → Máquinas → + Agregar máquina**: dirección + clave → *Probar conexión* →
   permiso (**ver** / **controlar** / **administrar**), qué sesiones se comparten (todas o por
   carpetas) y si quieres sus avisos.
3. Sus sesiones aparecen en tu barra lateral bajo el nombre de la máquina.

El permiso y el filtro los aplica la máquina administrada: lo no compartido nunca sale de ella. Allí
se ve el cartel `🛡 Máquina administrada por …`, un `👁` en la sesión que estás mirando, y queda un
registro de accesos (también visible desde *Editar → Registro de accesos*). Para dejar de compartir
desde esa máquina: `scripts/deploy.sh --managed-release`.

Todo funciona también con las sesiones de la otra máquina, según el permiso: terminal, adjuntar,
dictar, cambios (git), uso/costo (selector en `$ Uso`), y sus **sesiones guardadas** (marcadas con
💻 y con filtro por máquina en «Guardadas»): abrirlas, editarlas, reseña e historia. Los cambios se
guardan en esa máquina. Se puede dar otro permiso a una carpeta (`~/projects/Interno : ver`) y
compartir por grupos de guardadas.

Con `HERMES_PEERS="hp=https://hp.<tailnet>.ts.net"` siguen apareciendo, además, enlaces simples a otras máquinas.

### Respaldos
La base de sesiones guardadas se respalda sola una vez al día en `~/.local/share/hermesweb/backups/`
(se guardan los últimos 14, `HERMES_BACKUP_KEEP`). También desde **⚙ Ajustes → Respaldar ahora**.
Para restaurar: detener HermesWeb y copiar el respaldo sobre `hermes.db`.

### Atajos
En la web: botón **⌨ Atajos** (abajo a la izquierda), `Alt+H`, o `?` fuera de una terminal.

| Atajo | Acción |
|---|---|
| `Alt+1…9` | mostrar esa sesión en el panel enfocado |
| `Alt+N` | nueva sesión (en «Guardadas»: nueva sesión guardada) |
| `Alt+G` | alternar Terminales / Guardadas |
| `Alt+Shift+H` | buscar en el historial de todas las conversaciones |
| `Alt+M` | dictar por voz (otra vez termina, `Esc` descarta) |
| `Alt+S` | contraer / mostrar la barra lateral |
| `Alt+Shift+1…5` | distribución: una · dos apiladas · dos lado a lado · tres (2 arriba + 1 abajo) · 2×2 |
| `Alt+Shift+flechas` | mover el foco al panel de al lado |
| `Alt+Z` (o doble clic en la barra del panel) | maximizar / restaurar el panel enfocado |
| `Alt+Shift+D` | cambios (git) de la sesión |
| `Alt+Shift+K` | barra de teclas para Claude |
| `Alt+Shift+F` | pantalla completa (los atajos del navegador van a la terminal) |
| Dedo sobre la terminal, o la barra de la derecha (teléfono) | scroll por el historial; un toque en la barra mueve una pantalla, ⤓ vuelve al final |
| Rueda del mouse | scroll por el historial (modo copia de tmux; `q` para salir) |
| `Shift+arrastrar`, `Ctrl+Shift+C` | seleccionar y copiar texto |

### Estados en la barra lateral
| Punto | Estado |
|---|---|
| amarillo pulsando | Claude trabajando (`esc to interrupt` en pantalla) |
| naranja pulsando | Claude pide permiso o una elección |
| verde | esperando tu mensaje |
| gris | solo shell (Claude terminó) |
| `●` junto al nombre | hubo actividad que no viste |

Hay notificaciones del navegador cuando una sesión termina de trabajar o pide permiso estando en otra pestaña
(se piden al primer clic).

## Configuración (variables de entorno)
| Variable | Default | |
|---|---|---|
| `PORT` | `7681` | |
| `HOST` | `127.0.0.1` | Usa la IP de Tailscale/VPN para acceder desde otros equipos. No lo expongas a internet. |
| `HERMES_SESSION_DAYS` | `30` | Duración de la sesión web |
| `HERMES_CONFIG_DIR` | `~/.config/hermesweb` | Dónde se guarda `auth.json` |
| `HERMES_TMUX_SOCKET` | `~/.local/state/hermesweb/tmux.sock` | Ruta del socket tmux (compartido entre host y contenedor) |
| `HERMES_HOST_LABEL` | hostname | Nombre de la máquina que muestra el panel |
| `HERMES_DATA_DIR` | `~/.local/share/hermesweb` | Base de datos de sesiones guardadas |
| `HERMES_UPLOAD_DIR` | `~/.cache/hermesweb/uploads` | Dónde se guardan los archivos adjuntos |
| `HERMES_MAX_UPLOAD_MB` | `100` | Tamaño máximo de cada adjunto |
| `HERMES_UPLOAD_DAYS` | `30` | Los adjuntos más viejos se borran solos (`0` = nunca) |
| `HERMES_LOGIN_WARN_DAYS` | `3` | Avisar cuando falten estos días para que venza el login de Claude Code |
| `HERMES_DICTATE` | `1` | `0` desactiva el dictado por voz |
| `HERMES_WHISPER_MODEL` | `small` | Modelo del dictado: `tiny`, `base`, `small`, `medium`, `large-v3-turbo`… |
| `HERMES_WHISPER_LANG` | `es` | Idioma del dictado (vacío = detectarlo) |
| `HERMES_WHISPER_PYTHON` | `/opt/whisper/bin/python` | Python con faster-whisper (sin Docker) |
| `HERMES_PUBLIC_URL` | — | URL con la que entras (la abren los avisos al celular) |
| `HERMES_PEERS` | — | Enlaces a otras máquinas: `nombre=url,nombre=url` |
| `HERMES_OWNER_NAME` | `usuario (máquina)` | Cómo te ven las máquinas que administras |
| `HERMES_NTFY_URL`, `HERMES_NTFY_TOKEN` | — | Avisos por ntfy |
| `HERMES_TELEGRAM_TOKEN`, `HERMES_TELEGRAM_CHAT` | — | Avisos por Telegram |
| `HERMES_BACKUP_KEEP` | `14` | Respaldos diarios que se conservan |

Con Docker, estas variables van en `~/.config/hermesweb/deploy.env` (junto con `HERMES_BIND`,
`HERMES_PORT`, `HERMES_HOST_LABEL`).

## HTTPS con Tailscale
Por HTTP desde otra máquina el navegador bloquea notificaciones, portapapeles e instalar la app.
`scripts/tailscale-serve.sh` publica HermesWeb en `https://<máquina>.<tailnet>.ts.net`, visible solo
para tus dispositivos de Tailscale (HermesWeb sigue escuchando en `127.0.0.1`). Requiere HTTPS
habilitado en la consola de Tailscale (DNS → *Enable HTTPS*). `scripts/tailscale-serve.sh off` lo quita.

## Releases y deploy

```bash
scripts/release.sh [patch|minor|major] -m "mensaje del commit"
```

Hace, en orden: tests (API + interfaz; si fallan, no publica nada) → commit de los cambios
pendientes → sube la versión (`package.json`) y crea el tag `vX.Y.Z` → push → release en GitHub con
notas generadas de los commits → `scripts/deploy.sh vX.Y.Z` en esta máquina → deploy en las otras.
Muestra los commits incluidos y pide confirmación (`-y` para no preguntar, `--no-deploy` para solo
publicar, `--skip-tests` para saltar los tests).

**Otras máquinas** (p. ej. el servidor HP), dos opciones:
- Por SSH desde `release.sh`: en `~/.config/hermesweb/deploy.env` de esta máquina,
  `HERMES_DEPLOY_HOSTS="peter@hp"` (el repo en `~/projects/HermesWeb` de la otra).
- Que se actualice sola: en esa máquina, `scripts/deploy.sh --install-autodeploy [minutos]` instala
  un timer que despliega cada release nuevo (`--remove-autodeploy` lo quita).

Ojo: cada deploy recrea el contenedor; la web se reconecta sola y las sesiones de claude no se
interrumpen (viven en el tmux del host), pero conviene no hacerlo en medio de algo delicado.

### Tests
```bash
npm test                         # API (node:test)
PW_CHANNEL=chrome npm run test:ui    # interfaz en un navegador real (Playwright; sin PW_CHANNEL usa su Chromium)
scripts/dev-server.sh start      # instancia aislada en http://localhost:7799 para probar a mano
```
GitHub Actions (`ci.yml`) corre todo en cada push, además de construir la imagen Docker.

## Seguridad
Esta página equivale a acceso a una shell con tu usuario. Por eso:
- solo escucha en localhost por defecto;
- contraseña guardada como hash scrypt en `~/.config/hermesweb/auth.json` (permisos 600);
- cookie de sesión firmada con HMAC (HttpOnly, SameSite=Strict, Secure detrás de HTTPS);
- tras 5 intentos fallidos por IP, bloqueo creciente (30 s → 15 min); los fallos se registran en consola;
- rechaza peticiones y WebSockets con un Origin distinto, y la página no se puede embeber en iframes.

Si lo expones fuera de tu máquina, hazlo por Tailscale/VPN o detrás de un proxy HTTPS.
