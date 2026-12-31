import { identifiant, type Ecoute, type MessageRdv, type Rendezvous } from './rendezvous.ts';
import { empreinteSdp, Tunnel, type Canal, type Certificat } from './tunnel.ts';

/** Temps donné à un tunnel pour s'ouvrir. */
const OUVERTURE = 30_000;

export interface Accueil {
  /** Raison du refus, ou null pour répondre. `empreinte` : celle du certificat de l'autre appareil. */
  refuser(empreinte: string): string | null;
  canal(c: Canal, t: Tunnel): void;
  certificat?: Certificat;
}

/** Répond aux offres protégées par un secret. Une offre ne ferme jamais un tunnel déjà ouvert. */
export class Repondeur {
  private readonly ecoute: Ecoute;
  private readonly accueil: Accueil;
  private courant: { essai: string; tunnel: Tunnel; ouvert: boolean } | null = null;
  /** Messages déjà envoyés pour chaque offre : une offre répétée reçoit les mêmes. */
  private envoyes = new Map<string, MessageRdv[]>();
  /** Adresses arrivées avant leur offre. */
  private avant: MessageRdv[] = [];

  constructor(rdv: Rendezvous, secret: Buffer, accueil: Accueil) {
    this.accueil = accueil;
    this.ecoute = rdv.ecouter(secret, 'vers-laptop', (m) => {
      if (m.type === 'offre' && m.sdp) void this.offre(m, m.sdp);
      else if (m.type === 'candidat' && m.candidat) this.candidat(m);
    });
  }

  private candidat(m: MessageRdv): void {
    if (this.courant?.essai === m.essai) this.courant.tunnel.ajouter(m.candidat!, m.mid ?? '0');
    else {
      if (this.avant[0]?.essai !== m.essai) this.avant = [];
      if (this.avant.length < 50) this.avant.push(m);
    }
  }

  private async offre({ id, essai }: MessageRdv, sdp: string): Promise<void> {
    const deja = this.envoyes.get(id);
    if (deja) return deja.forEach((m) => this.ecoute.envoyer(m));
    const empreinte = empreinteSdp(sdp);
    if (!empreinte) return;

    const messages: MessageRdv[] = [];
    this.envoyes.set(id, messages);
    if (this.envoyes.size > 50) this.envoyes.delete(this.envoyes.keys().next().value!);
    const envoyer = (m: Partial<MessageRdv> & { type: string }) => {
      const complet = { id: identifiant(), essai, ...m };
      messages.push(complet);
      this.ecoute.envoyer(complet);
    };

    const raison = this.accueil.refuser(empreinte);
    if (raison) return envoyer({ type: 'refus', raison });

    if (this.courant && !this.courant.ouvert) this.courant.tunnel.fermer();
    const tunnel = new Tunnel(
      {
        candidat: (candidat, mid) => envoyer({ type: 'candidat', candidat, mid }),
        canal: (c) => {
          clearTimeout(minuteur);
          moi.ouvert = true;
          this.accueil.canal(c, tunnel);
        },
        fin: () => clearTimeout(minuteur),
      },
      this.accueil.certificat,
    );
    const minuteur = setTimeout(() => tunnel.fermer(), OUVERTURE);
    const moi = { essai, tunnel, ouvert: false };
    this.courant = moi;
    try {
      const reponse = tunnel.repondre(sdp);
      for (const m of this.avant.splice(0)) this.candidat(m);
      envoyer({ type: 'reponse', sdp: await reponse });
    } catch {
      tunnel.fermer(); // offre illisible, ou remplacée entre-temps
    }
  }

  /** « Refais une offre » : l'adresse du laptop a changé, ou le tunnel est mort. */
  rappeler(): void {
    this.ecoute.envoyer({ essai: identifiant(), type: 'rappel' });
  }

  /** Les tunnels ouverts restent ouverts. */
  arreter(): void {
    this.ecoute.arreter();
    if (this.courant && !this.courant.ouvert) this.courant.tunnel.fermer();
  }
}
