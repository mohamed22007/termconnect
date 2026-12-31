/**
 * Faux moteur, pour voir et tester les écrans sans téléphone ni laptop.
 * Absent de la version publiée (voir src/main.ts et test/publication.test.ts).
 *
 * Dans la console du navigateur ou dans un test : `faux.regler({ lien: 'reconnexion' })`,
 * `faux.echouer('lister', 'acces_refuse')`, `faux.verrouiller()`, etc.
 * `window.fauxDepart` (avant le chargement) change le départ ; `auto: false` arrête la démonstration.
 */
import type {
  Appairage,
  CodeErreur,
  Element,
  Etat,
  Evenements,
  Moteur,
  Terminal,
  Transfert,
} from '../src/moteur.ts';
import { depuisBase64, texteVersBase64, versBase64 } from '../src/octets.ts';
import type { Telephone } from '../src/telephone.ts';

interface Depart {
  auto?: boolean;
  etat?: Partial<Omit<Etat, 'verrou'>> & { verrou?: Partial<Etat['verrou']> };
  code?: string;
}

declare global {
  interface Window {
    fauxDepart?: Depart;
    faux: typeof faux;
  }
}

const depart = window.fauxDepart ?? {};
const auto = depart.auto ?? true;
const pause = (ms: number) => new Promise<void>((suite) => setTimeout(suite, ms));

let etat: Etat = {
  laptop: null,
  lien: 'deconnecte',
  erreur: null,
  delai: 300,
  version: '0.0.0-essai',
  ...depart.etat,
  verrou: { codeCree: false, ouvert: false, empreinteActive: false, empreintePossible: true, ...depart.etat?.verrou },
};
let code = depart.code ?? '123456';
let mauvais = 0;
let numero = 10;

const MAINTENANT = Math.floor(Date.now() / 1000);
const dossier = (nom: string): Element => ({ nom, type: 'dossier', taille: 4096, date: MAINTENANT - 86_400 * 40 });
const fichier = (nom: string, taille: number, age = 0): Element => ({ nom, type: 'fichier', taille, date: MAINTENANT - age });

const disque: Record<string, Element[]> = {
  '/': [dossier('etc'), dossier('home'), dossier('root')],
  '/etc': [fichier('hosts', 220, 9e6), fichier('fstab', 654, 9e6)],
  '/home': [dossier('mohamed')],
  '/home/mohamed': [
    fichier('notes.md', 6200, 3600 * 30),
    dossier('Documents'),
    dossier('Images'),
    dossier('Vide'),
    fichier('.bashrc', 3771, 9e6),
    fichier('rapport.pdf', 2_400_000, 60),
    fichier('sauvegarde.tar.gz', 840_000_000, 86_400 * 400),
    { nom: 'prise', type: 'autre', taille: 0, date: MAINTENANT },
  ],
  '/home/mohamed/Documents': [dossier('Cours'), fichier('budget.ods', 38_000, 9e5)],
  '/home/mohamed/Documents/Cours': [],
  '/home/mohamed/Images': [fichier('IMG_2041.jpg', 3_100_000, 5000)],
  '/home/mohamed/Vide': [],
};
const interdits = new Set(['/root']);

let terminaux: Terminal[] = [
  { id: '$1', nom: 'projet', dossier: '/home/mohamed/projets/site', commande: 'npm', libre: false, attaches: 1 },
  { id: '$2', nom: 'bash', dossier: '/home/mohamed', commande: 'bash', libre: true, attaches: 1 },
];
let canal: { nom: string; id: string } | null = null;
let passe = { plein: false, texte: Array.from({ length: 200 }, (_, i) => `ancienne ligne ${i + 1}`).join('\n') };
const transferts = new Map<string, Transfert>();

const ecoutes: { [K in keyof Evenements]?: Set<(e: Evenements[K]) => void> } = {};
function emettre<K extends keyof Evenements>(nom: K, e: Evenements[K]): void {
  // Comme le vrai pont : une copie, et jamais dans l'appel en cours.
  const copie = structuredClone(e);
  queueMicrotask(() => ecoutes[nom]?.forEach((suite) => suite(copie)));
}

class Refus extends Error {
  code: CodeErreur;
  data?: unknown;
  constructor(code: CodeErreur, data?: unknown) {
    super(code);
    this.code = code;
    this.data = data;
  }
}

type Methode = Exclude<keyof Moteur, 'addListener'>;
const refusPrevus = new Map<string, Refus[]>();
const retards = new Map<string, Promise<void>>();
const appels: { methode: string; options: unknown }[] = [];

function regler(e: Partial<Etat>): void {
  etat = { ...etat, ...e };
  emettre('etat', etat);
}
const reglerVerrou = (v: Partial<Etat['verrou']>) => regler({ verrou: { ...etat.verrou, ...v } });
const listeChangee = () => emettre('terminaux', { terminaux });
const exigerLien = () => {
  if (etat.lien !== 'connecte') throw new Refus('non_connecte');
};
const ecrireSortie = (texte: string) => {
  if (canal) emettre('sortie', { canal: canal.nom, donnees: texteVersBase64(texte) });
};

async function avancer(t: Transfert): Promise<void> {
  while (auto && t.etat === 'en_cours') {
    await pause(200);
    if (t.etat !== 'en_cours') return;
    if (etat.lien !== 'connecte') continue;
    t.octets = Math.min(t.taille, t.octets + Math.ceil(t.taille / 25));
    if (t.octets === t.taille) t.etat = 'fini';
    emettre('transfert', t);
  }
}
function lancer(sens: Transfert['sens'], nom: string, taille: number): string {
  const t: Transfert = { id: `t${++numero}`, sens, nom, octets: 0, taille, etat: 'en_cours' };
  transferts.set(t.id, t);
  emettre('transfert', t);
  void avancer(t);
  return t.id;
}

const methodes: Omit<Moteur, 'addListener'> = {
  etat: async () => structuredClone(etat),
  async creerCode(o) {
    code = o.code;
    reglerVerrou({ codeCree: true, ouvert: true, empreinteActive: o.empreinte });
  },
  async ouvrirAvecCode(o) {
    if (o.code !== code) {
      if (++mauvais >= 5) throw new Refus('attendre', { secondes: 30 });
      throw new Refus('mauvais_code');
    }
    mauvais = 0;
    reglerVerrou({ ouvert: true });
  },
  async ouvrirAvecEmpreinte() {
    if (!auto) return new Promise(() => {});
    await pause(1500);
    reglerVerrou({ ouvert: true });
  },
  async toutEffacer() {
    transferts.clear();
    regler({
      laptop: null,
      lien: 'deconnecte',
      erreur: null,
      verrou: { ...etat.verrou, codeCree: false, ouvert: false, empreinteActive: false },
    });
  },

  async appairer(o) {
    if (!o.texte.startsWith('TC1:')) throw new Refus(o.texte.startsWith('TC') ? 'version' : 'pas_term_connect');
    emettre('appairage', { etape: 'recherche' });
    if (!auto) return;
    void (async () => {
      await pause(1500);
      emettre('appairage', { etape: 'code', code: '0427' });
      await pause(3000);
      regler({ laptop: 'mohamed-laptop' });
      emettre('appairage', { etape: 'ajoute', laptop: 'mohamed-laptop' });
    })();
  },
  async annulerAppairage() {},

  async connecter() {
    regler({ lien: 'connexion', erreur: null });
    if (!auto) return;
    void pause(900).then(() => {
      if (etat.lien === 'connexion') regler({ lien: 'connecte' });
    });
  },
  async deconnecter() {
    regler({ lien: 'deconnecte', erreur: null });
  },
  async reglerDelai(o) {
    regler({ delai: o.secondes });
  },

  async terminaux() {
    exigerLien();
    return structuredClone({ terminaux });
  },
  async creerTerminal() {
    exigerLien();
    const id = `$${++numero}`;
    terminaux = [...terminaux, { id, nom: `terminal-${numero}`, dossier: '/home/mohamed', commande: 'bash', libre: true, attaches: 0 }];
    listeChangee();
    return { id };
  },
  async fermerTerminal(o) {
    exigerLien();
    const t = terminaux.find((x) => x.id === o.id);
    if (!t) throw new Refus('introuvable');
    if (!t.libre && !o.forcer) throw new Refus('commande_en_cours', { commande: t.commande });
    terminaux = terminaux.filter((x) => x !== t);
    listeChangee();
    if (canal?.id === o.id) faux.fermerCanal('terminal_ferme');
  },
  async ouvrirTerminal(o) {
    exigerLien();
    if (!terminaux.some((t) => t.id === o.id)) throw new Refus('introuvable');
    canal = { nom: `c${++numero}`, id: o.id };
    // Le contenu part avant la réponse, comme cela peut arriver avec le vrai pont.
    ecrireSortie('\x1b[?1049h\x1b[H\x1b[1;32mmohamed@laptop\x1b[0m:\x1b[1;34m~/projets/site\x1b[0m$ ls\r\nindex.html  package.json  src  été\r\n$ ');
    await pause(5);
    return { canal: canal.nom };
  },
  async ecrire(o) {
    exigerLien();
    if (auto) ecrireSortie(new TextDecoder().decode(depuisBase64(o.donnees)).replaceAll('\r', '\r\n$ ').replaceAll('\x7f', '\b \b'));
  },
  async redimensionner() {},
  async historique() {
    exigerLien();
    if (passe.plein || !passe.texte) return { plein: passe.plein, lignes: '' };
    const flux = new Blob([passe.texte]).stream().pipeThrough(new CompressionStream('gzip'));
    return { plein: false, lignes: versBase64(new Uint8Array(await new Response(flux).arrayBuffer())) };
  },
  async detacher() {
    canal = null;
  },

  async lister(o) {
    exigerLien();
    const chemin = o.chemin ?? '/home/mohamed';
    if (interdits.has(chemin)) throw new Refus('acces_refuse');
    const elements = disque[chemin];
    if (!elements) throw new Refus('introuvable');
    return structuredClone({ chemin, elements });
  },
  async telecharger(o) {
    exigerLien();
    const coupe = o.chemin.lastIndexOf('/');
    const nom = o.chemin.slice(coupe + 1);
    const f = disque[o.chemin.slice(0, coupe) || '/']?.find((x) => x.nom === nom);
    if (!f) throw new Refus('introuvable');
    return { id: lancer('vers_telephone', nom, f.taille) };
  },
  async envoyer() {
    exigerLien();
    return { id: lancer('vers_laptop', 'IMG_2042.jpg', 3_400_000) };
  },
  async transferts() {
    return structuredClone({ transferts: [...transferts.values()] });
  },
  async annulerTransfert(o) {
    const t = transferts.get(o.id);
    if (!t || t.etat !== 'en_cours') throw new Refus('introuvable');
    faux.transfert({ ...t, etat: 'annule' });
  },
};

const moteur = {
  async addListener<K extends keyof Evenements>(nom: K, suite: (e: Evenements[K]) => void) {
    const liste = ((ecoutes[nom] as Set<(e: Evenements[K]) => void> | undefined) ??= new Set() as never)!;
    liste.add(suite);
    return { remove: async () => void liste.delete(suite) };
  },
} as Moteur;
for (const [nom, action] of Object.entries(methodes)) {
  (moteur as unknown as Record<string, unknown>)[nom] = async (options?: unknown) => {
    appels.push({ methode: nom, options: structuredClone(options) });
    await (retards.get(nom) ?? pause(1));
    const refus = refusPrevus.get(nom)?.shift();
    if (refus) throw refus;
    return (action as (o?: unknown) => Promise<unknown>)(options);
  };
}

let retour = () => {};
let reponseScanner: Awaited<ReturnType<Telephone['scanner']>> = { texte: 'TC1:{}' };
const telephone: Telephone = {
  async scanner() {
    await pause(1);
    return reponseScanner;
  },
  surRetour(suite) {
    retour = suite;
  },
  async reduire() {
    appels.push({ methode: 'reduire', options: undefined });
  },
};

export const faux = {
  moteur,
  telephone,
  /** Tout ce que les écrans ont demandé. */
  appels,
  regler,
  /** Comme après 1 minute en arrière-plan. */
  verrouiller: () => reglerVerrou({ ouvert: false }),
  /** Le prochain appel de cette méthode sera refusé. */
  echouer(methode: Methode, raison: CodeErreur, data?: unknown) {
    refusPrevus.set(methode, [...(refusPrevus.get(methode) ?? []), new Refus(raison, data)]);
  },
  /** Bloque une méthode. Renvoie la fonction qui la laisse répondre. */
  retenir(methode: Methode): () => void {
    let laisser = () => {};
    retards.set(methode, new Promise((suite) => (laisser = suite)));
    return () => {
      retards.delete(methode);
      laisser();
    };
  },
  appairage: (a: Appairage) => emettre('appairage', a),
  terminauxSont(liste: Terminal[]) {
    terminaux = liste;
    listeChangee();
  },
  sortie: ecrireSortie,
  historiqueEst(texte: string, plein = false) {
    passe = { plein, texte };
    ecrireSortie('\x1b[0m');
  },
  fermerCanal(raison: CodeErreur) {
    if (canal) emettre('canalFerme', { canal: canal.nom, raison });
    canal = null;
  },
  transfert(t: Transfert) {
    const connu = transferts.get(t.id);
    if (connu) Object.assign(connu, t);
    else transferts.set(t.id, t);
    emettre('transfert', t);
  },
  dossier(chemin: string, elements: Element[]) {
    disque[chemin] = elements;
  },
  qr(reponse: typeof reponseScanner) {
    reponseScanner = reponse;
  },
  retour: () => retour(),
};
window.faux = faux;
