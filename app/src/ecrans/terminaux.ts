import { rejet, type Contexte, type Ecran } from '../app.ts';
import { bouton, el, icone } from '../dom.ts';
import type { EtatLien, Terminal } from '../moteur.ts';
import { ERREURS, propre } from '../textes.ts';
import { cadre } from './cadre.ts';
import { terminal } from './terminal.ts';

/** Ferme un terminal. Si une commande tourne, la nomme et demande d'abord. */
export async function fermerTerminal(ctx: Contexte, id: string): Promise<void> {
  try {
    try {
      await ctx.moteur.fermerTerminal({ id });
    } catch (e) {
      const { code, data } = rejet(e);
      if (code !== 'commande_en_cours') throw e;
      const oui = await ctx.demander({
        titre: 'Fermer ce terminal ?',
        texte: `La commande «\u00a0${propre(data?.commande ?? 'inconnue')}\u00a0» est en cours. Elle sera arrêtée.`,
        oui: 'Fermer',
      });
      if (oui) await ctx.moteur.fermerTerminal({ id, forcer: true });
    }
  } catch (e) {
    ctx.message(ERREURS[rejet(e).code]);
  }
}

export function terminaux(ctx: Contexte): Ecran {
  const liste = el('ul', 'liste');
  const vide = el('div', 'panneau', el('h2', {}, 'Aucun terminal'), el('p', {}, 'Créez un terminal ici, ou ouvrez-en un nouveau sur le laptop. Ceux ouverts avant « termconnect setup » ne sont pas partagés.'));
  const contenu = el('div', 'contenu', el('p', 'panneau', 'Chargement…'));
  const lignes = new Map<string, { element: HTMLLIElement; maj(t: Terminal): void }>();
  let lien: EtatLien | null = null;

  function ligne(id: string) {
    const nom = el('bdi', 'fort mono');
    const dossier = el('bdi', 'mono fin');
    const commande = el('bdi');
    const entrer = bouton('', 'ligne', () => ctx.aller(terminal(id, nom.textContent!)));
    entrer.append(nom, dossier, commande);
    const fermer = bouton(icone('fermer'), 'rond-bouton clair', () => void fermerTerminal(ctx, id));
    return {
      element: el('li', {}, entrer, fermer),
      maj(t: Terminal) {
        nom.textContent = propre(t.nom);
        dossier.textContent = propre(t.dossier);
        commande.textContent = t.libre ? `${propre(t.commande)}, libre` : propre(t.commande);
        commande.classList.toggle('active', !t.libre);
        fermer.setAttribute('aria-label', `Fermer ${propre(t.nom)}`);
      },
    };
  }

  function montrer(recus: Terminal[]): void {
    for (const [id, l] of lignes) {
      if (recus.some((t) => t.id === id)) continue;
      l.element.remove();
      lignes.delete(id);
    }
    recus.forEach((t, i) => {
      let l = lignes.get(t.id);
      if (!l) lignes.set(t.id, (l = ligne(t.id)));
      l.maj(t);
      // Ne déplacer que si nécessaire, pour garder le focus.
      if (liste.children[i] !== l.element) liste.insertBefore(l.element, liste.children[i] ?? null);
    });
    const montre = recus.length ? liste : vide;
    if (contenu.firstChild !== montre) contenu.replaceChildren(montre);
  }

  async function charger(): Promise<void> {
    const depart = ++lectures;
    try {
      const { terminaux: recus } = await ctx.moteur.terminaux();
      // Un événement plus récent est peut-être arrivé pendant la lecture.
      if (ctx.actif && depart === lectures) montrer(recus);
    } catch (e) {
      if (!ctx.actif || depart !== lectures) return;
      contenu.replaceChildren(
        el('div', 'panneau', el('h2', {}, ERREURS[rejet(e).code]), bouton('Recharger', 'bouton second', () => void charger())),
      );
    }
  }
  let lectures = 0;

  ctx.sur('terminaux', (e) => {
    lectures++;
    montrer(e.terminaux);
  });

  const nouveau = bouton('Nouveau terminal', 'bouton', async () => {
    if (ctx.etat.lien !== 'connecte') return ctx.message(ERREURS.non_connecte);
    nouveau.disabled = true;
    try {
      const { id } = await ctx.moteur.creerTerminal();
      ctx.aller(terminal(id, 'Nouveau terminal'));
    } catch (e) {
      ctx.message(ERREURS[rejet(e).code]);
    } finally {
      nouveau.disabled = false;
    }
  });

  const c = cadre(ctx, { onglet: 'terminaux', titre: 'Terminaux', contenu, pied: el('div', 'actions', nouveau) });

  function etat(e = ctx.etat): void {
    c.maj(e);
    // Reste actif : il explique alors « Non connecté ».
    nouveau.classList.toggle('second', e.lien !== 'connecte');
    if (e.lien === 'connecte' && lien !== 'connecte') void charger();
    lien = e.lien;
  }
  etat();
  return { element: c.element, etat };
}
