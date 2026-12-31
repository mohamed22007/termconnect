import type { Contexte, Ecran } from '../app.ts';
import { el } from '../dom.ts';
import { cadre } from './cadre.ts';

/** Écran provisoire. */
export function fichiers(ctx: Contexte): Ecran {
  const c = cadre(ctx, { onglet: 'fichiers', titre: 'Fichiers', contenu: el('div'), pied: el('div') });
  c.maj(ctx.etat);
  return { element: c.element, etat: c.maj };
}
