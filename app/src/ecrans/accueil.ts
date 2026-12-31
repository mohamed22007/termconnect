import type { Contexte, Ecran } from '../app.ts';
import { el, titre } from '../dom.ts';

/** Écran provisoire. */
export const accueil = (_: Contexte): Ecran => ({ element: el('main', 'plein', titre('Term Connect')) });
