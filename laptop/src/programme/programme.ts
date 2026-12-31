import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cheminReglages, lireVeille } from '../reglages.ts';
import { cheminSocket, servir, type Traitement } from './api.ts';
import { Rendezvous } from './rendezvous.ts';
import { adresseDeSortie, internetRepond } from './reseau.ts';
import { serveurs } from './serveurs.ts';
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
  /** Survit à un plantage, mais pas à « stop » ni à un redémarrage du laptop. */
  private readonly marque = join(dirname(cheminSocket()), 'ouvert');

  readonly traitements: Record<string, Traitement> = {
    etat: async (_, e) => e.envoyer({ type: 'etat', ouvert: this.ouvert, rendezvous: this.etatRdv }),
    ouvrir: async (_, e) => {
      this.ouvrir();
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
    this.ouvert = true;
    writeFileSync(this.marque, '');
    const choix = lireVeille(cheminReglages());
    if (choix) this.veille = new GardeVeille(choix);
    console.log('Ouvert : en attente du téléphone.');
  }

  /** En continu : l'adresse a-t-elle changé, et le rendez-vous répond-il ? */
  private async surveiller(): Promise<void> {
    const adresse = await adresseDeSortie();
    const maintenant = Date.now();
    const reveil = maintenant - this.dernierPassage > 20_000; // le laptop dormait
    this.dernierPassage = maintenant;
    if (this.adresse !== null && (adresse !== this.adresse || reveil)) this.rdv.relancer();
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
    if (!this.ouvert) this.finir();
  }

  finir(): void {
    this.veille?.arreter();
    this.rdv.fermer();
    process.exit(0);
  }
}

/** `autres` : traitements des autres parties, par exemple « send » et « suivi » (suivi.ts). */
export async function lancer(autres: Record<string, Traitement> = {}): Promise<void> {
  // Un message d'erreur peut contenir une adresse : ne garder que son code et l'endroit du code.
  const plantage = (e: unknown) => {
    const { name, code, stack } = e as NodeJS.ErrnoException;
    console.error(`Erreur ${name} ${code ?? ''}`, (stack ?? '').split('\n').filter((l) => /^\s+at /.test(l)).join('\n'));
    process.exit(1);
  };
  process.on('uncaughtException', plantage);
  process.on('unhandledRejection', plantage);

  mkdirSync(dirname(cheminSocket()), { recursive: true, mode: 0o700 });
  const p = new Programme();
  await servir(cheminSocket(), { ...p.traitements, ...autres });
  process.on('SIGTERM', () => p.finir());
  process.on('SIGINT', () => p.finir());
}
