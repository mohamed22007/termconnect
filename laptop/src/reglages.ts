import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse, stringify, type TomlTable } from 'smol-toml';

export interface Veille {
  automatique: boolean;
  ecran_ferme: boolean;
}

export function cheminReglages(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'termconnect', 'config.toml');
}

/** null si setup n'a jamais été fait. Un fichier illisible est une erreur : on ne l'écrase pas. */
function lire(chemin: string): TomlTable | null {
  let texte: string;
  try {
    texte = readFileSync(chemin, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  try {
    return parse(texte);
  } catch {
    throw new Error(`Le fichier ${chemin} contient une erreur. Corrigez-le, puis relancez.`);
  }
}

export function lireVeille(chemin: string): Veille | null {
  const veille = lire(chemin)?.veille as Partial<Veille> | undefined;
  if (typeof veille?.automatique !== 'boolean' || typeof veille.ecran_ferme !== 'boolean') return null;
  return { automatique: veille.automatique, ecran_ferme: veille.ecran_ferme };
}

/** Garde les autres réglages, et n'écrit rien si la veille n'a pas changé. */
export function ecrireVeille(chemin: string, veille: Veille): void {
  const actuel = lireVeille(chemin);
  if (actuel?.automatique === veille.automatique && actuel.ecran_ferme === veille.ecran_ferme) return;
  const tout = lire(chemin) ?? {};
  const ancienne = tout.veille && typeof tout.veille === 'object' ? tout.veille : {};
  mkdirSync(dirname(chemin), { recursive: true, mode: 0o700 });
  writeFileSync(
    `${chemin}.tmp`,
    `# Réglages de Term Connect. Modifiés par « termconnect setup ».\n${stringify({ ...tout, veille: { ...ancienne, ...veille } })}`,
    { mode: 0o600 },
  );
  renameSync(`${chemin}.tmp`, chemin);
}
