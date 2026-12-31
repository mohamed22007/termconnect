import { rejet, type Contexte, type Ecran } from '../app.ts';
import { bouton, el } from '../dom.ts';
import type { Etat } from '../moteur.ts';
import { ERREURS, propre } from '../textes.ts';
import { accueil } from './accueil.ts';
import { enteteRetour, ligneLien, reessayer } from './cadre.ts';

const MINUTES = [1, 5, 10, 15, 30, 60];

export function parametres(ctx: Contexte): Ecran {
  const lien = ligneLien();
  const choix = el('select', { attributs: { id: 'delai', 'aria-describedby': 'aide-delai' } });
  const connexion = bouton('', 'bouton second', () => {
    if (ctx.etat.lien === 'deconnecte') return reessayer(ctx);
    ctx.moteur.deconnecter().catch((e) => ctx.message(ERREURS[rejet(e).code]));
  });

  function maj(etat: Etat): void {
    lien.maj(etat);
    connexion.textContent = etat.lien === 'deconnecte' ? 'Se connecter' : 'Se déconnecter';
    const minutes = etat.delai / 60;
    const liste = MINUTES.includes(minutes) ? MINUTES : [...MINUTES, minutes].sort((a, b) => a - b);
    choix.replaceChildren(
      ...liste.map((m) => el('option', { attributs: { value: String(m) } }, `${Number(m.toFixed(1))} minute${m >= 2 ? 's' : ''}`)),
    );
    choix.value = String(minutes);
  }

  choix.addEventListener('change', async () => {
    const minutes = Number(choix.value);
    try {
      await ctx.moteur.reglerDelai({ secondes: minutes * 60 });
      await ctx.relire();
      ctx.message('Durée enregistrée');
    } catch (e) {
      ctx.message(ERREURS[rejet(e).code]);
      if (ctx.actif) maj(ctx.etat);
    }
  });

  async function supprimer(): Promise<void> {
    const oui = await ctx.demander({
      titre: 'Supprimer ce laptop ?',
      texte: `L'app va oublier ${propre(ctx.etat.laptop ?? 'ce laptop')}, sa clé et votre code. Il faudra créer un nouveau code, puis scanner un nouveau QR code.`,
      oui: 'Supprimer',
    });
    if (!oui) return;
    try {
      await ctx.moteur.toutEffacer();
      await ctx.relire();
    } catch (e) {
      ctx.message(ERREURS[rejet(e).code]);
    }
  }

  maj(ctx.etat);
  return {
    element: el(
      'div',
      'cadre',
      enteteRetour(ctx, 'Paramètres'),
      el(
        'main',
        'corps reglages',
        el('section', {}, el('h2', {}, 'Laptop'), lien.element, connexion),
        el(
          'section',
          {},
          el('h2', {}, 'Reconnexion'),
          el('label', { attributs: { for: 'delai' } }, 'Durée des essais après une coupure'),
          choix,
          el('p', { classe: 'aide', attributs: { id: 'aide-delai' } }, "Ensuite, la session s'arrête. Le bouton «\u00a0Réessayer\u00a0» permet de revenir, sans nouveau QR code."),
        ),
        el(
          'section',
          {},
          el('h2', {}, 'Supprimer'),
          el('p', 'aide', 'Efface le laptop, sa clé et votre code de ce téléphone.'),
          bouton('Supprimer ce laptop', 'bouton danger', () => void supprimer()),
        ),
        el('p', 'version', `Term Connect, version ${ctx.etat.version}`),
      ),
    ),
    etat: maj,
    retour() {
      ctx.aller(accueil);
      return true;
    },
  };
}
