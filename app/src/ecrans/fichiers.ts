import { rejet, type Contexte, type Ecran } from '../app.ts';
import { bouton, el, icone } from '../dom.ts';
import type { Element as Fichier, EtatLien } from '../moteur.ts';
import { date, ERREURS, joindre, nomDe, parent, propre, taille, trier } from '../textes.ts';
import { cadre } from './cadre.ts';
import { transferts } from './transferts.ts';

const DOSSIER = 'M3 7h10l3 4h13v15H3z';
const FICHIER = 'M7 3h12l6 6v20H7z';

function dessin(type: Fichier['type']): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('dessin', type);
  const trait = document.createElementNS(ns, 'path');
  trait.setAttribute('d', type === 'dossier' ? DOSSIER : FICHIER);
  svg.append(trait);
  return svg;
}

export function fichiers(ctx: Contexte): Ecran {
  const chemin = el('bdi', 'chemin mono');
  const contenu = el('div', 'contenu', el('p', 'panneau', 'Chargement…'));
  /** Fichiers cochés, avec leur ligne. */
  const choisis = new Map<string, HTMLButtonElement>();
  let lancement = false;
  let lien: EtatLien | null = null;
  let lecture = 0;
  /** Dossier affiché. Null avant la première lecture. */
  let ici: string | null = null;

  const boutonTransferts = bouton('Transferts', 'pastille', () => ctx.aller(transferts));
  const telecharger = bouton('Télécharger', 'bouton', () => void toutTelecharger());
  const envoyer = bouton('Envoyer ici', 'bouton second', () => void choisirEtEnvoyer());
  const c = cadre(ctx, {
    onglet: 'fichiers',
    titre: 'Fichiers',
    sousTitre: chemin,
    action: boutonTransferts,
    contenu,
    pied: el('div', 'actions deux', telecharger, envoyer),
  });

  function boutons(): void {
    const enCours = [...ctx.transferts.values()].filter((t) => t.etat === 'en_cours').length;
    boutonTransferts.textContent = enCours ? `Transferts (${enCours})` : 'Transferts';
    telecharger.textContent = choisis.size ? `Télécharger (${choisis.size})` : 'Télécharger';
    telecharger.disabled = lancement || choisis.size === 0;
    envoyer.disabled = ici === null;
  }

  function ligne(f: Fichier): HTMLLIElement {
    const nom = el('bdi', 'fort', propre(f.nom));
    const detail = [f.type === 'dossier' ? 'Dossier' : taille(f.taille), date(f.date)].join(', ');
    const b = bouton(dessin(f.type), 'ligne fichier', () => {
      if (f.type === 'dossier') return void ouvrir(joindre(ici!, f.nom));
      if (!choisis.delete(f.nom)) choisis.set(f.nom, b);
      b.setAttribute('aria-pressed', String(choisis.has(f.nom)));
      boutons();
    });
    b.append(el('span', 'textes', nom, el('span', 'fin', f.type === 'autre' ? 'Élément spécial' : detail)));
    if (f.type === 'fichier') {
      b.setAttribute('aria-pressed', 'false');
      b.append(el('span', 'choisi', icone('coche', 18)));
    } else if (f.type === 'autre') b.disabled = true;
    return el('li', {}, b);
  }

  function montrer(dossier: string, elements: Fichier[]): void {
    ici = dossier;
    ctx.memoire.chemin = dossier;
    choisis.clear();
    const perso = ctx.memoire.personnel;
    c.titre.textContent = dossier === perso ? 'Dossier personnel' : dossier === '/' ? 'Racine du laptop' : propre(nomDe(dossier));
    chemin.textContent = propre(dossier);
    const liste = el('ul', 'liste');
    if (dossier !== '/') {
      const remonter = bouton(icone('haut', 28), 'ligne fichier', () => void ouvrir(parent(dossier)));
      remonter.append(el('span', 'textes', el('span', 'fort', 'Dossier parent')));
      liste.append(el('li', {}, remonter));
    }
    liste.append(...trier(elements).map(ligne));
    contenu.replaceChildren(liste);
    if (!elements.length) contenu.append(el('div', 'panneau', el('h2', {}, 'Dossier vide')));
    contenu.parentElement?.scrollTo(0, 0);
    boutons();
  }

  /** Sans chemin : le dossier personnel. En cas d'erreur, l'écran reste où il est. */
  async function ouvrir(cible?: string): Promise<void> {
    const numero = ++lecture;
    contenu.setAttribute('aria-busy', 'true');
    try {
      const recu = await ctx.moteur.lister(cible === undefined ? {} : { chemin: cible });
      if (!ctx.actif || numero !== lecture) return;
      if (cible === undefined) ctx.memoire.personnel = recu.chemin;
      const deplace = ici !== null && ici !== recu.chemin;
      montrer(recu.chemin, recu.elements);
      if (deplace) c.titre.focus();
    } catch (e) {
      if (!ctx.actif || numero !== lecture) return;
      const { code } = rejet(e);
      // Le dossier gardé en mémoire a pu disparaître : revenir au dossier personnel.
      if (ici === null && cible !== undefined && code !== 'non_connecte') {
        delete ctx.memoire.chemin;
        return void ouvrir();
      }
      ctx.message(ERREURS[code]);
      if (ici === null) {
        contenu.replaceChildren(
          el('div', 'panneau', el('h2', {}, ERREURS[code]), bouton('Recharger', 'bouton second', () => void ouvrir(cible))),
        );
      }
    } finally {
      if (numero === lecture) contenu.removeAttribute('aria-busy');
    }
  }

  async function toutTelecharger(): Promise<void> {
    const dossier = ici!;
    lancement = true;
    boutons();
    for (const [nom, ligne] of [...choisis]) {
      const chemin = joindre(dossier, nom);
      try {
        const { id } = await ctx.moteur.telecharger({ chemin });
        ctx.memoire.origines.set(id, { sens: 'vers_telephone', chemin });
        // Déjà lancé : un nouvel appui ne doit pas le reprendre.
        choisis.delete(nom);
        ligne.setAttribute('aria-pressed', 'false');
        boutons();
      } catch (e) {
        const { code } = rejet(e);
        const raison = code === 'plus_de_place' ? 'Pas assez de place sur le téléphone' : ERREURS[code];
        ctx.message(`${raison} : ${propre(nom)}`);
        lancement = false;
        boutons();
        return;
      }
    }
    ctx.aller(transferts);
  }

  async function choisirEtEnvoyer(): Promise<void> {
    const dossier = ici!;
    envoyer.disabled = true;
    try {
      const { id } = await ctx.moteur.envoyer({ dossier });
      // Android enlève les champs null : id est alors absent.
      if (!id) return;
      ctx.memoire.origines.set(id, { sens: 'vers_laptop', chemin: dossier });
      ctx.aller(transferts);
    } catch (e) {
      const { code } = rejet(e);
      ctx.message(code === 'plus_de_place' ? 'Plus assez de place sur le laptop' : ERREURS[code]);
    } finally {
      boutons();
    }
  }

  ctx.sur('transfert', (t) => {
    boutons();
    // Un fichier vient d'arriver dans le dossier affiché.
    if (t.etat === 'fini' && ctx.memoire.origines.get(t.id)?.chemin === ici && !choisis.size) void ouvrir(ici!);
  });

  function etat(e = ctx.etat): void {
    c.maj(e);
    if (e.lien === 'connecte' && lien !== 'connecte' && ici === null) void premier();
    lien = e.lien;
  }

  async function premier(): Promise<void> {
    // Le chemin du dossier personnel n'est connu qu'en le lisant.
    if (ctx.memoire.personnel === undefined) await ouvrir();
    else await ouvrir(ctx.memoire.chemin ?? ctx.memoire.personnel);
  }

  boutons();
  etat();
  return {
    element: c.element,
    etat,
    retour() {
      if (ici === null || ici === '/' || ici === ctx.memoire.personnel || ctx.etat.lien !== 'connecte') return false;
      void ouvrir(parent(ici));
      return true;
    },
  };
}
