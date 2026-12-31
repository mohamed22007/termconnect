import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import mqtt, { type MqttClient } from 'mqtt';
import type { Serveur } from './serveurs.ts';

/** Échange chiffré des adresses par MQTT : PROTOCOLE.md, partie 1. */

export type Sens = 'vers-laptop' | 'vers-telephone';
const TAILLE_MAX = 16 * 1024;

export interface MessageRdv {
  id: string;
  essai: string;
  type: string;
  sdp?: string;
  candidat?: string;
  mid?: string;
  raison?: string;
}

export interface Cles {
  cle: Buffer;
  sujet: string;
}

export const identifiant = () => randomBytes(16).toString('base64url');

export function deriver(secret: Buffer, sens: Sens): Cles {
  const d = (etiquette: string, n: number) => Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), etiquette, n));
  return { cle: d(`tc1/cle/${sens}`, 32), sujet: d(`tc1/sujet/${sens}`, 16).toString('hex') };
}

export function chiffrer({ cle, sujet }: Cles, message: MessageRdv): Buffer {
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', cle, nonce).setAAD(Buffer.from(`tc1|${sujet}`));
  return Buffer.concat([Buffer.from([1]), nonce, c.update(JSON.stringify(message), 'utf8'), c.final(), c.getAuthTag()]);
}

/** null pour tout message illisible : il est ignoré sans réponse. */
export function dechiffrer({ cle, sujet }: Cles, octets: Buffer): MessageRdv | null {
  if (octets.length < 30 || octets.length > TAILLE_MAX || octets[0] !== 1) return null;
  try {
    const c = createDecipheriv('aes-256-gcm', cle, octets.subarray(1, 13), { authTagLength: 16 });
    c.setAAD(Buffer.from(`tc1|${sujet}`)).setAuthTag(octets.subarray(-16));
    const m = JSON.parse(Buffer.concat([c.update(octets.subarray(13, -16)), c.final()]).toString('utf8'));
    if ([m.id, m.essai, m.type].some((v) => typeof v !== 'string')) return null;
    if ([m.sdp, m.candidat, m.mid, m.raison].some((v) => v !== undefined && typeof v !== 'string')) return null;
    return m;
  } catch {
    return null;
  }
}

const options = (s: Serveur) => ({
  username: s.utilisateur,
  password: s.motdepasse,
  clientId: identifiant(),
  connectTimeout: 10_000,
  keepalive: 30,
});

export interface Ecoute {
  /** L'`id` est ajouté, sauf si le message en a déjà un. */
  envoyer(m: Omit<MessageRdv, 'id'> & { id?: string }): void;
  arreter(): void;
}

/** Une connexion par serveur, gardée ouverte. Chaque message passe par tous les serveurs. */
export class Rendezvous {
  private clients: MqttClient[] = [];
  private sujets = new Map<string, (octets: Buffer) => void>();
  private liste: Serveur[] = [];

  constructor(liste: Serveur[]) {
    this.changer(liste);
  }

  changer(liste: Serveur[]): void {
    this.liste = liste;
    this.relancer();
  }

  /** À faire quand l'adresse du laptop change : les anciennes connexions sont mortes sans le savoir. */
  relancer(): void {
    this.couper();
    this.clients = this.liste.map((s) => {
      const c = mqtt.connect(s.url, {
        ...options(s),
        reconnectPeriod: 3_000,
        reconnectOnConnackError: true,
        queueQoSZero: false, // un vieux message ne sert à rien après une coupure
        resubscribe: false, // fait plus bas, à chaque connexion
      });
      c.on('reconnect', () => (c.options.clientId = identifiant()));
      c.on('connect', () => {
        if (this.sujets.size) c.subscribe([...this.sujets.keys()], { qos: 0 }, () => {});
      });
      c.on('message', (sujet, octets) => this.sujets.get(sujet)?.(octets));
      c.on('error', () => {}); // l'état se lit avec `connectes`, et le client réessaie seul
      return c;
    });
  }

  get connectes(): number {
    return this.clients.filter((c) => c.connected).length;
  }

  /** `moi` : le sens des messages reçus. Les doublons sont retirés, sauf les offres, à répondre de nouveau. */
  ecouter(secret: Buffer, moi: Sens, recevoir: (m: MessageRdv) => void): Ecoute {
    const lecture = deriver(secret, moi);
    const envoi = deriver(secret, moi === 'vers-laptop' ? 'vers-telephone' : 'vers-laptop');
    const vus = new Set<string>();
    this.sujets.set(lecture.sujet, (octets) => {
      const m = dechiffrer(lecture, octets);
      if (!m || (vus.has(m.id) && m.type !== 'offre')) return;
      vus.add(m.id);
      if (vus.size > 500) vus.delete(vus.values().next().value!);
      recevoir(m);
    });
    for (const c of this.clients) if (c.connected) c.subscribe(lecture.sujet, { qos: 0 }, () => {});
    return {
      envoyer: (m) => {
        const octets = chiffrer(envoi, { id: identifiant(), ...m });
        if (octets.length > TAILLE_MAX) return;
        for (const c of this.clients) if (c.connected) c.publish(envoi.sujet, octets, { qos: 0, retain: false });
      },
      arreter: () => {
        this.sujets.delete(lecture.sujet);
        for (const c of this.clients) if (c.connected) c.unsubscribe(lecture.sujet, () => {});
      },
    };
  }

  private couper(): void {
    for (const c of this.clients) c.end(true);
    this.clients = [];
  }

  fermer(): void {
    this.couper();
    this.sujets.clear();
  }
}

export type Essai = 'marche' | 'refuse' | 'introuvable' | 'injoignable';

/** Se connecte, s'abonne, et vérifie qu'un message fait l'aller-retour. */
export function essayer(s: Serveur, delai = 15_000): Promise<Essai> {
  return new Promise((ok) => {
    const sujet = randomBytes(16).toString('hex');
    const c = mqtt.connect(s.url, { ...options(s), reconnectPeriod: 0 });
    const fin = (r: Essai) => {
      clearTimeout(minuteur);
      c.end(true);
      ok(r);
    };
    const minuteur = setTimeout(() => fin('injoignable'), delai);
    c.on('error', (e) => {
      const code = (e as { code?: unknown }).code;
      if (typeof code === 'number') fin([4, 5, 134, 135].includes(code) ? 'refuse' : 'injoignable');
      else fin(code === 'ENOTFOUND' ? 'introuvable' : 'injoignable');
    });
    c.on('close', () => fin('injoignable'));
    c.on('message', () => fin('marche'));
    c.on('connect', () =>
      c.subscribe(sujet, { qos: 0 }, (e, accords) => {
        // Un compte sans droit de s'abonner est refusé ici, pas à la connexion.
        if (e || accords?.some((a) => (a.qos as number) >= 128)) fin('refuse');
        else c.publish(sujet, 'essai', { qos: 0 });
      }),
    );
  });
}
