import type { CodeErreur, Element as Fichier } from './moteur.ts';

/** Phrases générales, pour un message court. */
export const ERREURS: Record<CodeErreur, string> = {
  pas_internet: "Pas d'Internet",
  laptop_injoignable: 'Laptop injoignable',
  p2p_bloque: 'Connexion directe bloquée, essayez un autre réseau',
  rendezvous_panne: 'Service de rendez-vous en panne',
  mauvais_laptop: "Ce n'est pas votre laptop",
  acces_retire: 'Accès retiré',
  pas_term_connect: "Ce n'est pas un code Term Connect",
  version: "Mettez l'app à jour",
  qr_expire: 'QR code expiré, relancez termconnect pair',
  qr_deja_utilise: 'QR code déjà utilisé, relancez termconnect pair',
  refuse: 'Refusé',
  non_connecte: 'Non connecté',
  verrouille: "L'app est verrouillée",
  mauvais_code: 'Mauvais code',
  attendre: 'Trop de mauvais codes',
  empreinte_indisponible: 'Empreinte indisponible, tapez le code',
  annule: 'Annulé',
  terminal_ferme: 'Terminal fermé',
  commande_en_cours: 'Une commande est en cours',
  acces_refuse: 'Accès refusé',
  introuvable: 'Introuvable sur le laptop',
  plus_de_place: 'Plus assez de place',
  transfert_interrompu: 'Transfert interrompu',
  interne: "Erreur de l'app, réessayez",
};

export interface Explication {
  titre: string;
  detail: string;
}

/** Pourquoi le téléphone n'est pas connecté au laptop. */
export function erreurConnexion(code: CodeErreur | null): Explication {
  switch (code) {
    case null:
    case 'non_connecte':
      return { titre: 'Déconnecté', detail: "Réessayez : aucun nouveau QR code n'est nécessaire." };
    case 'pas_internet':
      return { titre: "Pas d'Internet sur le téléphone", detail: 'Vérifiez le Wi-Fi ou les données mobiles.' };
    case 'laptop_injoignable':
      return {
        titre: 'Laptop injoignable',
        detail:
          "Il est peut-être en veille, éteint, sans Internet, ou arrêté avec termconnect stop. Sur le laptop, lancez termconnect start.",
      };
    case 'p2p_bloque':
      return { titre: ERREURS.p2p_bloque, detail: 'Par exemple, passez du Wi-Fi à la 4G/5G.' };
    case 'rendezvous_panne':
      return { titre: ERREURS.rendezvous_panne, detail: 'Réessayez dans quelques minutes.' };
    case 'mauvais_laptop':
      return {
        titre: ERREURS.mauvais_laptop,
        detail: "Sa clé n'est pas celle du QR code. La connexion a été coupée.",
      };
    case 'acces_retire':
      return {
        titre: ERREURS.acces_retire,
        detail: 'Pour revenir, supprimez ce laptop dans les paramètres, puis scannez un nouveau QR code.',
      };
    case 'version':
      return { titre: ERREURS.version, detail: "Le laptop et l'app n'ont pas la même version." };
    default:
      return { titre: ERREURS[code], detail: '' };
  }
}

/** `memeCode` : le même QR code peut être réessayé, sans nouveau scan. */
export function erreurAppairage(code: CodeErreur): Explication & { memeCode: boolean } {
  const details: Partial<Record<CodeErreur, string>> = {
    pas_internet: 'Vérifiez le Wi-Fi ou les données mobiles.',
    p2p_bloque: 'Par exemple, passez du Wi-Fi à la 4G/5G.',
    laptop_injoignable: 'Vérifiez que le QR code est toujours affiché sur le laptop et que le laptop a Internet.',
    rendezvous_panne: 'Réessayez dans quelques minutes.',
    refuse: "Le laptop n'a pas accepté ce téléphone.",
    mauvais_laptop: 'La connexion a été coupée. Relancez termconnect pair.',
    pas_term_connect: 'Scannez le code affiché par termconnect pair.',
  };
  return {
    titre: ERREURS[code],
    detail: details[code] ?? '',
    memeCode: ['pas_internet', 'p2p_bloque', 'laptop_injoignable', 'rendezvous_panne', 'interne'].includes(code),
  };
}

/**
 * Nom venu du laptop, prêt à être affiché. Les caractères invisibles ou qui changent
 * le sens de lecture sont montrés : ils servent à déguiser un nom.
 */
export const propre = (nom: string): string =>
  nom.replace(/[\p{Cc}\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu, '\ufffd');

const nombre = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });

export function taille(octets: number): string {
  const unites = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let i = 0;
  let valeur = octets;
  while (valeur >= 999.95 && i < unites.length - 1) {
    valeur /= 1000;
    i++;
  }
  return `${nombre.format(valeur)} ${unites[i]}`;
}

export function date(secondes: number, maintenant = new Date()): string {
  const d = new Date(secondes * 1000);
  const jour = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const ecart = Math.round((jour(maintenant) - jour(d)) / 86_400_000);
  if (ecart === 0) return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (ecart === 1) return 'hier';
  return d.toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== maintenant.getFullYear() && { year: 'numeric' }),
  });
}

export const joindre = (dossier: string, nom: string): string =>
  dossier.endsWith('/') ? dossier + nom : `${dossier}/${nom}`;

export const parent = (chemin: string): string => chemin.slice(0, chemin.lastIndexOf('/')) || '/';

export const nomDe = (chemin: string): string => chemin.slice(chemin.lastIndexOf('/') + 1) || '/';

/** Dossiers d'abord, puis par nom. Les éléments cachés sont à la fin. */
export const trier = (elements: Fichier[]): Fichier[] => {
  const rang = (e: Fichier) => (e.nom.startsWith('.') ? 2 : 0) + (e.type === 'dossier' ? 0 : 1);
  const ordre = new Intl.Collator('fr', { numeric: true });
  return [...elements].sort((a, b) => rang(a) - rang(b) || ordre.compare(a.nom, b.nom));
};
