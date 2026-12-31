import type { Duplex } from 'node:stream';
import type { Canal, Tunnel } from './tunnel.ts';

/** Le flux d'octets qui survit aux changements de tunnel : PROTOCOLE.md, partie 4. Rien ici ne dépend du côté. */

const MIO = 1024 * 1024;
const TRAME_MAX = 16 * 1024;
const DONNEES_MAX = TRAME_MAX - 9;
/** Octets envoyés sans confirmation, au plus. */
const FENETRE = 4 * MIO;
/** Octets laissés dans WebRTC : assez pour aller vite, assez peu pour ne pas retarder les PING. */
const TAMPON = 256 * 1024;

export interface Bonjour {
  version: number;
  telephone: string;
  lien: string;
  tunnel: number;
  mode: 'nouveau' | 'reprise';
  recu: number;
}
export type RaisonFin = 'stop' | 'revoque' | 'delai' | 'utilisateur' | 'lien_inconnu';

export type Trame =
  | { type: 1; json: Bonjour }
  | { type: 2; position: number; donnees: Buffer }
  | { type: 3; recu: number }
  | { type: 4 }
  | { type: 5 }
  | { type: 6; json: { delai: number } }
  | { type: 7; json: { raison: RaisonFin } };

export function encoder(t: Trame): Buffer {
  if ('json' in t) return Buffer.concat([Buffer.from([t.type]), Buffer.from(JSON.stringify(t.json))]);
  if (t.type === 4 || t.type === 5) return Buffer.from([t.type]);
  const debut = Buffer.alloc(9);
  debut[0] = t.type;
  debut.writeBigUInt64BE(BigInt(t.type === 2 ? t.position : t.recu), 1);
  return t.type === 2 ? Buffer.concat([debut, t.donnees]) : debut;
}

/** null : trame illisible, le tunnel est à fermer. */
export function decoder(o: Buffer | string): Trame | null {
  if (typeof o === 'string' || !o.length || o.length > TRAME_MAX) return null;
  const type = o[0]!;
  if (type === 4 || type === 5) return { type };
  if (type === 2 || type === 3) {
    if (o.length < 9) return null;
    const n = Number(o.readBigUInt64BE(1));
    if (!Number.isSafeInteger(n)) return null;
    return type === 2 ? { type, position: n, donnees: o.subarray(9) } : { type, recu: n };
  }
  if (type !== 1 && type !== 6 && type !== 7) return null;
  try {
    const json = JSON.parse(o.toString('utf8', 1));
    return json && typeof json === 'object' ? ({ type, json } as Trame) : null;
  } catch {
    return null;
  }
}

/** Numérote, garde et renvoie les octets d'une connexion locale (SSH). */
export class Flux {
  /** Tous les octets de la source sont arrivés de l'autre côté, et elle est fermée. */
  surFin: () => void = () => {};
  /** Octets envoyés plus d'une fois. */
  renvoyes = 0;
  private readonly source: Duplex;
  private canal: Canal | null = null;
  // Envoi. `file` : morceaux pas encore confirmés ; `suivant` : le prochain à envoyer.
  private file: Buffer[] = [];
  private suivant = 0;
  private confirme = 0;
  private envoye = 0;
  private envoyeMax = 0;
  private ecrit = 0;
  private fermee = false;
  // Réception. `consomme` : donnés à la source ; c'est ce nombre qui est annoncé, pour borner la mémoire.
  private arrive = 0;
  private consomme = 0;
  private annonce = 0;
  private minuteur: NodeJS.Timeout | null = null;

  constructor(source: Duplex) {
    this.source = source;
    source.on('data', (o: Buffer) => {
      for (let i = 0; i < o.length; i += DONNEES_MAX) this.file.push(o.subarray(i, i + DONNEES_MAX));
      this.ecrit += o.length;
      if (this.ecrit - this.confirme >= FENETRE) source.pause();
      this.pomper();
    });
    source.on('error', () => {});
    source.on('close', () => {
      this.fermee = true;
      this.voirFin();
    });
  }

  get recu(): number {
    return this.consomme;
  }

  /**
   * L'autre côté peut-il vraiment avoir reçu `n` octets ? Un nombre plus petit que le dernier RECU est normal :
   * l'ancien tunnel, plus rapide, continue pendant que BONJOUR arrive par le nouveau.
   */
  possible(n: number): boolean {
    return Number.isSafeInteger(n) && n >= 0 && n <= this.envoyeMax;
  }

  /** Continue sur ce tunnel, à partir du nombre d'octets reçus par l'autre côté. */
  brancher(canal: Canal, recu: number): void {
    this.debrancher();
    this.confirmer(Math.max(recu, this.confirme));
    this.suivant = 0;
    this.envoye = this.confirme;
    this.canal = canal;
    this.minuteur = setTimeout(() => this.annoncer(), 200); // des octets ont pu arriver juste avant
    canal.surPlace = () => this.pomper();
    this.pomper();
  }

  debrancher(): void {
    if (this.canal) this.canal.surPlace = () => {};
    this.canal = null;
    if (this.minuteur) clearTimeout(this.minuteur);
    this.minuteur = null;
  }

  private pomper(): void {
    while (this.canal && this.suivant < this.file.length && this.canal.enAttente() < TAMPON) {
      const donnees = this.file[this.suivant]!;
      if (this.envoye + donnees.length - this.confirme > FENETRE) return;
      this.canal.envoyer(encoder({ type: 2, position: this.envoye, donnees }));
      this.suivant++;
      if (this.envoye < this.envoyeMax) this.renvoyes += donnees.length;
      this.envoye += donnees.length;
      this.envoyeMax = Math.max(this.envoyeMax, this.envoye);
    }
  }

  /** Faux si le nombre est impossible. */
  confirmer(n: number): boolean {
    if (n > this.envoyeMax) return false;
    while (this.file.length && this.confirme < n) {
      const premier = this.file[0]!;
      const pris = Math.min(premier.length, n - this.confirme);
      this.confirme += pris;
      if (pris < premier.length) this.file[0] = premier.subarray(pris);
      else {
        this.file.shift();
        this.suivant = Math.max(0, this.suivant - 1);
      }
    }
    // Reçus par l'ancien tunnel, pas encore renvoyés par celui-ci : continuer après eux.
    this.envoye = Math.max(this.envoye, this.confirme);
    if (this.source.isPaused() && this.ecrit - this.confirme < FENETRE) this.source.resume();
    this.pomper();
    this.voirFin();
    return true;
  }

  /** Faux s'il manque des octets avant ceux-ci, ou si l'autre côté ignore la limite (large : il peut la dépasser d'un morceau). */
  recevoir(position: number, donnees: Buffer): boolean {
    if (position > this.arrive) return false;
    const neufs = donnees.subarray(this.arrive - position); // le début est un doublon
    if (!neufs.length) return true;
    if (this.arrive + neufs.length - this.consomme > 2 * FENETRE) return false;
    this.arrive += neufs.length;
    this.source.write(neufs, () => {
      this.consomme += neufs.length;
      if (this.consomme - this.annonce >= 64 * 1024) this.annoncer();
      else if (this.canal) this.minuteur ??= setTimeout(() => this.annoncer(), 200);
    });
    return true;
  }

  private annoncer(): void {
    if (this.minuteur) clearTimeout(this.minuteur);
    this.minuteur = null;
    if (!this.canal) return;
    this.annonce = this.consomme;
    this.canal.envoyer(encoder({ type: 3, recu: this.consomme }));
  }

  private voirFin(): void {
    if (this.fermee && !this.file.length) this.surFin();
  }

  /** Coupe la connexion locale tout de suite. */
  detruire(): void {
    this.debrancher();
    this.surFin = () => {};
    this.source.destroy();
  }
}

/** PING toutes les 5 s. Un tunnel muet pendant 15 s est mort : il est fermé. */
export function surveiller(canal: Canal, tunnel: Tunnel, recevoir: (t: Trame) => void): () => void {
  let entendu = performance.now();
  let tours = 0;
  const minuteur = setInterval(() => {
    if (performance.now() - entendu > 15_000) tunnel.fermer();
    else if (++tours % 5 === 0) canal.envoyer(encoder({ type: 4 }));
  }, 1_000);
  canal.surMessage = (o) => {
    entendu = performance.now();
    const t = decoder(o);
    if (!t) tunnel.fermer();
    else if (t.type === 4) canal.envoyer(encoder({ type: 5 }));
    else if (t.type !== 5) recevoir(t);
  };
  return () => clearInterval(minuteur);
}
