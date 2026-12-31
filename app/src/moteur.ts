/**
 * Contrat entre les écrans (TypeScript) et le moteur (plugin Capacitor « Moteur », en Kotlin).
 * Le moteur est la seule source de vérité : un écran qui revient relit `etat()`.
 * Une méthode refusée est rejetée avec `code` = un CodeErreur. Octets : base64.
 */
export type CodeErreur =
  | 'pas_internet' | 'laptop_injoignable' | 'p2p_bloque' | 'rendezvous_panne' | 'mauvais_laptop'
  | 'acces_retire' | 'pas_term_connect' | 'version' | 'qr_expire' | 'qr_deja_utilise' | 'refuse'
  | 'non_connecte' | 'verrouille' | 'mauvais_code' | 'attendre' | 'empreinte_indisponible' | 'annule'
  | 'terminal_ferme' | 'commande_en_cours' | 'acces_refuse' | 'introuvable' | 'plus_de_place'
  | 'transfert_interrompu' | 'interne';

export type EtatLien = 'deconnecte' | 'connexion' | 'connecte' | 'reconnexion';

export interface Etat {
  /** Nom du laptop, ou null si aucun appairage. */
  laptop: string | null;
  lien: EtatLien;
  /** Raison du dernier échec, quand lien = deconnecte. */
  erreur: CodeErreur | null;
  /** Durée des essais de reconnexion, en secondes (60 à 3600). */
  delai: number;
  verrou: { codeCree: boolean; ouvert: boolean; empreinteActive: boolean; empreintePossible: boolean };
  /** Numéro de version de l'app. */
  version: string;
}

export interface Appairage {
  etape: 'recherche' | 'code' | 'ajoute' | 'erreur';
  code?: string;
  laptop?: string;
  erreur?: CodeErreur;
}

export interface Terminal {
  id: string;
  nom: string;
  dossier: string;
  commande: string;
  libre: boolean;
  attaches: number;
}

export interface Element {
  nom: string;
  type: 'dossier' | 'fichier' | 'autre';
  taille: number;
  /** Secondes Unix. */
  date: number;
}

export interface Transfert {
  id: string;
  sens: 'vers_telephone' | 'vers_laptop';
  nom: string;
  octets: number;
  taille: number;
  etat: 'en_cours' | 'fini' | 'erreur' | 'annule';
  erreur?: CodeErreur;
}

export interface Evenements {
  etat: Etat;
  appairage: Appairage;
  terminaux: { terminaux: Terminal[] };
  sortie: { canal: string; donnees: string };
  /** raison : terminal_ferme, ou non_connecte si le lien est perdu pour de bon. */
  canalFerme: { canal: string; raison: CodeErreur };
  transfert: Transfert;
}

export interface Moteur {
  etat(): Promise<Etat>;

  creerCode(o: { code: string; empreinte: boolean }): Promise<void>;
  /** Rejet `mauvais_code`, ou `attendre` avec `data.secondes`. */
  ouvrirAvecCode(o: { code: string }): Promise<void>;
  ouvrirAvecEmpreinte(): Promise<void>;
  /** Code oublié : efface l'appairage, la clé et le code. */
  toutEffacer(): Promise<void>;

  /** Texte lu dans le QR code. La suite arrive par l'événement `appairage`. */
  appairer(o: { texte: string }): Promise<void>;
  annulerAppairage(): Promise<void>;

  connecter(): Promise<void>;
  deconnecter(): Promise<void>;
  reglerDelai(o: { secondes: number }): Promise<void>;

  terminaux(): Promise<{ terminaux: Terminal[] }>;
  creerTerminal(): Promise<{ id: string }>;
  /** Rejet `commande_en_cours` avec `data.commande`, sauf si forcer. */
  fermerTerminal(o: { id: string; forcer?: boolean }): Promise<void>;
  ouvrirTerminal(o: { id: string; colonnes: number; lignes: number }): Promise<{ canal: string }>;
  ecrire(o: { canal: string; donnees: string }): Promise<void>;
  redimensionner(o: { canal: string; colonnes: number; lignes: number }): Promise<void>;
  /**
   * Les lignes au-dessus de l'écran, en gzip. `plein` : une application comme vim gère l'écran.
   * Rejet `version` si le programme du laptop est trop ancien.
   */
  historique(o: { id: string }): Promise<{ plein: boolean; lignes: string }>;
  /** Quitte l'écran du terminal, sans le fermer. */
  detacher(o: { canal: string }): Promise<void>;

  /** Sans chemin : le dossier personnel. */
  lister(o: { chemin?: string }): Promise<{ chemin: string; elements: Element[] }>;
  telecharger(o: { chemin: string }): Promise<{ id: string }>;
  /** Ouvre le sélecteur de fichiers d'Android. id null si rien n'est choisi. */
  envoyer(o: { dossier: string }): Promise<{ id: string | null }>;
  transferts(): Promise<{ transferts: Transfert[] }>;
  annulerTransfert(o: { id: string }): Promise<void>;

  addListener<K extends keyof Evenements>(
    nom: K,
    suite: (e: Evenements[K]) => void,
  ): Promise<{ remove(): Promise<void> }>;
}
