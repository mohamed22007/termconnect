import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as attendre } from 'node:timers/promises';
import { cheminReglages, lireVeille } from '../reglages.ts';
import { Acces } from './acces.ts';
import { cheminSocket, servir, type Echange, type Traitement } from './api.ts';
import { Appairage, empreinteSsh } from './appairage.ts';
import { Rendezvous } from './rendezvous.ts';
import { adresseDeSortie, internetRepond } from './reseau.ts';
import { serveurs } from './serveurs.ts';
import { creerSuivi, lienPerdu } from './suivi.ts';
import { actifs, retirer, telephones } from './telephones.ts';
import { nettoyer } from './tunnel.ts';
import { GardeVeille } from './veille.ts';

/** `attente` : on ne sait pas encore. */
export type EtatRdv = 'attente' | 'pret' | 'pas_internet' | 'panne';

/**
 * Le programme du laptop, lancé par systemd. Deux modes :
 * - fermé, au départ : il sert seulement à « pair », puis s'arrête ;
 * - ouvert, après « start » : les téléphones ajoutés peuvent se connecter.
 */
class Programme {
  private ouvert = false;
  private rdv = new Rendezvous(serveurs());
  private etatRdv: EtatRdv = 'attente';
  private adresse: string | null = null;
  private dernierPassage = Date.now();
  private sansServeur = performance.now();
  private veille: GardeVeille | null = null;
  private appairage: Appairage | null = null;
  /** Les téléphones ajoutés, et ceux à qui répondre « accès retiré ». Vide si le programme n'est pas ouvert. */
  private acces = new Map<string, Acces>();
  /** Commandes « pair » en cours. */
  private pairs = 0;
  /** Survit à un plantage, mais pas à « stop » ni à un redémarrage du laptop. */
  private readonly marque = join(dirname(cheminSocket()), 'ouvert');

  readonly traitements: Record<string, Traitement> = {
    etat: async (_, e) => {
      const liens = [...this.acces.values()].flatMap((a) => a.etat() ?? []);
      e.envoyer({ type: 'etat', ouvert: this.ouvert, rendezvous: this.etatRdv, telephones: liens });
    },
    ouvrir: async (_, e) => {
      this.ouvrir();
      e.envoyer({ type: 'fait' });
    },
    pair: async (_, e) => {
      this.pairs++;
      try {
        await this.apparier(e);
      } finally {
        this.pairs--;
        setTimeout(() => this.finirSiInutile(), 3_000); // le temps d'envoyer le dernier message au téléphone
      }
    },
    /** D'abord les fichiers, ensuite la connexion en cours. */
    revoke: async (demande, e) => {
      const id = String(demande.telephone);
      try {
        retirer(id);
      } finally {
        this.acces.get(id)?.retirer(); // même si les fichiers n'ont pas pu être changés
      }
      e.envoyer({ type: 'fait' });
    },
    /** Les accès au rendez-vous ont changé. */
    serveurs: async (_, e) => {
      this.rdv.changer(serveurs());
      e.envoyer({ type: 'fait' });
    },
  };

  constructor() {
    if (existsSync(this.marque)) this.ouvrir();
    void this.surveiller();
    setTimeout(() => this.finirSiInutile(), 15_000);
  }

  private ouvrir(): void {
    if (this.ouvert) return;
    telephones(); // un fichier abîmé s'arrête ici, avant de se dire ouvert
    this.ouvert = true;
    writeFileSync(this.marque, '');
    this.accueillir();
    const choix = lireVeille(cheminReglages());
    if (choix) this.veille = new GardeVeille(choix);
    console.log('Ouvert : en attente du téléphone.');
  }

  private accueillir(): void {
    if (!this.ouvert) return;
    for (const t of telephones()) {
      if (!this.acces.has(t.id)) this.acces.set(t.id, new Acces(this.rdv, t, { perdu: lienPerdu }));
    }
  }

  private async apparier(e: Echange): Promise<void> {
    while (this.etatRdv === 'attente') await attendre(100);
    if (this.etatRdv !== 'pret') return e.envoyer({ type: 'erreur', raison: this.etatRdv });
    let ssh: Buffer;
    try {
      ssh = empreinteSsh();
    } catch {
      return e.envoyer({ type: 'erreur', raison: 'ssh' });
    }
    this.appairage?.terminer('remplace'); // un seul code à la fois
    const a = await Appairage.creer(this.rdv, serveurs(), e, undefined, ssh);
    this.appairage?.terminer('remplace');
    this.appairage = a;
    const resultat = await a.fini;
    console.log(`Appairage : ${resultat}.`);
    if (resultat === 'ajoute') this.accueillir();
    e.envoyer({ type: 'fini', resultat });
  }

  /** En continu : l'adresse a-t-elle changé, et le rendez-vous répond-il ? */
  private async surveiller(): Promise<void> {
    const adresse = await adresseDeSortie();
    const maintenant = Date.now();
    const reveil = maintenant - this.dernierPassage > 20_000; // le laptop dormait
    this.dernierPassage = maintenant;
    if (this.adresse !== null && (adresse !== this.adresse || reveil)) {
      this.rdv.relancer();
      for (const a of this.acces.values()) a.rappeler();
    }
    this.adresse = adresse;

    const avant = this.etatRdv;
    if (adresse && this.rdv.connectes) {
      this.etatRdv = 'pret';
      this.sansServeur = performance.now();
    } else if (!adresse || !(await internetRepond())) {
      this.etatRdv = 'pas_internet';
      this.sansServeur = performance.now();
    } else {
      // Internet marche : laisser 10 s aux serveurs avant de les dire en panne.
      this.etatRdv = performance.now() - this.sansServeur > 10_000 ? 'panne' : 'attente';
    }
    if (avant !== this.etatRdv) console.log(`Rendez-vous : ${this.etatRdv}.`);
    setTimeout(() => void this.surveiller(), this.etatRdv === 'attente' ? 300 : 3_000);
  }

  private finirSiInutile(): void {
    if (!this.ouvert && !this.pairs) void this.finir();
  }

  async finir(): Promise<void> {
    this.veille?.arreter();
    const liens = [...this.acces.values()].filter((a) => a.etat());
    for (const a of liens) a.finir('stop');
    if (liens.length) await attendre(1_200); // le temps de prévenir les téléphones
    this.rdv.fermer();
    nettoyer();
    process.exit(0);
  }
}

export async function lancer(): Promise<void> {
  // Un message d'erreur peut contenir une adresse : ne garder que son code et l'endroit du code.
  const plantage = (e: unknown) => {
    const { name, code, stack } = e as NodeJS.ErrnoException;
    console.error(`Erreur ${name} ${code ?? ''}`, (stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).join('\n'));
    process.exit(1);
  };
  process.on('uncaughtException', plantage);
  process.on('unhandledRejection', plantage);

  mkdirSync(dirname(cheminSocket()), { recursive: true, mode: 0o700 });
  let p: Programme;
  try {
    p = new Programme();
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1); // sinon les connexions déjà ouvertes le gardent en vie, sourd aux commandes
  }
  await servir(cheminSocket(), { ...p.traitements, ...creerSuivi(actifs) });
  process.on('SIGTERM', () => void p.finir());
  process.on('SIGINT', () => void p.finir());
}
