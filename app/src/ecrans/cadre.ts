import type { Contexte } from '../app.ts';
import { rejet } from '../app.ts';
import { bouton, el, icone, titre } from '../dom.ts';
import type { Etat } from '../moteur.ts';
import { ERREURS, erreurConnexion, propre } from '../textes.ts';
import { accueil } from './accueil.ts';
import { parametres } from './parametres.ts';

const LIENS = { connecte: 'Connecté', connexion: 'Connexion…', reconnexion: 'Reconnexion…', deconnecte: 'Déconnecté' };

/** Ligne « nom du laptop, Connecté ». */
export function ligneLien(): { element: HTMLElement; maj(etat: Etat): void } {
  const nom = el('bdi', 'nom');
  const mot = el('span');
  const element = el(
    'p',
    { classe: 'lien-laptop', attributs: { role: 'status' } },
    el('span', { classe: 'point', attributs: { 'aria-hidden': 'true' } }),
    nom,
    mot,
  );
  return {
    element,
    maj(etat) {
      element.dataset.lien = etat.lien;
      const texte = propre(etat.laptop ?? '');
      // Écrire le même texte ferait parler TalkBack pour rien.
      if (nom.textContent !== texte) nom.textContent = texte;
      if (mot.textContent !== LIENS[etat.lien]) mot.textContent = LIENS[etat.lien];
    },
  };
}

export const reessayer = (ctx: Contexte): void => {
  ctx.moteur.connecter().catch((e) => ctx.message(ERREURS[rejet(e).code]));
};

/** Ce qui remplace la liste quand le laptop n'est pas joint. Null si la liste peut rester. */
function panneauLien(ctx: Contexte, etat: Etat): HTMLElement | null {
  if (etat.lien === 'connexion') {
    return el(
      'div',
      'panneau',
      el('div', { classe: 'roue', attributs: { 'aria-hidden': 'true' } }),
      el('h2', {}, 'Connexion au laptop…'),
    );
  }
  if (etat.lien !== 'deconnecte') return null;
  const { titre: quoi, detail } = erreurConnexion(etat.erreur);
  return el(
    'div',
    { classe: 'panneau', attributs: { role: 'alert' } },
    el('div', 'rond alerte', icone('alerte', 40)),
    el('h2', {}, quoi),
    el('p', {}, detail),
    bouton('Réessayer', 'bouton', () => reessayer(ctx)),
  );
}

export interface Cadre {
  element: HTMLElement;
  titre: HTMLHeadingElement;
  maj(etat: Etat): void;
}

/** Cadre commun des onglets : état du lien en haut, onglets en bas. */
export function cadre(
  ctx: Contexte,
  options: {
    onglet: 'terminaux' | 'fichiers';
    titre: string;
    sousTitre?: HTMLElement;
    /** Bouton à côté du titre. */
    action?: HTMLElement;
    contenu: HTMLElement;
    pied: HTMLElement;
  },
): Cadre {
  const lien = ligneLien();
  const entete = titre(options.titre);
  const zone = el('div', 'zone');
  let vu = '';

  const onglet = (nom: 'terminaux' | 'fichiers', texte: string) => {
    const b = bouton(texte, 'onglet', () => {
      if (nom === options.onglet) return;
      ctx.memoire.onglet = nom;
      ctx.aller(accueil);
    });
    if (nom === options.onglet) b.setAttribute('aria-current', 'page');
    return b;
  };

  return {
    titre: entete,
    element: el(
      'div',
      'cadre',
      el(
        'header',
        {},
        el(
          'div',
          'haut',
          lien.element,
          bouton(icone('reglages'), 'rond-bouton', () => ctx.aller(parametres), { 'aria-label': 'Paramètres' }),
        ),
        el('div', 'titre', entete, options.action ?? null),
        options.sousTitre ?? null,
      ),
      el('main', 'corps', zone, options.pied),
      el('nav', { attributs: { 'aria-label': 'Onglets' } }, onglet('terminaux', 'Terminaux'), onglet('fichiers', 'Fichiers')),
    ),
    maj(etat) {
      lien.maj(etat);
      const cle = `${etat.lien} ${etat.erreur}`;
      if (cle === vu) return;
      vu = cle;
      zone.replaceChildren(panneauLien(ctx, etat) ?? options.contenu);
    },
  };
}

/** En-tête simple d'un écran ouvert par-dessus les onglets. */
export function enteteRetour(ctx: Contexte, texte: string): HTMLElement {
  return el(
    'header',
    'simple',
    bouton(icone('retour'), 'rond-bouton', () => ctx.aller(accueil), { 'aria-label': 'Retour' }),
    titre(texte),
  );
}
