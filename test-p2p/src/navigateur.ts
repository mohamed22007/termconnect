import { lireAdresse, type Adresse, type Reseau, type ServeurStun } from './adresse.ts';

const DELAI_MS = 5000;

/** Attend la fin de la collecte, et pas la première réponse, pour voir IPv4 et IPv6. */
async function interrogerStun(serveur: ServeurStun): Promise<Adresse[]> {
  const connexion = new RTCPeerConnection({ iceServers: [{ urls: serveur.url }] });
  const adresses = new Map<string, Adresse>();
  let minuteur: ReturnType<typeof setTimeout> | undefined;

  try {
    const fin = new Promise<void>((resolve) => {
      minuteur = setTimeout(resolve, DELAI_MS);
      connexion.onicecandidate = ({ candidate }) => {
        if (!candidate) return resolve();
        const adresse = lireAdresse(candidate);
        if (adresse) adresses.set(adresse.ip, adresse);
      };
    });
    // Sans canal de données, le navigateur ne cherche aucune adresse.
    connexion.createDataChannel('test');
    await connexion.setLocalDescription();
    await fin;
    return [...adresses.values()];
  } finally {
    clearTimeout(minuteur);
    connexion.close();
  }
}

async function internetRepond(): Promise<boolean> {
  try {
    await fetch(`?sonde=${Date.now()}`, {
      method: 'HEAD',
      cache: 'no-store',
      signal: AbortSignal.timeout(DELAI_MS),
    });
    return true;
  } catch {
    return false;
  }
}

export const navigateur: Reseau = {
  enLigne: () => navigator.onLine,
  interrogerStun,
  internetRepond,
};
