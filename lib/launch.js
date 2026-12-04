// Cómo arrancar un comando (claude …) en una sesión nueva de tmux.
//
// Antes se abría el shell y se "tipeaba" el comando con send-keys. Si el shell, al iniciar, hace
// una pregunta (p. ej. el plugin dotenv de oh-my-zsh: "Source it? ([Y]es/[n]o/[a]lways/n[e]ver)"),
// esa pregunta se comía lo tipeado y quedaban caracteres basura en la pantalla.
// Ahora el shell (interactivo y de login, con tu .zshrc/.bashrc) recibe el comando con -c: primero
// termina de arrancar —si pregunta algo, la pregunta queda a la vista para que la respondas— y
// recién después corre el comando. Al salir de claude se queda un shell en ese directorio, como antes.

export function shellArgs(shell, command) {
  const cmd = (command || '').trim();
  if (!cmd) return [shell, '-l'];
  const q = s => `'${s.replace(/'/g, `'\\''`)}'`;
  // trap: si el comando termina con Ctrl+C, el shell no se va con él y sigue al `exec` (fish no lo necesita)
  const trap = /fish$/.test(shell) ? '' : 'trap : INT\n';
  return [shell, '-l', '-i', '-c', `${trap}${cmd}\nexec ${q(shell)} -l`];
}

