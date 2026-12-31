import type { Famille } from './reseau.ts';

export const RESEAUX = ['4G/5G', 'Box Bouygues', 'Autre box'] as const;
export type NomReseau = (typeof RESEAUX)[number];

export interface Essai {
  id: string;
  date: string; // ISO
  ici: NomReseau;
  autre: NomReseau | null; // inconnu si le rendez-vous a échoué
  resultat: 'Connecté' | 'Bloqué' | 'Rendez-vous impossible';
  famille: Famille | null;
  memeReseau: boolean;
}

export const OBJECTIF = 10;
const TAUX = 0.9;

export function estReseau(nom: unknown): nom is NomReseau {
  return RESEAUX.includes(nom as NomReseau);
}

/** La porte concerne seulement la 4G/5G vers la box Bouygues, sur deux réseaux différents. */
export function compte(e: Essai): boolean {
  if (e.memeReseau) return false;
  if (e.autre === null) return e.ici === '4G/5G';
  return [e.ici, e.autre].includes('4G/5G') && [e.ici, e.autre].includes('Box Bouygues');
}

const jour = (date: string) => new Date(date).toLocaleDateString('fr-FR');

export interface Bilan {
  total: number;
  reussis: number;
  jours: number;
  verdict: 'en-cours' | 'reussi' | 'echoue';
}

export function bilan(essais: Essai[]): Bilan {
  const retenus = essais.filter(compte);
  const reussis = retenus.filter((e) => e.resultat === 'Connecté').length;
  const total = retenus.length;
  return {
    total,
    reussis,
    jours: new Set(retenus.map((e) => jour(e.date))).size,
    verdict: total < OBJECTIF ? 'en-cours' : reussis / total >= TAUX ? 'reussi' : 'echoue',
  };
}

export function colonnes(e: Essai): string[] {
  const date = new Date(e.date).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  return [
    date,
    e.resultat,
    e.famille ?? '-',
    `${e.ici} → ${e.autre ?? 'inconnu'}`,
    compte(e) ? 'oui' : 'non',
  ];
}

export const TITRES = ['Date', 'Résultat', 'IP', 'Réseaux', 'Compte'];

/** Tableau à coller dans les notes : il ne contient aucune adresse. */
export function texteTableau(essais: Essai[]): string {
  const ligne = (c: string[]) => `| ${c.join(' | ')} |`;
  const { total, reussis, jours } = bilan(essais);
  return [
    ligne(TITRES),
    ligne(TITRES.map(() => '---')),
    ...essais.map((e) => ligne(colonnes(e))),
    '',
    `Total : ${reussis} réussis sur ${total}, sur ${jours} jour(s).`,
  ].join('\n');
}

const CLE = 'termconnect-essais';

export function charger(stockage: Pick<Storage, 'getItem'>): Essai[] {
  try {
    const lu: unknown = JSON.parse(stockage.getItem(CLE) ?? '[]');
    return Array.isArray(lu) ? (lu as Essai[]) : [];
  } catch {
    return [];
  }
}

export function sauver(stockage: Pick<Storage, 'setItem'>, essais: Essai[]): void {
  stockage.setItem(CLE, JSON.stringify(essais));
}

/** Ajoute un essai, ou complète celui qui a le même identifiant. */
export function noter(essais: Essai[], essai: Essai): Essai[] {
  const i = essais.findIndex((e) => e.id === essai.id);
  if (i < 0) return [...essais, essai];
  return essais.map((e, j) => (j === i ? { ...essai, date: e.date } : e));
}
