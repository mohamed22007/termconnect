import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { cheminPrive, ecrirePrive, lirePrive } from './prive.ts';
import { identifiant } from './rendezvous.ts';

/** Téléphones ajoutés : telephones.json, et une ligne chacun dans ~/.ssh/authorized_keys (AD-14). */

export interface Telephone {
  id: string;
  nom: string;
  /** Secret du rendez-vous, propre à ce téléphone. Gardé après « revoke », pour répondre « accès retiré ». */
  secret: string;
  ajoute: number;
  derniere: number | null;
  revoque: number | null;
}

interface Registre {
  /** Identifiant de ce laptop. */
  laptop: string;
  telephones: Telephone[];
}

const chemin = () => cheminPrive('telephones.json');
export const secondes = () => Math.floor(Date.now() / 1000);

function lire(): Registre {
  const r = lirePrive<Registre>(chemin());
  if (r) return r;
  const neuf = { laptop: identifiant(), telephones: [] };
  ecrirePrive(chemin(), neuf);
  return neuf;
}

export const idLaptop = () => lire().laptop;
export const telephones = () => lirePrive<Registre>(chemin())?.telephones ?? [];
export const actifs = () => telephones().filter((t) => t.revoque === null);

function modifier(id: string, changement: Partial<Telephone>): void {
  const r = lire();
  r.telephones = r.telephones.map((t) => (t.id === id ? { ...t, ...changement } : t));
  ecrirePrive(chemin(), r);
}

/** Une simple date : un disque plein ne doit pas empêcher la connexion. */
export function noterConnexion(id: string): void {
  try {
    modifier(id, { derniere: secondes() });
  } catch {
    // La date d'avant reste affichée.
  }
}

export function ajouter(t: Pick<Telephone, 'id' | 'nom' | 'secret'>, cle: string): Telephone {
  const r = lire();
  const complet = { ...t, ajoute: secondes(), derniere: null, revoque: null };
  ecrirePrive(chemin(), { ...r, telephones: [...r.telephones, complet] });
  try {
    modifierCles(t.id, cle);
  } catch (e) {
    ecrirePrive(chemin(), r); // sans clé, ce téléphone n'est pas ajouté
    throw e;
  }
  return complet;
}

/** D'abord les fichiers : l'accès est retiré même si le programme est arrêté (AD-20). */
export function retirer(id: string): void {
  try {
    modifier(id, { revoque: secondes() });
  } finally {
    modifierCles(id, null);
  }
}

/** Vérifie et réécrit la clé : aucun autre texte ne peut entrer dans authorized_keys. */
export function cleValide(texte: unknown): string | null {
  const m = typeof texte === 'string' && /^ssh-ed25519 ([A-Za-z0-9+/]{68})$/.exec(texte);
  if (!m) return null;
  const debut = Buffer.from('\0\0\0\x0bssh-ed25519\0\0\0\x20', 'latin1');
  const blob = Buffer.from(m[1]!, 'base64');
  return blob.length === 51 && blob.subarray(0, 19).equals(debut) ? `ssh-ed25519 ${blob.toString('base64')}` : null;
}

/** Met ou retire la ligne d'un téléphone. Les autres lignes ne sont jamais touchées. */
function modifierCles(id: string, cle: string | null): void {
  let fichier = join(homedir(), '.ssh', 'authorized_keys');
  mkdirSync(dirname(fichier), { recursive: true, mode: 0o700 });
  let texte = '';
  let mode = 0o600;
  try {
    fichier = realpathSync(fichier); // un lien symbolique reste un lien
    texte = readFileSync(fichier, 'latin1'); // chaque octet des autres lignes est gardé tel quel
    mode = statSync(fichier).mode & 0o777;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    // Un lien vers un disque absent, par exemple : ne pas mettre un fichier à sa place.
    if (cle && lstatSync(fichier, { throwIfNoEntry: false })) throw e;
  }
  let neuf = texte
    .split(/(?<=\n)/)
    .filter((l) => l.trimEnd().split(' ').at(-1) !== `termconnect:${id}`)
    .join('');
  if (cle) {
    if (neuf && !neuf.endsWith('\n')) neuf += '\n';
    neuf += `restrict,pty,from="127.0.0.1,::1" ${cle} termconnect:${id}\n`;
  }
  if (neuf === texte) return;
  writeFileSync(`${fichier}.termconnect`, neuf, { encoding: 'latin1', mode, flush: true });
  chmodSync(`${fichier}.termconnect`, mode);
  renameSync(`${fichier}.termconnect`, fichier);
}
