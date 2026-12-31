import { creerCode, enBase64, formaterCode } from './crypto.ts';
import { Session, type Etat, type MessageTest } from './session.ts';

export function texteEtat(etat: Etat): {
  titre: string;
  detail: string;
  ton: 'neutre' | 'ok' | 'erreur';
} {
  switch (etat.nom) {
    case 'repos':
      return {
        titre: 'Prêt',
        detail: 'Mettez le même code sur les deux appareils.',
        ton: 'neutre',
      };
    case 'recherche':
      return {
        titre: "Recherche de l'autre appareil…",
        detail: etat.serveurs.length
          ? `Rendez-vous : ${etat.serveurs.join(' et ')}`
          : 'Connexion au rendez-vous',
        ton: 'neutre',
      };
    case 'adresses-recues':
      return {
        titre: 'Adresses reçues',
        detail: `Par ${etat.serveur}. Connexion directe en cours…`,
        ton: 'neutre',
      };
    case 'connecte':
      return {
        titre: `Connecté${etat.famille ? ` en ${etat.famille}` : ''}`,
        detail: [
          etat.serveur && `Adresses reçues par ${etat.serveur}.`,
          etat.memeReseau && 'Même réseau : cet essai ne compte pas.',
        ]
          .filter(Boolean)
          .join(' '),
        ton: 'ok',
      };
    case 'bloque':
      return {
        titre: 'Bloqué',
        detail: "La connexion directe ne s'ouvre pas entre ces deux réseaux.",
        ton: 'erreur',
      };
    case 'perdue':
      return {
        titre: 'Connexion perdue',
        detail: "Un des deux appareils n'est plus joignable.",
        ton: 'erreur',
      };
    case 'introuvable':
      return {
        titre: 'Autre appareil introuvable',
        detail: 'Vérifiez que le code est le même et que « Échanger » est lancé des deux côtés.',
        ton: 'erreur',
      };
    case 'rendezvous-impossible':
      return {
        titre: 'Rendez-vous impossible',
        detail: 'Ni HiveMQ ni EMQX ne répondent.',
        ton: 'erreur',
      };
    case 'pas-internet':
      return {
        titre: "Pas d'Internet",
        detail: 'Vérifiez le Wi-Fi ou les données mobiles.',
        ton: 'erreur',
      };
    case 'code-invalide':
      return {
        titre: 'Code incorrect',
        detail: 'Le code contient 10 lettres ou chiffres.',
        ton: 'erreur',
      };
  }
}

export interface OptionsUi {
  iceServers: RTCIceServer[];
  internetRepond: () => Promise<boolean>;
  /** Appelé à la fin de chaque essai ; servira au tableau de la story 1.4. */
  surResultat?: (etat: Etat) => void;
}

export function monterConnexion(racine: HTMLElement, options: OptionsUi): void {
  racine.innerHTML = `
    <h2>Connexion directe</h2>
    <label for="cx-code">Code de test</label>
    <div class="cx-ligne">
      <input id="cx-code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="14" placeholder="ABCDE-FGHJK">
      <button id="cx-creer" type="button" class="secondaire">Créer un code</button>
    </div>
    <button id="cx-echanger" type="button">Échanger</button>
    <div id="cx-etat" role="status" aria-live="polite" data-ton="neutre"><strong></strong><p></p></div>
    <button id="cx-message" type="button" hidden>Envoyer un message test</button>
    <ul id="cx-messages"></ul>
    <details><summary>Détails</summary>
      <p>Dernier message envoyé au rendez-vous, chiffré :</p>
      <code id="cx-chiffre">Aucun</code>
    </details>`;
  const el = <T extends HTMLElement>(id: string) => racine.querySelector<T>(`#${id}`)!;
  const code = el<HTMLInputElement>('cx-code');
  const boiteEtat = el('cx-etat');
  const boutonMessage = el<HTMLButtonElement>('cx-message');
  const liste = el('cx-messages');
  let session: Session | null = null;
  let numero = 0;

  const afficher = (etat: Etat) => {
    const { titre, detail, ton } = texteEtat(etat);
    boiteEtat.dataset.ton = ton;
    boiteEtat.dataset.etat = etat.nom;
    boiteEtat.querySelector('strong')!.textContent = titre;
    boiteEtat.querySelector('p')!.textContent = detail;
    boutonMessage.hidden = etat.nom !== 'connecte';
    if (etat.nom === 'connecte' || etat.nom === 'bloque') options.surResultat?.(etat);
  };

  const afficherMessage = (m: MessageTest) => {
    let ligne = [...liste.children].find((l) => (l as HTMLElement).dataset.id === m.id) as
      HTMLElement | undefined;
    if (!ligne) {
      ligne = document.createElement('li');
      ligne.dataset.id = m.id;
      ligne.dataset.sens = m.sens;
      liste.append(ligne);
    }
    const debut = m.sens === 'envoye' ? 'Envoyé' : 'Reçu';
    ligne.textContent = `${debut} : ${m.texte}${m.tempsMs === null ? '' : ` (${m.tempsMs} ms)`}`;
  };

  el('cx-creer').onclick = () => (code.value = creerCode());
  code.onblur = () => (code.value = formaterCode(code.value));
  el('cx-echanger').onclick = () => {
    session?.arreter();
    liste.replaceChildren();
    numero = 0;
    session = new Session({
      iceServers: options.iceServers,
      internetRepond: options.internetRepond,
      surEtat: afficher,
      surMessage: afficherMessage,
      surEnvoiChiffre: (d) => (el('cx-chiffre').textContent = enBase64(d)),
    });
    void session.demarrer(code.value);
  };
  boutonMessage.onclick = () => session?.envoyerMessage(`Bonjour n° ${++numero}`);
  afficher({ nom: 'repos' });
}
