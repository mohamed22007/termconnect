import { cheminPrive, ecrirePrive, lirePrive } from './prive.ts';

/** Un serveur du rendez-vous, comme dans le champ `rdv` du QR code. */
export interface Serveur {
  url: string;
  utilisateur?: string;
  motdepasse?: string;
}

export const PUBLIC: Serveur = { url: 'wss://broker.emqx.io:8084/mqtt' };

export const comptePrive = () => lirePrive<Serveur>(cheminPrive('rendezvous.json'));
export const garderCompte = (s: Serveur) => ecrirePrive(cheminPrive('rendezvous.json'), s);

/** Avec un compte privé, les deux serveurs servent en même temps (AD-9). */
export function serveurs(): Serveur[] {
  const compte = comptePrive();
  return compte ? [compte, PUBLIC] : [PUBLIC];
}

/** « xxx.emqxsl.com » ou « wss://… ». null si ce n'est pas une adresse chiffrée. */
export function normaliser(adresse: string): string | null {
  const a = adresse.trim();
  // La console d'EMQX montre aussi « mqtts://…:8883 » : même serveur, autre porte.
  const nue = /^(?:mqtts:\/\/)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::(?:8883|8084))?\/?$/i.exec(a);
  if (nue) return `wss://${nue[1]!.toLowerCase()}:8084/mqtt`;
  if (!a.startsWith('wss://') || !URL.canParse(a)) return null;
  const u = new URL(a);
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.pathname === '/') u.pathname = '/mqtt';
  return u.href;
}
