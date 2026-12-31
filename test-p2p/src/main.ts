import { chercherAdresse, SERVEURS_STUN, type Resultat } from './adresse.ts';
import { monterConnexion } from './connexion-ui.ts';
import { monterEssais } from './essais-ui.ts';
import { navigateur } from './navigateur.ts';

const bouton = document.querySelector<HTMLButtonElement>('#voir')!;
const zone = document.querySelector<HTMLDivElement>('#resultat')!;

function afficher(...lignes: (string | Node)[][]): void {
  zone.replaceChildren(
    ...lignes.map((contenu) => {
      const p = document.createElement('p');
      p.append(...contenu);
      return p;
    }),
  );
}

function code(texte: string): HTMLElement {
  const element = document.createElement('code');
  element.textContent = texte;
  return element;
}

function afficherResultat(resultat: Resultat): void {
  switch (resultat.etat) {
    case 'pas-internet':
      return afficher(["Pas d'Internet"]);
    case 'stun-bloque':
      return afficher(['Adresse introuvable : STUN bloqué']);
    case 'trouvee':
      return afficher(
        ...resultat.adresses.map(({ version, ip }) => [`${version} : `, code(ip)]),
        [`Serveur utilisé : ${resultat.serveur}`],
      );
  }
}

bouton.addEventListener('click', async () => {
  bouton.disabled = true;
  afficher(['Recherche en cours…']);
  try {
    afficherResultat(await chercherAdresse(navigateur));
  } catch (erreur) {
    console.error(erreur);
    afficher(['Erreur : ce navigateur ne permet pas le test. Utilise Chrome.']);
  } finally {
    bouton.disabled = false;
  }
});

monterConnexion(document.querySelector<HTMLElement>('#connexion')!, {
  iceServers: SERVEURS_STUN.map(({ url }) => ({ urls: url })),
  internetRepond: navigateur.internetRepond,
  surEssai: monterEssais(document.querySelector<HTMLElement>('#essais')!),
});
