# P-09 · HermesWeb para equipos (varios usuarios)

Estado: **etapas 9.1, 9.2 y 9.3 hechas** (F-30, sin liberar) · 9.4 pendiente
Se apoya en P-07 (máquinas administradas): [P-07-maquinas-administradas.md](P-07-maquinas-administradas.md)

## Idea

Hoy cada HermesWeb tiene **una contraseña**: quien entra es el Owner. P-09 agrega **cuentas de
usuario con rol** en un HermesWeb central, para que un equipo (supervisores, desarrolladores) entre
cada uno con la suya y vea solo lo que le corresponde.

**Cualquier HermesWeb puede ser central**: no hay nada especial en llm0. Un desarrollador puede tener
su propio central (p. ej. en su laptop) y agregar su máquina Linux de desarrollo, que a la vez está
administrada por el central de la empresa (ver "Varios Owners por máquina").

## Roles

| Rol | Qué puede |
|-----|-----------|
| **Owner** | Todo: usuarios, máquinas, permisos, registro, tablero del equipo |
| **Supervisor** | Ver / controlar / administrar las máquinas y carpetas que el Owner le asigne. No administra usuarios ni máquinas |
| **Desarrollador** | Lo mismo que un supervisor, pensado para trabajar en **su propia** máquina desde el central (p. ej. desde el teléfono) |

(Un rol **Auditor**, solo uso/costos/registro, queda para más adelante si hace falta.)

## Permisos en dos capas

1. **La máquina** decide qué comparte con cada central y con qué permiso máximo (P-07). Es la
   última barrera: nunca entrega lo que no comparte, aunque el central falle.
2. **El central** reparte eso entre sus usuarios: a cada uno, por máquina, un permiso (ver /
   controlar / administrar) y opcionalmente solo algunas carpetas. Nadie recibe más que lo que la
   máquina comparte; el permiso efectivo es el menor de los dos.

Las **sesiones propias del central** se tratan como una máquina más ("esta máquina"): el Owner las
ve todas; los demás solo si se las asigna.

## Quién hizo qué

- El central le dice a la máquina qué usuario actúa en cada pedido (va con la credencial del
  central, la máquina confía en ese dato). En la máquina: `👁 Ana está viendo esta sesión` y el
  registro de accesos dice quién.
- El central tiene su propio **registro**: inicios de sesión, terminales abiertas, cambios; filtrable.
- El indicador 👁 **no se puede apagar**: el desarrollador siempre sabe qué se comparte y quién mira.

## Varios Owners por máquina

Una máquina puede ser adoptada por varios centrales a la vez (p. ej. el de la empresa y el personal
del desarrollador), cada uno con su propio permiso y filtro:

- Cada relación nace de una clave `HMK-…` generada **en la máquina** (nadie se suma sin acceso a ella).
- El cartel 🛡 los muestra a todos; el registro dice cuál actuó.
- Cada Owner puede quitarse a sí mismo; liberar la máquina por completo o quitar a otro Owner
  requiere acceso a la máquina (`npm run managed -- release [nombre]`).

## Invitaciones

Owner → Usuarios → **+ Invitar** (nombre, rol, qué ve) → enlace de un solo uso (48 h) → la persona
elige **su** contraseña (el Owner nunca la ve). Desactivar a un usuario le corta el acceso al
momento (sus sesiones web se invalidan).

## Avisos

Cada usuario suscribe sus equipos con su cuenta y recibe avisos solo de las sesiones que puede ver.

## Seguridad

- Contraseñas con scrypt (como hoy); cookie de sesión firmada con el usuario y una versión que se
  invalida al desactivarlo o cambiar su contraseña.
- **Segundo factor (TOTP)** opcional por usuario; recomendado para Owner y supervisores.
- El central guarda credenciales de todas las máquinas: debe seguir solo dentro de Tailscale.

## Migración

La contraseña actual pasa a ser la de la cuenta **Owner** (usuario `owner`, se puede renombrar).
Las máquinas ya administradas siguen igual. Si nunca se crean otros usuarios, todo funciona como hoy.

## Decisiones tomadas

- Roles: Owner, Supervisor, Desarrollador (Auditor más adelante).
- Sesiones privadas del desarrollador: lo que su máquina no comparte (compartir por carpetas).
- Conexión con las máquinas: por Tailscale por ahora (la conexión saliente es la etapa 9.4).
- 👁 siempre visible.
- Windows (vía WSL2): para más adelante.

## Etapas

| Etapa | Incluye |
|-------|---------|
| **9.1** ✅ | Cuentas y roles, login por usuario, permisos por usuario y máquina (y carpetas), el usuario real en el registro de la máquina y en el 👁, varios Owners por máquina |
| **9.2** ✅ | Invitaciones, avisos por usuario, registro general del central |
| **9.3** ✅ | Tablero del equipo (actividad y costo por máquina), segundo factor (TOTP) |
| **9.4** | Conexión saliente de las máquinas (sin Tailscale), entrar con Google u otro proveedor, Windows/WSL2 |

## Cómo quedó implementado

- `lib/users.js`: usuarios, permisos (`user_access`), invitaciones, TOTP y registro (`audit`), en `hermes.db`.
- `lib/access.js`: permiso efectivo de cada usuario (el menor entre lo que le asignó el Owner y lo
  que permite la máquina) y la guardia de rutas: el Owner pasa siempre; los demás, solo las rutas
  listadas y sobre lo asignado (lo que no pueden ver responde "no existe").
- La cookie de sesión lleva el usuario y su versión: desactivarlo, cambiar su rol o su contraseña
  cierra sus sesiones al momento.
- El central le pasa a la máquina el usuario que actúa (`x-hermes-user`); la máquina lo muestra en
  el 👁 ("Ana (Peter (llm0))") y lo anota en su registro.
- Varios Owners por máquina: `managed.json` guarda una lista; `npm run managed -- release [Owner]`.
- Avisos: cada suscripción push es de un usuario; cada aviso va a quienes pueden ver la sesión y no
  la están mirando. ntfy/Telegram y el aviso de login de Claude son del Owner.
- Pantallas: ⚙ Ajustes → Mi cuenta (contraseña, segundo factor) y Usuarios (invitar, editar,
  registro); botón 👥 Equipo (máquinas, sesiones por estado, costo, quién está conectado).
