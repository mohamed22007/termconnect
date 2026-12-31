import { rejet, type Contexte, type Ecran } from '../app.ts';
import { bouton, el, icone } from '../dom.ts';
import type { Transfert } from '../moteur.ts';
import { ERREURS, propre, taille } from '../textes.ts';
import { accueil } from './accueil.ts';
import { enteteRetour } from './cadre.ts';

/** La cause, avec l'appareil concerné. */
function cause(t: Transfert): string {
  const laptop = t.sens === 'vers_laptop';
  if (t.erreur === 'plus_de_place') return `Plus assez de place sur le ${laptop ? 'laptop' : 'téléphone'}`;
  if (t.erreur === 'acces_refuse') return laptop ? 'Accès refusé dans ce dossier du laptop' : 'Accès refusé à ce fichier';
  return ERREURS[t.erreur ?? 'interne'];
}

export function transferts(ctx: Contexte): Ecran {
  const actifs = el('div', 'cartes');
  const finis = el('ul', 'liste');
  const titreFinis = el('h2', {}, 'Derniers transferts');
  const vide = el('p', 'aide', 'Aucun transfert');
  const lignes = new Map<string, { etat: Transfert['etat']; element: HTMLElement; maj(t: Transfert): void }>();

  const relances = new Set<string>();

  async function recommencer(id: string): Promise<void> {
    const origine = ctx.memoire.origines.get(id);
    // Déjà en train de repartir : le deuxième appui ne fait rien.
    if (!origine || relances.has(id)) return;
    relances.add(id);
    try {
      const recu =
        origine.sens === 'vers_telephone'
          ? await ctx.moteur.telecharger({ chemin: origine.chemin })
          : await ctx.moteur.envoyer({ dossier: origine.chemin });
      if (!recu.id) return;
      ctx.memoire.origines.set(recu.id, origine);
      ctx.memoire.origines.delete(id);
      const ancien = ctx.transferts.get(id);
      if (ancien && ctx.actif) montrer(ancien);
    } catch (e) {
      ctx.message(ERREURS[rejet(e).code]);
    } finally {
      relances.delete(id);
    }
  }

  function enCours(t: Transfert) {
    const nom = propre(t.nom);
    const barre = el('div');
    const jauge = el(
      'div',
      { classe: 'jauge', attributs: { role: 'progressbar', 'aria-label': nom, 'aria-valuemin': '0', 'aria-valuemax': '100' } },
      barre,
    );
    const octets = el('span');
    const part = el('span');
    return {
      element: el(
        'section',
        'carte',
        el('h2', {}, el('bdi', {}, nom)),
        el('p', {}, t.sens === 'vers_telephone' ? 'Du laptop vers le téléphone' : 'Du téléphone vers le laptop'),
        jauge,
        el('div', 'mesures', octets, part),
        bouton('Annuler', 'bouton contour', () => {
          ctx.moteur.annulerTransfert({ id: t.id }).catch((e) => ctx.message(ERREURS[rejet(e).code]));
        }, { 'aria-label': `Annuler ${nom}` }),
      ),
      maj(n: Transfert) {
        const pourcent = n.taille > 0 ? Math.min(100, Math.floor((n.octets / n.taille) * 100)) : 0;
        barre.style.width = `${pourcent}%`;
        jauge.setAttribute('aria-valuenow', String(pourcent));
        octets.textContent = `${taille(n.octets)} sur ${taille(n.taille)}`;
        part.textContent = `${pourcent} %`;
      },
    };
  }

  function termine(t: Transfert) {
    const recu = t.sens === 'vers_telephone';
    const rate = t.etat === 'erreur';
    const texte = rate
      ? cause(t)
      : t.etat === 'annule'
        ? 'Annulé'
        : `${recu ? 'Dans Téléchargements' : 'Envoyé au laptop'}, ${taille(t.taille)}`;
    const relance = rate && ctx.memoire.origines.has(t.id);
    return {
      element: el(
        'li',
        rate ? 'rate' : '',
        icone(rate ? 'alerte' : t.etat === 'annule' ? 'fermer' : recu ? 'bas' : 'haut', 28),
        el('span', 'textes', el('bdi', 'fort', propre(t.nom)), el('span', 'fin', texte)),
        relance && bouton('Recommencer', 'bouton second court', () => void recommencer(t.id), { 'aria-label': `Recommencer ${propre(t.nom)} à zéro` }),
      ),
      maj() {},
    };
  }

  function montrer(t: Transfert): void {
    const ancienne = lignes.get(t.id);
    if (ancienne && t.etat === 'en_cours' && ancienne.etat === 'en_cours') return ancienne.maj(t);
    ancienne?.element.remove();
    const l = { ...(t.etat === 'en_cours' ? enCours(t) : termine(t)), etat: t.etat };
    lignes.set(t.id, l);
    l.maj(t);
    // Le plus récent en premier.
    (t.etat === 'en_cours' ? actifs : finis).prepend(l.element);
    vide.hidden = lignes.size > 0;
    titreFinis.hidden = finis.children.length === 0;
  }

  titreFinis.hidden = true;
  for (const t of ctx.transferts.values()) montrer(t);
  ctx.sur('transfert', montrer);
  // Après une relance de l'app, le moteur connaît encore les transferts.
  ctx.moteur
    .transferts()
    .then((r) => {
      if (ctx.actif) for (const t of r.transferts) if (!lignes.has(t.id)) montrer(t);
    })
    .catch(() => {});

  return {
    element: el(
      'div',
      'cadre',
      enteteRetour(ctx, 'Transferts'),
      el(
        'main',
        'corps transferts',
        actifs,
        titreFinis,
        finis,
        vide,
        el('div', 'astuce', el('p', {}, 'Depuis le laptop, envoyez un fichier ici :'), el('p', 'commande', 'termconnect send photo.jpg')),
      ),
    ),
    retour() {
      ctx.aller(accueil);
      return true;
    },
  };
}
