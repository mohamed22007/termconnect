import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as attendre } from 'node:timers/promises';
import { identifiant, Rendezvous, type MessageRdv } from '../src/programme/rendezvous.ts';
import type { Serveur } from '../src/programme/serveurs.ts';
import { creerCertificat, empreinteSdp, Tunnel, type Canal, type Certificat } from '../src/programme/tunnel.ts';

/** Un téléphone en Node.js, pour les essais de bout en bout : PROTOCOLE.md, côté téléphone. */

export interface QR {
  laptop: string;
  secret: string;
  cert: string;
  ssh: string;
  fin: number;
  rdv: Serveur[];
}

export interface Ajout {
  telephone: string;
  secret: string;
  utilisateur: string;
  laptop: string;
  ssh: string;
  rdv: Serveur[];
}

export class Refus extends Error {}

/** Offre, réponse et candidats. `attendu` : empreinte exigée pour le certificat du laptop. */
export async function ouvrirTunnel(
  rdv: Rendezvous,
  secret: string,
  nom: string,
  o: { certificat?: Certificat; attendu?: string; delai?: number; fin?: () => void; rappel?: () => void } = {},
): Promise<{ canal: Canal; tunnel: Tunnel; arreter: () => void }> {
  const essai = identifiant();
  let ok!: (c: Canal) => void, non!: (e: Error) => void;
  const canal = new Promise<Canal>((a, b) => ((ok = a), (non = b)));
  canal.catch(() => {});
  const tunnel = new Tunnel(
    {
      canal: ok,
      candidat: (candidat, mid) => ecoute.envoyer({ essai, type: 'candidat', candidat, mid }),
      fin: () => {
        non(new Refus('p2p_bloque'));
        o.fin?.();
      },
    },
    o.certificat,
  );
  let repondu = false;
  const recevoir = (m: MessageRdv) => {
    if (m.type === 'rappel') return o.rappel?.();
    if (m.essai !== essai) return;
    if (m.type === 'refus') non(new Refus(m.raison));
    else if (m.type === 'candidat') tunnel.ajouter(m.candidat!, m.mid!);
    else if (m.type === 'reponse' && !repondu) {
      repondu = true;
      if (o.attendu && empreinteSdp(m.sdp!)?.replaceAll(':', '') !== Buffer.from(o.attendu, 'base64url').toString('hex'))
        return non(new Refus('mauvais_laptop'));
      tunnel.accepter(m.sdp!);
    }
  };
  const ecoute = rdv.ecouter(Buffer.from(secret, 'base64url'), 'vers-telephone', recevoir);
  const offre = { id: identifiant(), essai, type: 'offre', sdp: await tunnel.offrir(nom) };
  ecoute.envoyer(offre);
  const repeter = setInterval(() => !repondu && ecoute.envoyer(offre), 3_000);
  const minuteur = setTimeout(() => non(new Refus(repondu ? 'p2p_bloque' : 'laptop_injoignable')), o.delai ?? 30_000);
  try {
    return { canal: await canal, tunnel, arreter: () => ecoute.arreter() };
  } catch (e) {
    ecoute.arreter();
    tunnel.fermer();
    throw e;
  } finally {
    clearInterval(repeter);
    clearTimeout(minuteur);
  }
}

export async function connecterRdv(serveurs: Serveur[]): Promise<Rendezvous> {
  const rdv = new Rendezvous(serveurs);
  for (let i = 0; i < 100 && !rdv.connectes; i++) await attendre(100);
  if (!rdv.connectes) throw new Refus('rendezvous_panne');
  await attendre(200); // abonnements
  return rdv;
}

export const lireQr = (texte: string): QR => {
  if (!texte.startsWith('TC1:')) throw new Refus('pas_term_connect');
  return JSON.parse(texte.slice(4));
};

/** `surCode` : le code de 4 chiffres à comparer. `couper` : arrêter avant « enregistre ». */
export async function apparier(
  texte: string,
  cle: string,
  o: { nom?: string; certificat?: Certificat; surCode?: (code: string) => void; couper?: boolean; delai?: number } = {},
): Promise<Ajout> {
  const qr = lireQr(texte);
  const rdv = await connecterRdv(qr.rdv);
  try {
    let perdu!: (e: Error) => void;
    const perte = new Promise<never>((_, non) => (perdu = non));
    perte.catch(() => {});
    const { canal, tunnel } = await ouvrirTunnel(rdv, qr.secret, 'appairage', {
      certificat: o.certificat ?? (await creerCertificat()),
      attendu: qr.cert,
      delai: o.delai,
      fin: () => perdu(new Refus('tunnel perdu')),
    });
    let ajout: Ajout | null = null;
    const fini = new Promise<Ajout>((ok, non) => {
      canal.surMessage = (t) => {
        const m = JSON.parse(String(t));
        if (m.type === 'code') o.surCode?.(m.code);
        else if (m.type === 'refuse') non(new Refus(m.raison));
        else if (m.type === 'accepte') {
          const { telephone, secret, utilisateur, laptop } = m;
          ajout = { telephone, secret, utilisateur, laptop, ssh: qr.ssh, rdv: qr.rdv };
          if (!o.couper) canal.envoyer(JSON.stringify({ type: 'enregistre' }));
        } else if (m.type === 'actif') ok(ajout!);
      };
    });
    canal.envoyer(JSON.stringify({ type: 'demande', nom: o.nom ?? 'Pixel 9', cle }));
    try {
      return await Promise.race([fini, perte]);
    } finally {
      tunnel.fermer();
    }
  } finally {
    rdv.fermer();
  }
}

/** Clé SSH du faux téléphone, créée au premier usage. */
export function cleSsh(fichier: string): string {
  if (!existsSync(fichier)) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', fichier]);
  return readFileSync(`${fichier}.pub`, 'utf8').trim();
}

export const garder = (fichier: string, a: Ajout) => writeFileSync(fichier, JSON.stringify(a), { mode: 0o600 });
export const relire = (fichier: string): Ajout => JSON.parse(readFileSync(fichier, 'utf8'));
