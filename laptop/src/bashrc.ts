import { chmodSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';

const MARQUE = '# Term Connect, ligne ajoutée par « termconnect setup »';
/** Si le paquet est désinstallé, le fichier n'existe plus et la ligne ne fait rien. */
export const LIGNE = `if [ -r /usr/share/termconnect/terminal.bash ]; then . /usr/share/termconnect/terminal.bash; fi ${MARQUE}`;

const octets = (texte: string) => Buffer.from(texte, 'utf8').toString('latin1');

/** En latin1, chaque octet est gardé tel quel, même si le fichier n'est pas en UTF-8. */
function lire(chemin: string): string {
  try {
    return readFileSync(chemin, 'latin1');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw e;
  }
}

export const terminauxPartages = (chemin: string) => lire(chemin).split('\n').includes(octets(LIGNE));

/** Ajoute ou retire notre ligne, et seulement elle. */
export function partagerTerminaux(chemin: string, oui: boolean): void {
  if (terminauxPartages(chemin) === oui) return;
  const avant = lire(chemin);
  let apres = avant.split('\n').filter((l) => l !== octets(LIGNE)).join('\n');
  if (oui) apres += `${apres && !apres.endsWith('\n') ? '\n' : ''}${octets(LIGNE)}\n`;

  // Le fichier peut être un lien vers un dossier de réglages : on change la cible, avec ses droits.
  let cible = chemin;
  let droits = 0o644;
  try {
    cible = realpathSync(chemin);
    droits = statSync(cible).mode & 0o777;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const temporaire = `${cible}.termconnect-tmp`;
  writeFileSync(temporaire, apres, 'latin1');
  chmodSync(temporaire, droits);
  renameSync(temporaire, cible);
}
