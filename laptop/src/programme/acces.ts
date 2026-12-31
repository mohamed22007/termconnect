import { connect } from 'node:net';
import { encoder, Flux, surveiller, type Bonjour, type RaisonFin, type Trame } from './lien.ts';
import type { Rendezvous } from './rendezvous.ts';
import { Repondeur } from './repondeur.ts';
import { noterConnexion, secondes, type Telephone } from './telephones.ts';
import type { Canal, Tunnel } from './tunnel.ts';

/** Délai par défaut avant d'abandonner un lien coupé. L'app peut le changer. */
const DELAI = 300;
// Pas tout de suite : pendant un changement de tunnel, l'ancien peut finir juste avant que le nouveau serve.
const RAPPELS = [1, 2, 5, 10, 15];

interface Lien {
  id: string;
  flux: Flux;
  depuis: number;
  delai: number;
  /** Numéro du dernier tunnel accepté : le plus grand gagne. */
  numero: number;
  tunnel: { canal: Canal; tunnel: Tunnel } | null;
  abandon: NodeJS.Timeout | null;
}

export interface EtatTelephone {
  id: string;
  nom: string;
  etat: 'connecte' | 'reconnexion';
  depuis: number;
}

export interface Options {
  /** Appelé quand un lien est mort pour de bon, après la coupure de SSH. */
  perdu: (telephone: string) => void;
  portSsh?: number;
}

/** L'accès d'un téléphone ajouté : ses offres, son lien et sa connexion SSH. */
export class Acces {
  private lien: Lien | null = null;
  private revoque: boolean;
  private rappel: NodeJS.Timeout | null = null;
  private readonly repondeur: Repondeur;
  private readonly telephone: Telephone;
  private readonly o: Options;

  constructor(rdv: Rendezvous, telephone: Telephone, o: Options) {
    this.telephone = telephone;
    this.o = o;
    this.revoque = telephone.revoque !== null;
    this.repondeur = new Repondeur(rdv, Buffer.from(telephone.secret, 'base64url'), {
      refuser: () => (this.revoque ? 'revoque' : null),
      canal: (c, t) => this.accueillir(c, t),
    });
  }

  etat(): EtatTelephone | null {
    if (!this.lien) return null;
    const { id, nom } = this.telephone;
    return { id, nom, etat: this.lien.tunnel ? 'connecte' : 'reconnexion', depuis: this.lien.depuis };
  }

  /** Un nouveau tunnel. Il commence par BONJOUR, sinon il est fermé. */
  private accueillir(canal: Canal, tunnel: Tunnel): void {
    if (canal.nom !== 'lien' || this.revoque) return tunnel.fermer();
    let lien: Lien | null = null;
    let recuAvant = 0;
    let numero = 0;
    let arreter = () => {};
    const attente = setTimeout(() => tunnel.fermer(), 15_000);
    const moi = { canal, tunnel };

    const recevoir = (t: Trame) => {
      if (!lien) {
        clearTimeout(attente);
        if (t.type !== 1) return tunnel.fermer();
        lien = this.saluer(t.json, moi);
        recuAvant = t.json.recu;
        numero = t.json.tunnel;
        return;
      }
      if (this.lien !== lien) return lien.tunnel === moi ? undefined : tunnel.fermer(); // fini : FIN est en train de partir
      // Reprise : le premier message prouve que le téléphone a reçu notre BONJOUR. L'ancien tunnel sert jusque-là.
      if (lien.tunnel !== moi) {
        if (numero < lien.numero) return tunnel.fermer(); // un tunnel plus récent a été salué
        this.activer(lien, moi, recuAvant);
      }
      this.traiter(lien, t, tunnel);
    };
    canal.surFin = ((avant) => () => {
      clearTimeout(attente);
      arreter();
      avant();
      if (lien?.tunnel === moi && this.lien === lien) this.coupure(lien);
    })(canal.surFin);
    arreter = surveiller(canal, tunnel, recevoir);
  }

  /** null : le tunnel est refusé. */
  private saluer(b: Bonjour, t: { canal: Canal; tunnel: Tunnel }): Lien | null {
    const fermer = () => (t.tunnel.fermer(), null);
    if (this.revoque || b.version !== 1 || b.telephone !== this.telephone.id || typeof b.lien !== 'string') return fermer();
    if (!Number.isSafeInteger(b.tunnel) || !Number.isSafeInteger(b.recu)) return fermer();
    const repondre = (recu: number) =>
      t.canal.envoyer(encoder({ type: 1, json: { version: 1, telephone: b.telephone, lien: b.lien, tunnel: b.tunnel, mode: b.mode, recu } }));

    // « nouveau » pour un lien connu : notre premier BONJOUR s'est perdu.
    if (this.lien?.id === b.lien && this.lien.flux.possible(b.recu)) {
      if (b.tunnel <= this.lien.numero) return fermer();
      this.lien.numero = b.tunnel;
      repondre(this.lien.flux.recu);
      return this.lien;
    }
    if (b.mode !== 'nouveau' || this.lien?.id === b.lien) {
      t.canal.envoyer(encoder({ type: 7, json: { raison: 'lien_inconnu' } }));
      t.tunnel.fermerDoucement();
      return null;
    }
    this.finir(null); // l'app a redémarré : l'ancien lien ne servira plus
    const ssh = connect(this.o.portSsh ?? 22, '127.0.0.1');
    ssh.setNoDelay(true);
    ssh.once('error', () => console.log('La connexion à SSH a échoué. Vérifiez avec « termconnect setup ».'));
    const lien: Lien = { id: b.lien, flux: new Flux(ssh), depuis: secondes(), delai: DELAI, numero: b.tunnel, tunnel: null, abandon: null };
    lien.flux.surFin = () => this.lien === lien && this.finir('utilisateur'); // sshd a fermé la session
    this.lien = lien;
    repondre(0);
    this.activer(lien, t, 0);
    noterConnexion(this.telephone.id);
    console.log('Téléphone connecté.');
    return lien;
  }

  private activer(lien: Lien, t: { canal: Canal; tunnel: Tunnel }, recu: number): void {
    const ancien = lien.tunnel;
    lien.tunnel = t;
    if (lien.abandon) clearTimeout(lien.abandon);
    lien.abandon = null;
    this.arreterRappels();
    lien.flux.brancher(t.canal, recu);
    ancien?.tunnel.fermer();
  }

  private traiter(lien: Lien, t: Trame, tunnel: Tunnel): void {
    if (t.type === 2) {
      if (!lien.flux.recevoir(t.position, t.donnees)) tunnel.fermer();
    } else if (t.type === 3) {
      if (!lien.flux.confirmer(t.recu)) tunnel.fermer();
    } else if (t.type === 6) {
      if (Number.isFinite(t.json.delai)) lien.delai = Math.min(3600, Math.max(60, t.json.delai));
    } else if (t.type === 7) this.finir(null);
  }

  /** Le dernier tunnel est mort. Le lien et SSH attendent la suite. */
  private coupure(lien: Lien): void {
    lien.tunnel = null;
    lien.flux.debrancher();
    lien.abandon = setTimeout(() => this.finir('delai'), lien.delai * 1000);
    console.log('Connexion coupée : reconnexion en cours.');
    this.rappeler();
  }

  /** Demande au téléphone une nouvelle offre, plusieurs fois, jusqu'au prochain tunnel. */
  rappeler(): void {
    if (!this.lien) return;
    this.arreterRappels();
    const fin = performance.now() + this.lien.delai * 1000;
    let n = 0;
    const suivant = () => {
      const attente = n < RAPPELS.length ? RAPPELS[n]! - (RAPPELS[n - 1] ?? 0) : 15;
      n++;
      this.rappel = setTimeout(() => {
        if (performance.now() > fin) return;
        this.repondeur.rappeler();
        suivant();
      }, attente * 1000);
    };
    suivant();
  }

  private arreterRappels(): void {
    if (this.rappel) clearTimeout(this.rappel);
    this.rappel = null;
  }

  /** Coupe SSH et le lien pour de bon. `raison` est dite au téléphone, sauf si c'est lui qui part. */
  finir(raison: RaisonFin | null): void {
    const lien = this.lien;
    if (!lien) return;
    this.lien = null;
    this.arreterRappels();
    if (lien.abandon) clearTimeout(lien.abandon);
    lien.flux.detruire();
    if (lien.tunnel) {
      if (raison) lien.tunnel.canal.envoyer(encoder({ type: 7, json: { raison } }));
      lien.tunnel.tunnel.fermerDoucement();
    }
    noterConnexion(this.telephone.id);
    console.log('Téléphone déconnecté.');
    this.o.perdu(this.telephone.id);
  }

  /** L'accès est déjà retiré des fichiers. Répond maintenant « accès retiré » à chaque offre. */
  retirer(): void {
    this.revoque = true;
    this.finir('revoque');
  }
}
