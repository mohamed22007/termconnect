import type { Contexte, Ecran } from '../app.ts';
import { el, titre } from '../dom.ts';

/** Écran provisoire. */
export const appairage = (_: Contexte): Ecran => ({ element: el('main', 'plein', titre('Ajouter un laptop')) });
