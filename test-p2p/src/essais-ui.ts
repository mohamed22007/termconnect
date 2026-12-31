import {
  bilan,
  charger,
  colonnes,
  noter,
  OBJECTIF,
  sauver,
  texteTableau,
  TITRES,
  type Essai,
} from './essais.ts';

export function monterEssais(racine: HTMLElement): (essai: Essai) => void {
  racine.innerHTML = `
    <h2>Essais</h2>
    <div id="es-bilan" role="status"><strong></strong><p></p></div>
    <div class="es-defile"><table><thead><tr></tr></thead><tbody></tbody></table></div>
    <button id="es-copier" type="button" class="secondaire">Copier le tableau</button>
    <button id="es-effacer" type="button" class="secondaire">Effacer les essais</button>`;
  const el = <T extends HTMLElement>(s: string) => racine.querySelector<T>(s)!;
  const cellules = (balise: 'th' | 'td', textes: string[]) =>
    textes.map((t) => {
      const c = document.createElement(balise);
      c.textContent = t;
      return c;
    });
  el('thead tr').append(...cellules('th', TITRES));
  let essais = charger(localStorage);

  const afficher = () => {
    const { total, reussis, jours, verdict } = bilan(essais);
    el('#es-bilan').dataset.verdict = verdict;
    el('#es-bilan strong').textContent = {
      'en-cours': `${total} essai(s) sur ${OBJECTIF}`,
      reussi: 'Test réussi : on continue',
      echoue: "Test échoué : on s'arrête",
    }[verdict];
    el('#es-bilan p').textContent =
      `${reussis} réussi(s) sur ${total}.` +
      (verdict !== 'en-cours' && jours < 2
        ? ' Tous le même jour : refaites-en un autre jour.'
        : '');
    el('tbody').replaceChildren(
      ...essais.map((e) => {
        const tr = document.createElement('tr');
        tr.append(...cellules('td', colonnes(e)));
        return tr;
      }),
    );
    el('.es-defile').hidden = essais.length === 0;
    el('#es-copier').hidden = essais.length === 0;
    el('#es-effacer').hidden = essais.length === 0;
  };

  el('#es-copier').onclick = async () => {
    const bouton = el('#es-copier');
    try {
      await navigator.clipboard.writeText(texteTableau(essais));
      bouton.textContent = 'Tableau copié';
    } catch {
      bouton.textContent = 'Copie refusée par le navigateur';
    }
    setTimeout(() => (bouton.textContent = 'Copier le tableau'), 2000);
  };
  el('#es-effacer').onclick = () => {
    if (!confirm('Effacer tous les essais de cet appareil ?')) return;
    essais = [];
    sauver(localStorage, essais);
    afficher();
  };
  afficher();
  return (essai) => {
    essais = noter(essais, essai);
    sauver(localStorage, essais);
    afficher();
  };
}
