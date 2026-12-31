export interface ServeurStun {
  nom: string;
  url: string;
}

export interface Adresse {
  version: 'IPv4' | 'IPv6';
  ip: string;
}

export type Resultat =
  | { etat: 'trouvee'; adresses: Adresse[]; serveur: string }
  | { etat: 'pas-internet' }
  | { etat: 'stun-bloque' };

export interface Reseau {
  enLigne(): boolean;
  interrogerStun(serveur: ServeurStun): Promise<Adresse[]>;
  internetRepond(): Promise<boolean>;
}

/** Par ordre de préférence : le suivant sert seulement si le précédent ne répond pas. */
export const SERVEURS_STUN: readonly ServeurStun[] = [
  { nom: 'Cloudflare', url: 'stun:stun.cloudflare.com:3478' },
  { nom: 'Google', url: 'stun:stun.l.google.com:19302' },
];

/**
 * Seul un candidat « srflx » prouve qu'un serveur STUN a répondu.
 * Les candidats « host » viennent de l'appareil lui-même, même si STUN est bloqué.
 */
export function lireAdresse(candidat: Pick<RTCIceCandidate, 'type' | 'address'>): Adresse | null {
  if (candidat.type !== 'srflx' || !candidat.address) return null;
  // Chrome entoure les adresses IPv6 de crochets.
  const ip = candidat.address.replace(/^\[|\]$/g, '');
  return { version: ip.includes(':') ? 'IPv6' : 'IPv4', ip };
}

export async function chercherAdresse(reseau: Reseau): Promise<Resultat> {
  if (!reseau.enLigne()) return { etat: 'pas-internet' };

  for (const serveur of SERVEURS_STUN) {
    const adresses = await reseau.interrogerStun(serveur);
    if (adresses.length > 0) return { etat: 'trouvee', adresses, serveur: serveur.nom };
  }

  // Le navigateur se dit souvent « en ligne » sans vrai accès à Internet.
  return { etat: (await reseau.internetRepond()) ? 'stun-bloque' : 'pas-internet' };
}
