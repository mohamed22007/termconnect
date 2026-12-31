import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { Duplex } from 'node:stream';
import { setTimeout as attendre } from 'node:timers/promises';
import { decoder, encoder, Flux, surveiller, type Bonjour, type RaisonFin, type Trame } from '../src/programme/lien.ts';
import { identifiant, Rendezvous, type Ecoute, type MessageRdv } from '../src/programme/rendezvous.ts';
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

interface Options {
  certificat?: Certificat;
  /** Empreinte exigée pour le certificat du laptop. */
  attendu?: string;
  delai?: number;
  fin?: () => void;
}

/** Les offres faites avec un secret : une à la fois. */
export class Appels {
  private readonly ecoute: Ecoute;
  private recevoir: (m: MessageRdv) => void = () => {};

  constructor(rdv: Rendezvous, secret: string, rappel = () => {}) {
    this.ecoute = rdv.ecouter(Buffer.from(secret, 'base64url'), 'vers-telephone', (m) => (m.type === 'rappel' ? rappel() : this.recevoir(m)));
  }

  arreter(): void {
    this.ecoute.arreter();
  }

  /** Offre, réponse et candidats, jusqu'à l'ouverture du canal. */
  async ouvrir(nom: string, o: Options = {}): Promise<{ canal: Canal; tunnel: Tunnel }> {
    const essai = identifiant();
    let ok!: (c: Canal) => void, non!: (e: Error) => void;
    const canal = new Promise<Canal>((a, b) => ((ok = a), (non = b)));
    canal.catch(() => {});
    const tunnel = new Tunnel(
      {
        canal: ok,
        candidat: (candidat, mid) => this.ecoute.envoyer({ essai, type: 'candidat', candidat, mid }),
        fin: () => {
          non(new Refus('p2p_bloque'));
          o.fin?.();
        },
      },
      o.certificat,
    );
    let repondu = false;
    this.recevoir = (m) => {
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
    const offre = { id: identifiant(), essai, type: 'offre', sdp: await tunnel.offrir(nom) };
    this.ecoute.envoyer(offre);
    const repeter = setInterval(() => !repondu && this.ecoute.envoyer(offre), 3_000);
    const minuteur = setTimeout(() => non(new Refus(repondu ? 'p2p_bloque' : 'laptop_injoignable')), o.delai ?? 30_000);
    try {
      return { canal: await canal, tunnel };
    } catch (e) {
      tunnel.fermer();
      throw e;
    } finally {
      clearInterval(repeter);
      clearTimeout(minuteur);
    }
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
    const { canal, tunnel } = await new Appels(rdv, qr.secret).ouvrir('appairage', {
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

const ESSAIS = [0, 2, 5, 10, 15];

/** Le lien vu du téléphone : il fait les offres, et recommence quand le tunnel meurt. */
export class LienTelephone {
  readonly id = identifiant();
  /** Raison donnée quand le lien est mort pour de bon. */
  readonly fini: Promise<RaisonFin | string>;
  tunnels = 0;
  numero = 0;
  actif: { canal: Canal; tunnel: Tunnel } | null = null;
  readonly flux: Flux;
  delai: number;
  private finir!: (r: string) => void;
  private mort = false;
  private enCours = false;
  private coupe = 0;
  private readonly appels: Appels;
  private readonly ajout: Ajout;

  constructor(rdv: Rendezvous, ajout: Ajout, source: Duplex, delai = 300) {
    this.ajout = ajout;
    this.delai = delai;
    this.flux = new Flux(source);
    this.flux.surFin = () => this.arreter('utilisateur');
    this.fini = new Promise((ok) => (this.finir = ok));
    this.appels = new Appels(rdv, ajout.secret, () => void this.reprendre());
  }

  /** Un seul essai. L'ancien tunnel reste ouvert jusqu'à ce que le nouveau marche. */
  async essayer(delai?: number): Promise<void> {
    const mode = this.tunnels ? 'reprise' : 'nouveau';
    let perdu!: (e: Error) => void;
    const perte = new Promise<never>((_, non) => (perdu = non));
    perte.catch(() => {});
    let moi: { canal: Canal; tunnel: Tunnel } | null = null;
    let arreter = () => {};
    const t = await this.appels.ouvrir('lien', {
      delai,
      fin: () => {
        arreter();
        perdu(new Refus('tunnel perdu'));
        if (this.actif && this.actif === moi) this.coupure();
      },
    });
    const bonjour: Bonjour = { version: 1, telephone: this.ajout.telephone, lien: this.id, tunnel: ++this.numero, mode, recu: this.flux.recu };
    const reponse = new Promise<Bonjour>((ok) => {
      t.canal.surMessage = (o) => {
        const premiere = decoder(o);
        if (premiere?.type === 7) this.fin(premiere.json.raison);
        if (premiere?.type !== 1) return t.tunnel.fermer();
        // Les trames suivantes peuvent arriver tout de suite.
        arreter = surveiller(t.canal, t.tunnel, (trame) => this.traiter(trame, t.tunnel));
        ok(premiere.json);
      };
    });
    t.canal.envoyer(encoder({ type: 1, json: bonjour }));
    const { recu } = await Promise.race([reponse, perte]);
    if (this.mort) return t.tunnel.fermer();
    t.canal.envoyer(encoder({ type: 6, json: { delai: this.delai } }));
    const ancien = this.actif;
    this.actif = moi = t;
    this.tunnels++;
    this.coupe = 0;
    this.flux.brancher(t.canal, recu);
    ancien?.tunnel.fermer();
  }

  private traiter(t: Trame, tunnel: Tunnel): void {
    if (t.type === 2 && !this.flux.recevoir(t.position, t.donnees)) tunnel.fermer();
    if (t.type === 3 && !this.flux.confirmer(t.recu)) tunnel.fermer();
    if (t.type === 7) this.fin(t.json.raison);
  }

  private coupure(): void {
    this.actif = null;
    this.flux.debrancher();
    if (!this.mort) void this.reprendre();
  }

  /** Tunnel mort, rappel du laptop, ou changement de réseau. */
  async reprendre(): Promise<void> {
    if (this.mort || this.enCours) return;
    this.enCours = true;
    const debut = this.actif;
    this.coupe ||= performance.now();
    for (let n = 0; !this.mort && (!this.actif || this.actif === debut); n++) {
      await attendre((n < ESSAIS.length ? ESSAIS[n]! - (ESSAIS[n - 1] ?? 0) : 15) * 1000);
      if (performance.now() - this.coupe > this.delai * 1000) this.fin('delai');
      else await this.essayer().catch((e: Error) => e.message === 'revoque' && this.fin('revoque'));
    }
    this.enCours = false;
    if (!this.actif && !this.mort) void this.reprendre();
  }

  private fin(raison: string): void {
    if (this.mort) return;
    this.mort = true;
    this.flux.detruire();
    this.appels.arreter();
    this.actif?.tunnel.fermer();
    this.finir(raison);
  }

  /** « Déconnecter » : le laptop ferme tout de suite. */
  arreter(raison: RaisonFin = 'utilisateur'): void {
    if (this.mort) return;
    this.mort = true;
    this.flux.detruire();
    this.actif?.canal.envoyer(encoder({ type: 7, json: { raison } }));
    this.actif?.tunnel.fermerDoucement();
    this.appels.arreter();
    this.finir(raison);
  }
}

/** Clé SSH du faux téléphone, créée au premier usage. */
export function cleSsh(fichier: string): string {
  if (!existsSync(fichier)) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', fichier]);
  return readFileSync(`${fichier}.pub`, 'utf8').trim();
}

export const garder = (fichier: string, a: Ajout) => writeFileSync(fichier, JSON.stringify(a), { mode: 0o600 });
export const relire = (fichier: string): Ajout => JSON.parse(readFileSync(fichier, 'utf8'));
