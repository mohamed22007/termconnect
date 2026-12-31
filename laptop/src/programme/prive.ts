import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Fichiers avec des secrets : hors de config.toml, lisibles seulement par l'utilisateur. */
export function cheminPrive(nom: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'termconnect', nom);
}

/** null si le fichier n'existe pas. Un fichier illisible est une erreur : on ne l'écrase pas. */
export function lirePrive<T>(chemin: string): T | null {
  let texte: string;
  try {
    texte = readFileSync(chemin, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  try {
    return JSON.parse(texte) as T;
  } catch {
    throw new Error(`Le fichier ${chemin} est abîmé.`);
  }
}

export function ecrirePrive(chemin: string, contenu: unknown): void {
  mkdirSync(dirname(chemin), { recursive: true, mode: 0o700 });
  writeFileSync(`${chemin}.tmp`, JSON.stringify(contenu, null, 2) + '\n', { mode: 0o600, flush: true });
  renameSync(`${chemin}.tmp`, chemin);
}
