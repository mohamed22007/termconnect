import { createHash, randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import type { Echange } from './api.ts';
import { identifiant, type Rendezvous } from './rendezvous.ts';
import { Repondeur } from './repondeur.ts';
import type { Serveur } from './serveurs.ts';
import { ajouter, cleValide, idLaptop, secondes, type Telephone } from './telephones.ts';
import { creerCertificat, type Canal, type Certificat, type Tunnel } from './tunnel.ts';

/** Un QR code à usage unique, puis la confirmation : PROTOCOLE.md, parties 2 et 3. */

export const DELAIS = { code: 300, question: 120, enregistre: 30, memoire: 600 };

export type Resultat = 'ajoute' | 'non' | 'delai' | 'expire' | 'remplace' | 'echec' | 'ecriture' | 'annule';

/** Empreinte de la clé SSH de ce laptop, comme `ssh-keygen -l`. */
export function empreinteSsh(fichier = '/etc/ssh/ssh_host_ed25519_key.pub'): Buffer {
  return createHash('sha256').update(Buffer.from(readFileSync(fichier, 'utf8').split(' ')[1]!, 'base64')).digest();
}

export const nomPropre = (nom: unknown) =>
  [...(typeof nom === 'string' ? nom : '').replace(/\p{C}/gu, '').trim()].slice(0, 40).join('') || 'Téléphone';

export class Appairage {
  /** Se termine quand le résultat est connu. Le code répond encore « expiré » ou « déjà utilisé » pendant 10 min. */
  readonly fini: Promise<Resultat>;
  telephone: Telephone | null = null;
  private readonly secret = randomBytes(32);
  private readonly fin: number;
  private readonly repondeur: Repondeur;
  private readonly commande: Echange;
  private readonly delais: typeof DELAIS;
  private resoudre!: (r: Resultat) => void;
  private resultat: Resultat | null = null;
  private minuteur: NodeJS.Timeout;
  /** Le code est réservé au premier téléphone, reconnu par son certificat. */
  private reserve: string | null = null;
  private canal: Canal | null = null;
  private tunnel: Tunnel | null = null;
  private demande: { nom: string; cle: string; code: string } | null = null;
  private accord: { telephone: string; secret: string } | null = null;

  static async creer(rdv: Rendezvous, serveurs: Serveur[], commande: Echange, delais = DELAIS, ssh = empreinteSsh()) {
    return new Appairage(rdv, serveurs, commande, delais, ssh, await creerCertificat());
  }

  private constructor(rdv: Rendezvous, serveurs: Serveur[], commande: Echange, delais: typeof DELAIS, ssh: Buffer, certificat: Certificat) {
    this.commande = commande;
    this.delais = delais;
    this.fini = new Promise((ok) => (this.resoudre = ok));
    this.fin = secondes() + delais.code;
    this.minuteur = setTimeout(() => this.terminer('expire'), delais.code * 1000);
    this.repondeur = new Repondeur(rdv, this.secret, {
      certificat,
      refuser: (empreinte) => this.refuser(empreinte),
      canal: (c, t) => this.accueillir(c, t),
    });
    const texte = {
      laptop: idLaptop(),
      secret: this.secret.toString('base64url'),
      cert: certificat.empreinte.toString('base64url'),
      ssh: ssh.toString('base64url'),
      fin: this.fin,
      rdv: serveurs,
    };
    commande.envoyer({ type: 'qr', texte: `TC1:${JSON.stringify(texte)}`, fin: this.fin });
    void this.ecouterCommande();
  }

  private async ecouterCommande(): Promise<void> {
    try {
      for await (const m of this.commande.recus) {
        if (m.type === 'reponse' && this.demande && !this.accord) m.oui === true ? this.accepter() : this.terminer('non');
      }
    } catch {
      // Commande coupée : même suite.
    }
    this.terminer('annule'); // Ctrl-C, ou fenêtre fermée
  }

  private refuser(empreinte: string): string | null {
    if (this.reserve && this.reserve !== empreinte) return 'deja_utilise';
    if (this.resultat) return this.reserve && this.resultat !== 'expire' ? 'deja_utilise' : 'expire';
    if (secondes() >= this.fin) return 'expire';
    this.reserve = empreinte;
    return null;
  }

  private accueillir(canal: Canal, tunnel: Tunnel): void {
    if (canal.nom !== 'appairage' || this.resultat) return tunnel.fermer();
    this.tunnel?.fermer(); // le même téléphone recommence
    this.canal = canal;
    this.tunnel = tunnel;
    canal.surMessage = (texte) => {
      let m: { type?: unknown; nom?: unknown; cle?: unknown };
      try {
        m = JSON.parse(String(texte));
      } catch {
        return;
      }
      if (m?.type === 'demande') this.demander(m.nom, cleValide(m.cle));
      else if (m?.type === 'enregistre' && this.accord) this.activer();
    };
  }

  private envoyer(m: object): void {
    this.canal?.envoyer(JSON.stringify(m));
  }

  private demander(nom: unknown, cle: string | null): void {
    if (this.resultat) return;
    if (!cle || (this.demande && this.demande.cle !== cle)) {
      this.envoyer({ type: 'refuse', raison: 'non' });
      this.tunnel?.fermerDoucement();
      return;
    }
    if (!this.demande) {
      this.demande = { nom: nomPropre(nom), cle, code: String(randomInt(10_000)).padStart(4, '0') };
      this.commande.envoyer({ type: 'question', nom: this.demande.nom, code: this.demande.code });
      this.attendre('delai', this.delais.question);
    }
    this.envoyer({ type: 'code', code: this.demande.code });
    if (this.accord) this.envoyerAccord(); // le premier envoi a pu se perdre
  }

  private accepter(): void {
    this.accord = { telephone: identifiant(), secret: randomBytes(32).toString('base64url') };
    this.attendre('echec', this.delais.enregistre);
    this.envoyerAccord();
  }

  private envoyerAccord(): void {
    this.envoyer({ type: 'accepte', ...this.accord, utilisateur: userInfo().username, laptop: hostname() });
  }

  /** Rien n'est écrit avant ce moment : sans « enregistre », il n'y a rien à retirer. */
  private activer(): void {
    if (this.resultat) return;
    const { telephone: id, secret } = this.accord!;
    try {
      this.telephone = ajouter({ id, secret, nom: this.demande!.nom }, this.demande!.cle);
    } catch {
      return this.terminer('ecriture');
    }
    this.terminer('ajoute');
  }

  private attendre(sinon: Resultat, duree: number): void {
    clearTimeout(this.minuteur);
    this.minuteur = setTimeout(() => this.terminer(sinon), duree * 1000);
  }

  terminer(r: Resultat): void {
    if (this.resultat) return;
    this.resultat = r;
    clearTimeout(this.minuteur);
    this.resoudre(r); // l'accès est prêt avant que le téléphone reçoive « actif »
    if (r === 'ajoute') this.envoyer({ type: 'actif' });
    else this.envoyer({ type: 'refuse', raison: r === 'delai' || r === 'echec' ? 'delai' : r === 'expire' || r === 'remplace' ? 'expire' : 'non' });
    this.tunnel?.fermerDoucement();
    setTimeout(() => this.repondeur.arreter(), this.delais.memoire * 1000).unref();
  }
}
