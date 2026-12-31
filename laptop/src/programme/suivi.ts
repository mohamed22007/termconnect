import { randomBytes } from 'node:crypto';
import { closeSync, linkSync, lstatSync, openSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, parse } from 'node:path';
import type { Echange, Message, Traitement } from './api.ts';
import { cheminPrive, ecrirePrive, lirePrive } from './prive.ts';

/**
 * Transferts de fichiers, vus du laptop. Les octets passent par SFTP ; ici, seulement les annonces.
 * - `send` : la commande attend ici, le téléphone vient chercher le fichier.
 * - `suivi` : le canal permanent d'un téléphone (PROTOCOLE.md, section 5).
 */
export interface Telephone {
  id: string;
  nom: string;
}

/** Un fichier demandé par `termconnect send`. Il vit aussi longtemps que la commande. */
interface Envoi {
  fichier: Message & { id: string };
  /** null : le premier téléphone qui arrive. */
  telephone: string | null;
  annonce: boolean;
  dire(m: Message): void;
  /** Dernier message : la commande se termine. */
  conclure(m: Message): void;
}

/** Une partie de fichier que le téléphone écrit sur le laptop. */
interface Temporaire {
  id: string;
  telephone: string;
  chemin: string;
}

const canaux = new Map<string, Echange>();
const envois = new Map<string, Envoi>();
/** Envois annulés, redits à chaque nouveau canal : le premier message a pu se perdre. */
const annules = new Map<string, Set<string>>();
/** Noms déjà donnés, si le téléphone redemande parce que la réponse s'est perdue. */
const nommes = new Map<string, { telephone: string; nom: string }>();
let temporaires: Temporaire[] = [];

const LISTE = () => cheminPrive('temporaires.json');

/**
 * À appeler une fois, au démarrage du programme : efface aussi les restes de la fois d'avant.
 * `telephones` donne les téléphones ajoutés. Sans lui, `send` connaît seulement ceux qui se sont connectés.
 */
export function creerSuivi(telephones?: () => Telephone[]): Record<string, Traitement> {
  const vus = new Set<string>();
  const connus = telephones ?? (() => [...vus].map((id) => ({ id, nom: id })));

  try {
    const restes = lirePrive<Temporaire[]>(LISTE());
    if (restes?.length) {
      for (const t of restes) effacer(t);
      ecrirePrive(LISTE(), []);
    }
  } catch {
    // Une liste abîmée ne doit pas empêcher le programme de démarrer.
  }

  return {
    async send(demande, e) {
      const liste = connus();
      let telephone = liste[0]?.id ?? null;
      if (telephones && !telephone) return e.envoyer({ type: 'erreur', raison: 'aucun_telephone' });
      if (liste.length > 1) {
        e.envoyer({ type: 'choix', telephones: liste.map(({ id, nom }) => ({ id, nom })) }); // rien d'autre : ni secret, ni date
        const choix = await e.recus[Symbol.asyncIterator]().next();
        if (choix.done) return;
        telephone = String(choix.value.telephone);
        if (!liste.some((t) => t.id === telephone)) return e.envoyer({ type: 'erreur', raison: 'aucun_telephone' });
      }

      const { chemin, nom, taille, date } = demande;
      const id = randomBytes(16).toString('base64url');
      const fini = new Promise<void>((ok) => {
        const envoi: Envoi = {
          fichier: { type: 'fichier', id, chemin, nom, taille, date },
          telephone,
          annonce: false,
          dire: e.envoyer,
          conclure(m) {
            envois.delete(id);
            e.envoyer(m);
            ok();
          },
        };
        envois.set(id, envoi);
        if (!annoncer(envoi)) e.envoyer({ type: 'attente' });
      });
      const partie = (async () => {
        while (!(await e.recus[Symbol.asyncIterator]().next()).done);
      })().catch(() => {});
      await Promise.race([fini, partie]);

      // Encore là : la commande est partie (Ctrl-C, fenêtre fermée).
      const envoi = envois.get(id);
      if (!envoi) return;
      envois.delete(id);
      if (envoi.annonce && envoi.telephone) {
        const deja = annules.get(envoi.telephone) ?? new Set();
        annules.set(envoi.telephone, deja.add(id));
        canaux.get(envoi.telephone)?.envoyer({ type: 'annule', id });
      }
    },

    async suivi(demande, e) {
      const telephone = String(demande.telephone);
      if (telephones && !telephones().some((t) => t.id === telephone)) {
        return e.envoyer({ type: 'erreur', raison: 'acces_retire' });
      }
      vus.add(telephone);
      const ancien = canaux.get(telephone);
      canaux.set(telephone, e);
      ancien?.fermer();

      for (const id of annules.get(telephone) ?? []) e.envoyer({ type: 'annule', id });
      for (const envoi of envois.values()) {
        envoi.telephone ??= telephone;
        if (envoi.telephone === telephone) annoncer(envoi);
      }
      try {
        for await (const m of e.recus) recevoir(telephone, m, e);
      } finally {
        // Une coupure n'arrête rien : le prochain canal reprend. Seul lienPerdu() abandonne.
        if (canaux.get(telephone) === e) {
          canaux.delete(telephone);
          for (const envoi of envois.values()) if (envoi.telephone === telephone) envoi.dire({ type: 'attente' });
        }
      }
    },
  };
}

/**
 * Le lien d'un téléphone est mort pour de bon : délai écoulé, déconnexion voulue, ou accès retiré.
 * Jamais pour une simple coupure du tunnel. À appeler après avoir coupé sa connexion SSH.
 * Ses envois commencés deviennent « Transfert interrompu », ses fichiers incomplets sont effacés.
 * Un `send` pas encore commencé continue d'attendre.
 * Un lien « nouveau » remplace l'ancien : appeler ceci AVANT d'ouvrir SSH pour le nouveau,
 * sinon ce sont ses transferts à lui qui seraient arrêtés.
 */
export function lienPerdu(telephone: string): void {
  canaux.get(telephone)?.fermer();
  canaux.delete(telephone);
  annules.delete(telephone);
  for (const [id, n] of nommes) if (n.telephone === telephone) nommes.delete(id);
  for (const envoi of [...envois.values()]) {
    if (envoi.telephone === telephone && envoi.annonce) envoi.conclure({ type: 'interrompu' });
  }
  nettoyer((t) => t.telephone === telephone);
}

function annoncer(envoi: Envoi): boolean {
  const canal = envoi.telephone && canaux.get(envoi.telephone);
  if (!canal) return false;
  envoi.annonce = true;
  canal.envoyer(envoi.fichier);
  return true;
}

function recevoir(telephone: string, m: Message, e: Echange): void {
  const id = String(m.id);
  const envoi = envois.get(id);
  if (envoi?.telephone === telephone) {
    if (m.type === 'progression' && Number.isFinite(m.octets)) envoi.dire({ type: 'progression', octets: m.octets });
    else if (m.type === 'fini') envoi.conclure({ type: 'fini' });
    else if (m.type === 'echec') envoi.conclure({ type: 'echec', raison: String(m.raison) });
    return;
  }

  try {
    const connu = temporaires.find((t) => t.id === id && t.telephone === telephone);
    if (m.type === 'temporaire') annoncerTemporaire({ id, telephone, chemin: String(m.chemin) }, connu);
    else if (m.type === 'nommer') {
      const deja = nommes.get(id);
      if (deja?.telephone === telephone) return e.envoyer({ type: 'nomme', id, nom: deja.nom });
      if (!connu) throw erreur('ENOENT');
      if (typeof m.nom !== 'string' || !nomValide(m.nom)) throw erreur('EACCES');
      const nom = donnerNom(connu.chemin, m.nom);
      nommes.set(id, { telephone, nom });
      e.envoyer({ type: 'nomme', id, nom });
      oublier(temporaires.filter((t) => t !== connu));
    } else if (m.type === 'abandon' && connu) nettoyer((t) => t === connu);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? '';
    e.envoyer({ type: 'erreur', id, raison: RAISONS[code] ?? 'interne' });
  }
}

/** Mêmes codes que l'app (app/src/moteur.ts). */
const RAISONS: Record<string, string> = {
  ENOENT: 'introuvable',
  EACCES: 'acces_refuse',
  EPERM: 'acces_refuse',
  EROFS: 'acces_refuse',
  ENOSPC: 'plus_de_place',
  EDQUOT: 'plus_de_place',
};

const erreur = (code: string) => Object.assign(new Error(code), { code });

/** Un nom simple, jamais un chemin. */
export function nomValide(nom: string): boolean {
  return nom !== '' && nom !== '.' && !nom.includes('..') && !/[/\x00-\x1f\x7f]/.test(nom) && Buffer.byteLength(nom) <= 255;
}

/** Seulement `/dossier/.nom.<id>.termconnect-part` : le programme n'efface jamais autre chose. */
export function temporaireValide({ id, chemin }: { id: string; chemin: string }): boolean {
  if (!/^[A-Za-z0-9_-]{22}$/.test(id) || !isAbsolute(chemin) || join(dirname(chemin), basename(chemin)) !== chemin || chemin.includes('\0')) return false;
  const nom = basename(chemin);
  const fin = `.${id}.termconnect-part`;
  return nom.startsWith('.') && nom.endsWith(fin) && nomValide(nom.slice(1, -fin.length));
}

function annoncerTemporaire(t: Temporaire, connu: Temporaire | undefined): void {
  if (nommes.get(t.id)?.telephone === t.telephone || connu?.chemin === t.chemin) return; // redit après une coupure
  if (connu || !temporaireValide(t) || lstatSync(t.chemin, { throwIfNoEntry: false })) throw erreur('EACCES');
  enregistrer([...temporaires, t]);
}

/** Sur le disque d'abord : après un plantage, le ménage reste possible. */
function enregistrer(liste: Temporaire[]): void {
  ecrirePrive(LISTE(), liste);
  temporaires = liste;
}

/** Un fichier pas encore créé reste dans la liste : le téléphone a pu demander son écriture juste avant. */
function nettoyer(choix: (t: Temporaire) => boolean): void {
  const reste = temporaires.filter((t) => !(choix(t) && effacer(t)));
  if (reste.length !== temporaires.length) oublier(reste);
}

/** Disque plein : l'ancienne liste reste sur le disque, sans danger. */
function oublier(reste: Temporaire[]): void {
  temporaires = reste;
  try {
    enregistrer(reste);
  } catch {
    // Relue et vérifiée au prochain démarrage.
  }
}

function effacer(t: Temporaire): boolean {
  try {
    if (!temporaireValide(t) || !lstatSync(t.chemin).isFile()) return false;
    unlinkSync(t.chemin);
    return true;
  } catch {
    return false;
  }
}

/** Donne son vrai nom au fichier reçu, sans jamais remplacer un fichier existant. */
export function donnerNom(partie: string, nom: string): string {
  if (!lstatSync(partie).isFile()) throw erreur('EACCES');
  const { name, ext } = parse(nom);
  for (let n = 0; ; n++) {
    const essai = n ? `${name} (${n})${ext}` : nom;
    const cible = join(dirname(partie), essai);
    try {
      linkSync(partie, cible);
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      if (code === 'EEXIST') continue;
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(code ?? '')) throw e;
      // Clé USB en FAT : pas de lien physique. Un fichier vide réserve le nom.
      try {
        closeSync(openSync(cible, 'wx'));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw e;
      }
      try {
        renameSync(partie, cible);
      } catch (e) {
        rmSync(cible, { force: true });
        throw e;
      }
      return essai;
    }
    unlinkSync(partie);
    return essai;
  }
}
