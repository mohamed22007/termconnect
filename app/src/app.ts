import { bouton, el, titre } from './dom.ts';
import { accueil } from './ecrans/accueil.ts';
import { appairage } from './ecrans/appairage.ts';
import { creation, verrou } from './ecrans/verrou.ts';
import type { CodeErreur, Etat, Evenements, Moteur, Transfert } from './moteur.ts';
import type { Telephone } from './telephone.ts';
import { ERREURS, propre } from './textes.ts';

declare const __APP_VERSION__: string;

export interface Ecran {
  element: HTMLElement;
  /** Le lien, le nom du laptop ou un réglage a changé. */
  etat?(etat: Etat): void;
  /** L'app revient à l'écran, et l'état vient d'être relu. */
  visible?(): void;
  /** Bouton Retour d'Android. Renvoie false si l'écran n'a rien à fermer. */
  retour?(): boolean;
  /** L'écran veut finir ce qu'il montre avant de laisser la place à l'accueil. */
  garder?(): boolean;
  fermer?(): void;
}

export interface Contexte {
  readonly moteur: Moteur;
  readonly telephone: Telephone;
  readonly etat: Etat;
  /** Transferts connus, du plus récent au plus ancien. */
  readonly transferts: ReadonlyMap<string, Transfert>;
  /** Gardé d'un écran à l'autre, effacé avec l'appairage. */
  readonly memoire: Memoire;
  /** Faux dès que l'écran est remplacé : une réponse tardive ne doit plus rien afficher. */
  readonly actif: boolean;
  relire(): Promise<void>;
  /** Écoute un événement du moteur jusqu'à la fermeture de l'écran. */
  sur<K extends keyof Evenements>(nom: K, suite: (e: Evenements[K]) => void): void;
  aller(ecran: Fabrique): void;
  /** Montre l'écran qui correspond à l'état du moteur. */
  suite(): void;
  message(texte: string): void;
  demander(question: Question): Promise<boolean>;
}

export type Fabrique = (ctx: Contexte) => Ecran;

export interface Question {
  titre: string;
  texte: string;
  oui: string;
}

export interface Memoire {
  onglet: 'terminaux' | 'fichiers';
  chemin?: string;
  personnel?: string;
  /** Comment recommencer un transfert lancé par l'app. */
  origines: Map<string, { sens: 'vers_telephone' | 'vers_laptop'; chemin: string }>;
}

export interface Rejet {
  code: CodeErreur;
  data?: { secondes?: number; commande?: string };
}

export function rejet(erreur: unknown): Rejet {
  const { code, data } = (erreur ?? {}) as Partial<Rejet>;
  return { code: code && code in ERREURS ? code : 'interne', data };
}

type Route = 'creation' | 'verrou' | 'appairage' | 'accueil';

function routeDe(etat: Etat): Route {
  if (!etat.verrou.codeCree) return 'creation';
  if (!etat.verrou.ouvert) return 'verrou';
  return etat.laptop === null ? 'appairage' : 'accueil';
}

const ECRANS: Record<Route, Fabrique> = { creation, verrou, appairage, accueil };

const memoireVide = (): Memoire => ({ onglet: 'terminaux', origines: new Map() });

export function demarrer(moteur: Moteur, telephone: Telephone): void {
  const racine = document.querySelector<HTMLDivElement>('#racine')!;
  const annonce = el('div', { classe: 'message', attributs: { role: 'status' } });
  const suites = new Map<string, Set<(e: never) => void>>();
  const transferts = new Map<string, Transfert>();
  let memoire = memoireVide();
  let etat: Etat;
  let route: Route | null = null;
  let courant: Ecran | null = null;
  let quitter = () => {};
  let fermerQuestion: (() => void) | null = null;
  let effacerMessage = 0;
  /** Augmente à chaque événement `etat` : une lecture plus ancienne est alors ignorée. */
  let numero = 0;

  function message(texte: string): void {
    annonce.textContent = texte;
    clearTimeout(effacerMessage);
    effacerMessage = window.setTimeout(() => (annonce.textContent = ''), 5000);
  }

  function demander(question: Question): Promise<boolean> {
    fermerQuestion?.();
    return new Promise((repondre) => {
      const finir = (reponse: boolean) => {
        fermerQuestion = null;
        boite.remove();
        repondre(reponse);
      };
      const intitule = el('h2', { attributs: { id: 'question' } }, question.titre);
      const boite = el(
        'dialog',
        { attributs: { 'aria-labelledby': 'question' } },
        intitule,
        el('p', {}, question.texte),
        el(
          'div',
          'choix',
          bouton('Annuler', 'bouton second', () => finir(false)),
          bouton(question.oui, 'bouton danger', () => finir(true)),
        ),
      );
      boite.addEventListener('cancel', (e) => {
        e.preventDefault();
        finir(false);
      });
      fermerQuestion = () => finir(false);
      racine.append(boite);
      boite.showModal();
    });
  }

  function aller(fabrique: Fabrique): void {
    quitter();
    fermerQuestion?.();
    const abonnements: (() => void)[] = [];
    let actif = true;
    const ctx: Contexte = {
      moteur,
      telephone,
      get etat() {
        return etat;
      },
      get memoire() {
        return memoire;
      },
      transferts,
      get actif() {
        return actif;
      },
      relire,
      sur(nom, suite) {
        const liste = suites.get(nom)!;
        liste.add(suite as (e: never) => void);
        abonnements.push(() => liste.delete(suite as (e: never) => void));
      },
      aller: (f) => {
        if (actif) aller(f);
      },
      suite: () => {
        if (actif) montrer(true);
      },
      message: (texte) => {
        if (actif) message(texte);
      },
      demander: (question) => (actif ? demander(question) : Promise.resolve(false)),
    };
    const ecran = fabrique(ctx);
    quitter = () => {
      actif = false;
      for (const fin of abonnements) fin();
      ecran.fermer?.();
    };
    courant = ecran;
    racine.replaceChildren(ecran.element, annonce);
    if (!ecran.element.contains(document.activeElement)) {
      ecran.element.querySelector<HTMLElement>('h1[tabindex]')?.focus();
    }
  }

  function montrer(force = false): void {
    const nouvelle = routeDe(etat);
    if (nouvelle === route && !force) {
      courant?.etat?.(etat);
      return;
    }
    if (nouvelle === 'accueil' && !force && courant?.garder?.()) return;
    if (nouvelle === 'creation') {
      memoire = memoireVide();
      transferts.clear();
    }
    const arrivee = nouvelle !== route;
    route = nouvelle;
    // Rien de l'écran précédent ne reste, pas même un message.
    annonce.textContent = '';
    aller(ECRANS[nouvelle]);
    if (nouvelle === 'accueil' && arrivee && etat.lien === 'deconnecte') {
      moteur.connecter().catch((erreur) => {
        if (route === 'accueil') message(ERREURS[rejet(erreur).code]);
      });
    }
  }

  function recevoir(nouveau: Etat): void {
    numero++;
    // Android enlève les champs null d'un objet : ils arrivent absents.
    etat = { ...nouveau, laptop: nouveau.laptop ?? null, erreur: nouveau.erreur ?? null };
    montrer();
  }

  /** Relit l'état du moteur, qui a toujours raison. */
  async function relire(): Promise<void> {
    const depart = numero;
    let minuteur = 0;
    const tropLong = new Promise<never>((_, non) => {
      minuteur = window.setTimeout(() => non(new Error('Le moteur ne répond pas')), 5000);
    });
    try {
      const lu = await Promise.race([moteur.etat(), tropLong]);
      if (numero === depart) recevoir(lu);
    } catch {
      if (numero === depart) panne();
    } finally {
      clearTimeout(minuteur);
    }
  }

  /** Jamais d'écran figé : si le moteur ne répond pas, l'app le dit. */
  function panne(): void {
    route = null;
    aller((ctx) => ({
      element: el(
        'main',
        'plein',
        el(
          'div',
          'centre',
          titre("L'app n'a pas pu démarrer"),
          el('p', 'doux', 'Réessayez. Si cela continue, fermez puis rouvrez Term Connect.'),
          el('p', 'doux', `Version ${__APP_VERSION__}`),
        ),
        bouton('Réessayer', 'bouton', () => void ctx.relire()),
      ),
    }));
  }

  const ecouter = <K extends keyof Evenements>(nom: K, avant?: (e: Evenements[K]) => void) => {
    const liste = new Set<(e: never) => void>();
    suites.set(nom, liste);
    moteur
      .addListener(nom, (e) => {
        avant?.(e);
        for (const suite of [...liste]) suite(e as never);
      })
      .catch(() => {});
  };
  ecouter('etat', recevoir);
  ecouter('appairage');
  ecouter('terminaux');
  ecouter('sortie');
  ecouter('canalFerme');
  ecouter('transfert', (t) => {
    const ancien = transferts.get(t.id);
    transferts.set(t.id, t);
    if (route !== 'accueil' || ancien?.etat === t.etat) return;
    if (t.etat === 'fini') {
      message(
        t.sens === 'vers_telephone' ? `${propre(t.nom)} est dans Téléchargements` : `${propre(t.nom)} est sur le laptop`,
      );
    } else if (t.etat === 'erreur') {
      message(`${ERREURS[t.erreur ?? 'interne']} : ${propre(t.nom)}`);
    }
  });

  telephone.surRetour(() => {
    if (fermerQuestion) fermerQuestion();
    else if (!courant?.retour?.()) void telephone.reduire();
  });

  // Au retour, l'app est peut-être verrouillée : rien n'est montré avant d'avoir relu l'état.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) racine.classList.add('masque');
    else {
      void relire().finally(() => {
        racine.classList.toggle('masque', document.hidden);
        if (!document.hidden) courant?.visible?.();
      });
    }
  });

  void relire();
}
