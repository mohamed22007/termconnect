import {
  codeValide,
  creerCode,
  deriverSecret,
  enBase64,
  formaterCode,
  type Secret,
} from './crypto.ts';
import { estReseau, RESEAUX, type Essai, type NomReseau } from './essais.ts';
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
  surEssai: (essai: Essai) => void;
}

export function monterConnexion(racine: HTMLElement, options: OptionsUi): void {
  racine.innerHTML = `
    <h2>Connexion directe</h2>
    <label for="cx-code">Code de test</label>
    <div class="cx-ligne">
      <input id="cx-code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="14" placeholder="ABCDE-FGHJK">
      <button id="cx-creer" type="button" class="secondaire">Créer un code</button>
    </div>
    <label for="cx-reseau">Réseau de cet appareil</label>
    <select id="cx-reseau">${RESEAUX.map((r) => `<option>${r}</option>`).join('')}</select>
    <button id="cx-echanger" type="button">Échanger</button>
    <button id="cx-auto" type="button" class="secondaire" aria-pressed="false">Mode automatique (laptop)</button>
    <p id="cx-aide" hidden>Le mode automatique attend le téléphone, essai après essai. Laissez cet onglet visible, le laptop ouvert et branché.</p>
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
  let auto = false;
  let verrou: WakeLockSentinel | null = null;
  let reprise: ReturnType<typeof setTimeout> | undefined;
  let secret: { code: string; valeur: Promise<Secret> } | null = null;

  // Le code reste sur l'appareil : dehors, il suffit de recharger la page.
  code.value = localStorage.getItem('termconnect-code') ?? '';
  const reseau = el<HTMLSelectElement>('cx-reseau');
  const type = (navigator as { connection?: { type?: string } }).connection?.type;
  const memorise = localStorage.getItem('termconnect-reseau');
  if (type === 'cellular') reseau.value = '4G/5G';
  else reseau.value = estReseau(memorise) && memorise !== '4G/5G' ? memorise : 'Box Bouygues';
  reseau.onchange = () => localStorage.setItem('termconnect-reseau', reseau.value);

  /** Le calcul du secret est lent : une seule fois par code. */
  const deriver = (c: string) => {
    if (secret?.code !== c) secret = { code: c, valeur: deriverSecret(c) };
    return secret.valeur;
  };

  const afficher = (etat: Etat) => {
    const { titre, detail, ton } = texteEtat(etat);
    boiteEtat.dataset.ton = ton;
    boiteEtat.dataset.etat = etat.nom;
    boiteEtat.querySelector('strong')!.textContent = titre;
    boiteEtat.querySelector('p')!.textContent = detail;
    boutonMessage.hidden = etat.nom !== 'connecte';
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
  const lancer = () => {
    clearTimeout(reprise);
    session?.arreter();
    liste.replaceChildren();
    numero = 0;
    code.value = formaterCode(code.value);
    if (codeValide(code.value)) localStorage.setItem('termconnect-code', code.value);
    const id = crypto.randomUUID();
    const ici = reseau.value as NomReseau;
    const noterEssai = (etat: Etat, s: Session) => {
      const resultat = (
        {
          connecte: 'Connecté',
          bloque: 'Bloqué',
          'rendezvous-impossible': 'Rendez-vous impossible',
        } as const
      )[etat.nom as string];
      // En mode automatique, une panne d'Internet du laptop n'est pas un essai.
      if (!resultat || (auto && etat.nom === 'rendezvous-impossible')) return;
      options.surEssai({
        id,
        date: new Date().toISOString(),
        ici,
        autre: estReseau(s.reseauAutre) ? s.reseauAutre : null,
        resultat,
        famille: etat.nom === 'connecte' ? etat.famille : null,
        memeReseau: etat.nom === 'connecte' && etat.memeReseau,
      });
    };
    const courante: Session = new Session({
      reseau: ici,
      deriver,
      delais: auto ? { attente: 300_000 } : {},
      iceServers: options.iceServers,
      internetRepond: options.internetRepond,
      surEtat: (etat) => {
        afficher(etat);
        noterEssai(etat, courante);
        if (!auto) return;
        if (etat.nom === 'introuvable' || etat.nom === 'perdue' || etat.nom === 'bloque') {
          queueMicrotask(() => auto && session === courante && lancer());
        } else if (etat.nom === 'rendezvous-impossible' || etat.nom === 'pas-internet') {
          reprise = setTimeout(lancer, 5_000);
        } else if (etat.nom === 'code-invalide') {
          regler(false);
        }
      },
      surMessage: afficherMessage,
      surEnvoiChiffre: (d) => (el('cx-chiffre').textContent = enBase64(d)),
    });
    session = courante;
    void courante.demarrer(code.value);
  };

  const garderAllume = async () => {
    if (!auto || document.visibilityState !== 'visible') return;
    try {
      verrou = await navigator.wakeLock.request('screen');
      if (!auto) void verrou.release();
    } catch {
      verrou = null; // refusé, par exemple sur batterie faible
    }
  };
  document.addEventListener('visibilitychange', () => void garderAllume());

  const regler = (actif: boolean) => {
    auto = actif;
    const bouton = el('cx-auto');
    bouton.setAttribute('aria-pressed', String(actif));
    bouton.textContent = actif ? 'Arrêter le mode automatique' : 'Mode automatique (laptop)';
    el('cx-aide').hidden = !actif;
    el('cx-echanger').hidden = actif;
    if (actif) void garderAllume();
    else void verrou?.release();
  };
  el('cx-echanger').onclick = lancer;
  el('cx-auto').onclick = () => {
    regler(!auto);
    if (auto) return lancer();
    clearTimeout(reprise);
    session?.arreter();
    afficher({ nom: 'repos' });
  };
  boutonMessage.onclick = () => session?.envoyerMessage(`Bonjour n° ${++numero}`);
  afficher({ nom: 'repos' });
}
