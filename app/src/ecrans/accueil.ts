import type { Contexte, Ecran } from '../app.ts';
import { fichiers } from './fichiers.ts';
import { terminaux } from './terminaux.ts';

/** Reprend le dernier onglet ouvert. */
export const accueil = (ctx: Contexte): Ecran =>
  ctx.memoire.onglet === 'fichiers' ? fichiers(ctx) : terminaux(ctx);
