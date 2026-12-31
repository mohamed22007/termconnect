import { rejet, type Contexte, type Ecran } from '../app.ts';
import { bouton, el, icone, titre } from '../dom.ts';
import { ERREURS } from '../textes.ts';

const CHIFFRES = 6;

const marque = () =>
  el(
    'div',
    'marque',
    el('img', { attributs: { src: './logo.svg', alt: '', width: '56', height: '56' } }),
    'Term Connect',
  );

function champCode(id: string): HTMLInputElement {
  return el('input', {
    classe: 'code',
    attributs: {
      id,
      type: 'password',
      inputmode: 'numeric',
      autocomplete: 'off',
      maxlength: '32',
      'aria-describedby': 'erreur',
    },
  });
}

const zoneErreur = () => el('p', { classe: 'erreur', attributs: { id: 'erreur', role: 'alert' } });

/** Premier lancement : créer le code, et choisir l'empreinte. */
export function creation(ctx: Contexte): Ecran {
  const code = champCode('code');
  const encore = champCode('encore');
  const erreur = zoneErreur();
  const empreinte = el('input', { attributs: { type: 'checkbox', id: 'empreinte' } });
  empreinte.checked = ctx.etat.verrou.empreintePossible;
  const valider = bouton('Créer le code', 'bouton', () => {}, { type: 'submit' });

  async function creer(): Promise<void> {
    erreur.textContent = '';
    if (!new RegExp(`^\\d{${CHIFFRES},}$`).test(code.value)) {
      erreur.textContent = `Tapez au moins ${CHIFFRES} chiffres`;
      code.focus();
      return;
    }
    if (code.value !== encore.value) {
      erreur.textContent = 'Les deux codes sont différents';
      encore.value = '';
      encore.focus();
      return;
    }
    valider.disabled = true;
    try {
      await ctx.moteur.creerCode({ code: code.value, empreinte: empreinte.checked });
      await ctx.relire();
    } catch (e) {
      const { code: raison } = rejet(e);
      if (raison === 'empreinte_indisponible') empreinte.checked = false;
      if (raison === 'annule') erreur.textContent = "L'empreinte n'a pas été confirmée. Réessayez, ou décochez-la.";
      else if (raison === 'empreinte_indisponible') erreur.textContent = 'Empreinte indisponible. Le code suffit.';
      else erreur.textContent = ERREURS[raison];
    } finally {
      valider.disabled = false;
    }
  }

  const formulaire = el(
    'form',
    { classe: 'formulaire', attributs: { novalidate: '' } },
    el('label', { attributs: { for: 'code' } }, `Code, ${CHIFFRES} chiffres au moins`),
    code,
    el('label', { attributs: { for: 'encore' } }, 'Le même code, encore une fois'),
    encore,
    // Juste sous les champs : visible même avec le clavier ouvert.
    erreur,
    ctx.etat.verrou.empreintePossible &&
      el('label', 'case', empreinte, el('span', {}, "Ouvrir aussi avec l'empreinte")),
    valider,
  );
  formulaire.addEventListener('submit', (e) => {
    e.preventDefault();
    void creer();
  });
  return {
    element: el(
      'main',
      'plein',
      el(
        'div',
        {},
        marque(),
        titre('Créez votre code'),
        el('p', 'doux', "Il protège vos terminaux et vos fichiers. Il sera demandé à chaque ouverture de l'app."),
      ),
      formulaire,
    ),
  };
}

/** App verrouillée : aucun terminal, aucun fichier, aucun nom de laptop. */
export function verrou(ctx: Contexte): Ecran {
  const { empreinteActive, empreintePossible } = ctx.etat.verrou;
  const avecEmpreinte = empreinteActive && empreintePossible;
  const element = el('main', 'plein');
  let horloge = 0;
  let occupe = false;
  let vueEmpreinte = false;

  async function parEmpreinte(): Promise<void> {
    if (occupe) return;
    occupe = true;
    try {
      await ctx.moteur.ouvrirAvecEmpreinte();
      await ctx.relire();
    } catch (e) {
      const { code } = rejet(e);
      if (ctx.actif && code !== 'annule') parCode(ERREURS[code === 'interne' ? 'empreinte_indisponible' : code]);
    } finally {
      occupe = false;
    }
  }

  function montrerEmpreinte(): void {
    vueEmpreinte = true;
    element.replaceChildren(
      el('div', {}, marque(), titre('Posez votre doigt pour ouvrir'), el('p', 'doux', 'Vos terminaux et vos fichiers sont verrouillés.')),
      bouton(icone('empreinte', 116), 'empreinte', () => void parEmpreinte(), {
        'aria-label': "Déverrouiller avec l'empreinte",
      }),
      el(
        'div',
        'pied',
        bouton('Utiliser le code', 'bouton sombre', () => parCode()),
        el('p', 'doux petit', 'Verrouillage après 1 minute en arrière-plan'),
      ),
    );
  }

  function parCode(raison = ''): void {
    vueEmpreinte = false;
    const code = champCode('code');
    const erreur = zoneErreur();
    const ouvrir = bouton('Ouvrir', 'bouton', () => {}, { type: 'submit' });

    function attendre(secondes: number): void {
      const fin = performance.now() + secondes * 1000;
      ouvrir.disabled = true;
      // Un compte à rebours lu chaque seconde gênerait TalkBack : seul le début est annoncé.
      erreur.textContent = `Trop de mauvais codes. Attendez ${secondes} secondes.`;
      clearInterval(horloge);
      horloge = window.setInterval(() => {
        const reste = Math.ceil((fin - performance.now()) / 1000);
        if (reste > 0) {
          ouvrir.textContent = `Attendez ${reste} s`;
          return;
        }
        clearInterval(horloge);
        erreur.textContent = '';
        ouvrir.textContent = 'Ouvrir';
        ouvrir.disabled = false;
      }, 250);
    }

    async function essayer(): Promise<void> {
      if (!code.value || ouvrir.disabled) return;
      ouvrir.disabled = true;
      erreur.textContent = '';
      try {
        await ctx.moteur.ouvrirAvecCode({ code: code.value });
        await ctx.relire();
        ouvrir.disabled = false;
      } catch (e) {
        const { code: motif, data } = rejet(e);
        ouvrir.disabled = false;
        if (motif === 'attendre') attendre(data?.secondes ?? 30);
        else erreur.textContent = ERREURS[motif];
        if (motif === 'mauvais_code') code.focus();
      } finally {
        code.value = '';
      }
    }

    async function oublie(): Promise<void> {
      const oui = await ctx.demander({
        titre: 'Code oublié ?',
        texte: "L'app va oublier le laptop et le code. Il faudra créer un nouveau code, puis scanner un nouveau QR code sur le laptop.",
        oui: 'Tout effacer',
      });
      if (!oui) return;
      try {
        await ctx.moteur.toutEffacer();
        await ctx.relire();
      } catch (e) {
        erreur.textContent = ERREURS[rejet(e).code];
      }
    }

    const formulaire = el(
      'form',
      { classe: 'formulaire', attributs: { novalidate: '' } },
      el('label', { attributs: { for: 'code' } }, 'Code'),
      code,
      erreur,
      ouvrir,
      avecEmpreinte && bouton("Utiliser l'empreinte", 'bouton sombre', montrerEmpreinte),
      bouton('Code oublié', 'lien', () => void oublie()),
    );
    formulaire.addEventListener('submit', (e) => {
      e.preventDefault();
      void essayer();
    });
    clearInterval(horloge);
    element.replaceChildren(el('div', {}, marque(), titre('Tapez votre code')), formulaire);
    erreur.textContent = raison;
    if (element.isConnected) code.focus();
  }

  if (avecEmpreinte) {
    montrerEmpreinte();
    if (!document.hidden) void parEmpreinte();
  } else parCode();

  return {
    element,
    // Le verrouillage arrive souvent en arrière-plan : l'empreinte est demandée au retour.
    visible() {
      if (vueEmpreinte) void parEmpreinte();
    },
    fermer: () => clearInterval(horloge),
  };
}
