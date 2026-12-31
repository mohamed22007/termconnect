import mqtt from 'mqtt';
import { chiffrer, dechiffrer, type Secret } from './crypto.ts';

export interface Serveur {
  nom: string;
  url: string;
}

export const SERVEURS: Serveur[] = [
  { nom: 'HiveMQ', url: 'wss://broker.hivemq.com:8884/mqtt' },
  { nom: 'EMQX', url: 'wss://broker.emqx.io:8084/mqtt' },
];

export interface Lien {
  publier(donnees: Uint8Array): void;
  fermer(): void;
}

export type Connecteur = (
  serveur: Serveur,
  sujet: string,
  recevoir: (donnees: Uint8Array) => void,
  delaiMs: number,
) => Promise<Lien>;

export const connecterMqtt: Connecteur = (serveur, sujet, recevoir, delaiMs) =>
  new Promise((ok, echec) => {
    const client = mqtt.connect(serveur.url, {
      connectTimeout: delaiMs,
      reconnectPeriod: 2_000, // après une coupure ; un premier échec abandonne
      clean: true,
      clientId: `tc-${crypto.randomUUID()}`,
    });
    let pret = false;
    const abandonner = (raison: Error) => {
      if (pret) return; // le client se reconnecte et se réabonne seul
      clearTimeout(minuteur);
      client.end(true);
      echec(raison);
    };
    const minuteur = setTimeout(() => abandonner(new Error('délai dépassé')), delaiMs);
    client.on('error', abandonner);
    client.on('close', () => abandonner(new Error('connexion fermée')));
    client.on('message', (_sujet, donnees) => recevoir(new Uint8Array(donnees)));
    client.on('connect', () => {
      client.subscribe(sujet, { qos: 0 }, (erreur) => {
        if (erreur) return abandonner(erreur);
        if (pret) return;
        pret = true;
        clearTimeout(minuteur);
        ok({
          publier: (donnees) => {
            if (client.connected)
              client.publish(sujet, donnees as never, { qos: 0, retain: false });
          },
          fermer: () => client.end(true),
        });
      });
    });
  });

export class RendezvousImpossible extends Error {}

export interface Recu {
  message: unknown;
  serveur: string;
}

/**
 * Les deux serveurs sont utilisés en même temps. Ainsi, si HiveMQ marche pour un seul
 * des deux appareils, ils se retrouvent quand même sur EMQX.
 */
export class Rendezvous {
  dernierEnvoi: Uint8Array | null = null;
  private liens = new Map<string, Lien>();
  private ferme = false;

  private readonly secret: Secret;
  private readonly surMessage: (recu: Recu) => void;

  private constructor(secret: Secret, surMessage: (recu: Recu) => void) {
    this.secret = secret;
    this.surMessage = surMessage;
  }

  static async ouvrir(
    secret: Secret,
    surMessage: (recu: Recu) => void,
    options: { serveurs?: Serveur[]; connecteur?: Connecteur; delaiMs?: number } = {},
  ): Promise<Rendezvous> {
    const { serveurs = SERVEURS, connecteur = connecterMqtt, delaiMs = 10_000 } = options;
    const rdv = new Rendezvous(secret, surMessage);
    const essais = serveurs.map(async (serveur) => {
      const lien = await connecteur(
        serveur,
        secret.sujet,
        (donnees) => void rdv.recevoir(serveur.nom, donnees),
        delaiMs,
      );
      if (rdv.ferme) lien.fermer();
      else rdv.liens.set(serveur.nom, lien);
    });
    try {
      await Promise.any(essais); // le premier serveur prêt suffit, l'autre s'ajoute ensuite
    } catch {
      throw new RendezvousImpossible('aucun serveur de rendez-vous ne répond');
    }
    return rdv;
  }

  get serveursActifs(): string[] {
    return [...this.liens.keys()];
  }

  async envoyer(message: unknown): Promise<void> {
    const donnees = await chiffrer(this.secret.cle, message);
    this.dernierEnvoi = donnees;
    for (const lien of this.liens.values()) lien.publier(donnees);
  }

  fermer(): void {
    this.ferme = true;
    for (const lien of this.liens.values()) lien.fermer();
    this.liens.clear();
  }

  private async recevoir(serveur: string, donnees: Uint8Array): Promise<void> {
    const message = await dechiffrer(this.secret.cle, donnees);
    if (message !== null && !this.ferme) this.surMessage({ message, serveur });
  }
}
