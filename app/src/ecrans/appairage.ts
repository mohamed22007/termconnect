import { rejet, type Contexte, type Ecran } from '../app.ts';
import { bouton, el, icone, titre } from '../dom.ts';
import type { Appairage, CodeErreur } from '../moteur.ts';
import { ERREURS, erreurAppairage, propre } from '../textes.ts';

/** Ajouter un laptop : scanner, comparer les 4 chiffres, puis confirmer sur le laptop. */
export function appairage(ctx: Contexte): Ecran {
  const element = el('main', 'plein');
  let etape: 'depart' | Appairage['etape'] = 'depart';
  /** Le texte du QR code reste en mémoire seulement pour réessayer sans nouveau scan. */
  let texte = '';

  function montrer(haut: Node[], bas: Node[]): void {
    element.replaceChildren(el('div', 'centre', ...haut), el('div', 'pied', ...bas));
    element.querySelector('h1')!.focus();
  }

  function depart(probleme = ''): void {
    etape = 'depart';
    texte = '';
    montrer(
      [
        el('img', { attributs: { src: './logo.svg', alt: '', width: '96', height: '96' } }),
        titre('Scannez le QR code du laptop'),
        el('p', 'doux', 'Sur le laptop, tapez cette commande :'),
        el('p', 'commande', '$ termconnect pair'),
        el('p', { classe: 'erreur', attributs: { role: 'alert' } }, probleme),
      ],
      [
        el('p', 'doux petit', 'Le code sert une seule fois et expire après 5 minutes. Le laptop vous demandera de confirmer.'),
        bouton('Scanner le QR code', 'bouton', () => void scanner()),
      ],
    );
  }

  async function scanner(): Promise<void> {
    if (etape === 'recherche') return;
    etape = 'recherche';
    const lu = await ctx.telephone.scanner();
    if (!ctx.actif) return;
    if ('texte' in lu) {
      texte = lu.texte;
      await relier();
    } else if (lu.raison === 'camera') {
      depart("L'app n'a pas accès à l'appareil photo. Dans les paramètres d'Android, ouvrez Applications, Term Connect, Autorisations.");
    } else {
      depart(lu.raison === 'panne' ? "L'appareil photo n'a pas marché. Réessayez." : '');
    }
  }

  async function relier(): Promise<void> {
    recherche();
    try {
      await ctx.moteur.appairer({ texte });
    } catch (e) {
      // La raison peut aussi être déjà arrivée par l'événement.
      if (ctx.actif && etape !== 'erreur') echec(rejet(e).code);
    }
  }

  function annuler(): void {
    depart();
    ctx.moteur.annulerAppairage().catch(() => {});
  }

  function recherche(): void {
    etape = 'recherche';
    montrer(
      [el('div', { classe: 'roue', attributs: { 'aria-hidden': 'true' } }), titre('Recherche du laptop…'), el('p', 'doux', 'Laissez le QR code affiché sur le laptop.')],
      [bouton('Annuler', 'bouton sombre', annuler)],
    );
  }

  function comparer(code: string): void {
    etape = 'code';
    montrer(
      [
        titre('Comparez ce code'),
        el('p', { classe: 'chiffres', attributs: { 'aria-label': [...code].join(' '), role: 'img' } }, code),
        el('p', 'doux', 'Le laptop affiche-t-il les mêmes 4 chiffres ? Si oui, répondez oui sur le laptop. Sinon, répondez non.'),
      ],
      [bouton('Annuler', 'bouton sombre', annuler)],
    );
  }

  function ajoute(laptop: string): void {
    etape = 'ajoute';
    texte = '';
    montrer(
      [el('div', 'rond', icone('coche', 56)), titre('Laptop ajouté'), el('p', 'doux', el('bdi', {}, propre(laptop)))],
      [
        bouton('Continuer', 'bouton', () => {
          etape = 'depart';
          void ctx.relire().then(ctx.suite);
        }),
      ],
    );
  }

  function echec(code: CodeErreur): void {
    if (code === 'annule') return depart();
    etape = 'erreur';
    const { titre: quoi, detail, memeCode } = erreurAppairage(code);
    const rescanner = () => void scanner();
    montrer(
      [el('div', 'rond alerte', icone('alerte', 56)), titre(quoi), el('p', 'doux', detail)],
      memeCode && texte
        ? [bouton('Réessayer', 'bouton', () => void relier()), bouton('Scanner un autre code', 'bouton sombre', rescanner)]
        : [bouton('Scanner à nouveau', 'bouton', rescanner)],
    );
  }

  ctx.sur('appairage', (a) => {
    if (a.etape === 'recherche') {
      if (etape !== 'recherche') recherche();
    } else if (a.etape === 'code') comparer(a.code ?? '');
    else if (a.etape === 'ajoute') ajoute(a.laptop ?? '');
    else echec(a.erreur ?? 'interne');
  });

  // Le moteur a déjà effacé l'appairage : cet écran est le seul à pouvoir le dire.
  depart(ctx.etat.erreur === 'acces_retire' ? `${ERREURS.acces_retire} par le laptop. Pour revenir, scannez un nouveau QR code.` : '');
  return {
    element,
    // « Laptop ajouté » doit être lu, même si l'état du moteur change avant.
    garder: () => etape === 'recherche' || etape === 'code' || etape === 'ajoute',
    retour() {
      if (etape === 'depart') return false;
      if (etape === 'recherche' || etape === 'code') annuler();
      else if (etape === 'erreur') depart();
      return true;
    },
  };
}
