import { execFile } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { promisify } from 'node:util';
import * as webrtc from 'node-datachannel';

/** Une connexion WebRTC. Le reste du programme ne connaît que ce fichier : la bibliothèque peut changer (AD-10). */

const STUN = ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'];
/** Attente des adresses avant d'envoyer la description. Les suivantes partent à part. */
const COLLECTE = 2_000;

webrtc.initLogger('Fatal', () => {}); // les autres messages de la bibliothèque contiennent des adresses

/** À appeler avant de finir : sans cela, le processus ne s'arrête pas ou plante à la sortie. */
export const nettoyer = () => webrtc.cleanup();

export interface Certificat {
  certificat: string;
  cle: string;
  /** SHA-256 du certificat (DER). */
  empreinte: Buffer;
}

/** Node.js ne sait pas créer de certificat : openssl le fait, sans rien écrire sur le disque. */
export async function creerCertificat(): Promise<Certificat> {
  const args = 'req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=tc -keyout -';
  const { stdout } = await promisify(execFile)('openssl', args.split(' '));
  const bloc = (nom: string) => new RegExp(`-----BEGIN ${nom}-----[^]*?-----END ${nom}-----\n`).exec(stdout)![0];
  const certificat = bloc('CERTIFICATE');
  return {
    certificat,
    cle: bloc('PRIVATE KEY'),
    empreinte: createHash('sha256').update(new X509Certificate(certificat).raw).digest(),
  };
}

/**
 * Empreinte du certificat annoncée dans une description. WebRTC refuse ensuite tout autre certificat.
 * Une seule est permise, même répétée : avec deux, WebRTC pourrait vérifier celle que nous n'avons pas lue.
 */
export function empreinteSdp(sdp: string): string | null {
  if (new Set(sdp.match(/.*fingerprint.*/gi)).size !== 1) return null;
  const e = /^a=fingerprint:sha-256 ((?:[0-9a-f]{2}:){31}[0-9a-f]{2})\s*$/im.exec(sdp);
  return e ? e[1]!.toLowerCase() : null;
}

export class Canal {
  surMessage: (m: Buffer | string) => void = () => {};
  /** Il reste peu d'octets à envoyer : on peut continuer. */
  surPlace: () => void = () => {};
  surFin: () => void = () => {};
  private readonly dc: webrtc.DataChannel;

  constructor(dc: webrtc.DataChannel) {
    this.dc = dc;
    dc.onMessage((m) => this.surMessage(typeof m === 'string' ? m : Buffer.from(m as Buffer)));
    dc.setBufferedAmountLowThreshold(64 * 1024);
    dc.onBufferedAmountLow(() => this.surPlace());
    dc.onClosed(() => this.surFin());
    dc.onError(() => {});
  }

  get nom(): string {
    return this.dc.getLabel();
  }

  envoyer(m: Buffer | string): void {
    try {
      if (typeof m === 'string') this.dc.sendMessage(m);
      else this.dc.sendMessageBinary(m);
    } catch {
      // Canal fermé entre-temps : surFin arrive.
    }
  }

  enAttente(): number {
    try {
      return this.dc.bufferedAmount();
    } catch {
      return 0;
    }
  }
}

export interface Suites {
  /** Une adresse trouvée après l'envoi de la description. */
  candidat(candidat: string, mid: string): void;
  canal(c: Canal): void;
  /** Appelé une seule fois. */
  fin(): void;
}

export class Tunnel {
  private readonly pc: webrtc.PeerConnection;
  private readonly suites: Suites;
  private canal: Canal | null = null;
  private decrite = false;
  private distante = false;
  private avant: [string, string][] = [];
  private fini = false;

  constructor(suites: Suites, certificat?: Certificat, stun = STUN) {
    this.suites = suites;
    this.pc = new webrtc.PeerConnection('tc', {
      iceServers: stun,
      ...(certificat && { certificatePemFile: certificat.certificat, keyPemFile: certificat.cle }),
    });
    this.pc.onLocalCandidate((c, mid) => this.decrite && suites.candidat(c, mid));
    this.pc.onDataChannel((dc) => {
      if (this.canal) return; // un seul canal par tunnel
      this.ouvrir(new Canal(dc));
    });
    this.pc.onStateChange((etat) => {
      if (etat === 'failed' || etat === 'closed') this.fermer();
    });
  }

  private ouvrir(c: Canal): void {
    this.canal = c;
    c.surFin = () => this.fermer();
    this.suites.canal(c);
  }

  /** Côté téléphone. */
  async offrir(nom: string): Promise<string> {
    const dc = this.pc.createDataChannel(nom);
    dc.onOpen(() => this.ouvrir(new Canal(dc)));
    return this.decrire();
  }

  accepter(sdp: string): void {
    this.pc.setRemoteDescription(sdp, 'answer');
    this.vider();
  }

  /** Côté laptop : donne la réponse à cette offre. */
  repondre(sdp: string): Promise<string> {
    this.pc.setRemoteDescription(sdp, 'offer');
    this.vider();
    return this.decrire();
  }

  private async decrire(): Promise<string> {
    await new Promise<void>((ok) => {
      const minuteur = setTimeout(ok, COLLECTE);
      const voir = (etat: string) => {
        if (etat !== 'complete') return;
        clearTimeout(minuteur);
        ok();
      };
      this.pc.onGatheringStateChange(voir);
      voir(this.pc.gatheringState());
    });
    this.decrite = true;
    const sdp = this.fini ? undefined : this.pc.localDescription()?.sdp;
    if (!sdp) throw new Error('tunnel fermé');
    return sdp;
  }

  /** Une adresse peut arriver avant la description : elle est gardée. */
  ajouter(candidat: string, mid: string): void {
    if (this.fini) return;
    if (!this.distante) {
      if (this.avant.length < 50) this.avant.push([candidat, mid]);
      return;
    }
    try {
      this.pc.addRemoteCandidate(candidat, mid);
    } catch {
      // Adresse illisible : les autres suffisent.
    }
  }

  private vider(): void {
    this.distante = true;
    for (const [c, mid] of this.avant.splice(0)) this.ajouter(c, mid);
  }

  fermer(): void {
    if (this.fini) return;
    this.fini = true;
    this.pc.close();
    // Des messages déjà reçus attendent encore : un tunnel fermé ne doit plus rien dire.
    if (this.canal) this.canal.surMessage = () => {};
    this.canal?.surFin();
    this.suites.fin();
  }

  /** Laisse partir les derniers messages : 2 s au plus, moins si l'autre côté ferme avant. */
  fermerDoucement(): void {
    const debut = performance.now();
    const voir = () => {
      const age = performance.now() - debut;
      if (age > 2_000 || (age > 1_000 && !this.canal?.enAttente())) this.fermer();
      else if (!this.fini) setTimeout(voir, 100);
    };
    voir();
  }
}
