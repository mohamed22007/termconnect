import {
  adressesPubliques,
  famille,
  famillePort,
  memeReseau,
  separerCandidats,
  type Famille,
} from './reseau.ts';
import { codeValide, deriverSecret, type Secret } from './crypto.ts';
import { Rendezvous, RendezvousImpossible, type Recu } from './rendezvous.ts';

export type Etat =
  | { nom: 'repos' }
  | { nom: 'recherche'; serveurs: string[] }
  | { nom: 'adresses-recues'; serveur: string }
  | { nom: 'connecte'; serveur: string; famille: Famille | null; memeReseau: boolean }
  | { nom: 'bloque' }
  | { nom: 'perdue' }
  | { nom: 'introuvable' }
  | { nom: 'rendezvous-impossible' }
  | { nom: 'pas-internet' }
  | { nom: 'code-invalide' };

export interface MessageTest {
  id: string;
  sens: 'envoye' | 'recu';
  texte: string;
  tempsMs: number | null;
}

type Signal =
  | { v: 1; type: 'bonjour'; de: string; reseau?: string }
  | { v: 1; type: 'offre' | 'reponse'; de: string; reseau?: string; pour: string; sdp: string };

type Donnee =
  | { type: 'message'; id: string; texte: string }
  | { type: 'accuse'; id: string }
  | { type: 'temps'; id: string; ms: number }
  | { type: 'famille'; famille: Famille };

export interface Options {
  iceServers: RTCIceServer[];
  /** Nom du réseau de cet appareil, envoyé chiffré à l'autre. */
  reseau?: string;
  surEtat: (etat: Etat) => void;
  surMessage: (message: MessageTest) => void;
  surEnvoiChiffre?: (donnees: Uint8Array) => void;
  delais?: Partial<typeof DELAIS>;
  ouvrirRendezvous?: typeof Rendezvous.ouvrir;
  creerPair?: (config: RTCConfiguration) => RTCPeerConnection;
  enLigne?: () => boolean;
  internetRepond?: () => Promise<boolean>;
  deriver?: (code: string) => Promise<Secret>;
}

export const DELAIS = {
  /** Attente de l'autre appareil. */
  attente: 30_000,
  /** Échange des adresses, une fois l'autre appareil trouvé. */
  recherche: 30_000,
  connexion: 30_000,
  repetition: 2_000,
  collecte: 5_000,
  coupure: 5_000,
};

function estSignal(m: unknown): m is Signal {
  if (typeof m !== 'object' || m === null) return false;
  const s = m as Record<string, unknown>;
  if (s.v !== 1 || typeof s.de !== 'string') return false;
  if (s.reseau !== undefined && typeof s.reseau !== 'string') return false;
  if (s.type === 'bonjour') return true;
  return (
    (s.type === 'offre' || s.type === 'reponse') &&
    typeof s.pour === 'string' &&
    typeof s.sdp === 'string'
  );
}

/** Un essai complet : rendez-vous, échange des adresses, puis connexion directe. */
export class Session {
  etat: Etat = { nom: 'repos' };
  private readonly moi = crypto.randomUUID();
  private readonly delais: typeof DELAIS;
  private rdv: Rendezvous | null = null;
  private pair: RTCPeerConnection | null = null;
  private canal: RTCDataChannel | null = null;
  private autre: string | null = null;
  private oublies = new Set<string>();
  /** Nom du réseau donné par l'autre appareil. */
  reseauAutre: string | null = null;
  private descriptionEnvoyee: Signal | null = null;
  private serveur = '';
  private echangeFini = false;
  private termine = false;
  private minuteurs = new Set<ReturnType<typeof setTimeout>>();
  private minuteurRepetition: ReturnType<typeof setTimeout> | undefined;
  private minuteurCoupure: ReturnType<typeof setTimeout> | null = null;
  private envois = new Map<string, { debut: number; texte: string }>();
  private recus = new Map<string, string>();

  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
    this.delais = { ...DELAIS, ...options.delais };
  }

  async demarrer(code: string): Promise<void> {
    if (!codeValide(code)) return this.finir({ nom: 'code-invalide' });
    const enLigne = this.options.enLigne ?? (() => navigator.onLine);
    if (!enLigne()) return this.finir({ nom: 'pas-internet' });
    this.changer({ nom: 'recherche', serveurs: [] });
    const attendre = () =>
      this.apres(this.delais.attente, () => {
        if (this.autre)
          attendre(); // un échange est en cours, avec son propre délai
        else this.finir({ nom: 'introuvable' });
      });
    attendre();
    const secret = await (this.options.deriver ?? deriverSecret)(code);
    if (this.termine) return;
    try {
      const ouvrir = this.options.ouvrirRendezvous ?? Rendezvous.ouvrir;
      const rdv = await ouvrir(secret, (recu) => void this.recevoir(recu));
      if (this.termine) return rdv.fermer();
      this.rdv = rdv;
    } catch (erreur) {
      if (erreur instanceof RendezvousImpossible) {
        const internet = await (this.options.internetRepond?.() ?? true);
        return this.finir({ nom: internet ? 'rendezvous-impossible' : 'pas-internet' });
      }
      throw erreur;
    }
    this.repeter();
  }

  envoyerMessage(texte: string): void {
    if (this.canal?.readyState !== 'open') return;
    const id = crypto.randomUUID();
    this.envois.set(id, { debut: performance.now(), texte });
    this.options.surMessage({ id, sens: 'envoye', texte, tempsMs: null });
    this.ecrire({ type: 'message', id, texte });
  }

  arreter(): void {
    this.termine = true;
    this.nettoyer();
  }

  /** Répète le dernier message utile : MQTT peut en perdre, ou l'autre page peut arriver plus tard. */
  private repeter(): void {
    if (this.termine || !this.rdv || this.echangeFini) return;
    if (this.etat.nom === 'recherche') {
      this.changer({ nom: 'recherche', serveurs: this.rdv.serveursActifs });
    }
    if (this.descriptionEnvoyee) void this.signaler(this.descriptionEnvoyee);
    else if (!this.autre) void this.signaler(this.bonjour());
    clearTimeout(this.minuteurRepetition);
    this.minuteurRepetition = setTimeout(() => this.repeter(), this.delais.repetition);
  }

  private bonjour(): Signal {
    return { v: 1, type: 'bonjour', de: this.moi, reseau: this.options.reseau };
  }

  private choisir(message: Signal): void {
    const id = message.de;
    this.autre = id;
    this.reseauAutre = message.reseau ?? null;
    this.apres(this.delais.recherche, () => {
      if (this.autre === id && !this.echangeFini) this.finir({ nom: 'introuvable' });
    });
  }

  /** L'autre page a été rechargée pendant l'échange : on recommence avec la nouvelle. */
  private oublierAutre(): void {
    this.oublies.add(this.autre!);
    this.autre = null;
    this.descriptionEnvoyee = null;
    const ancienne = this.pair;
    this.pair = null;
    this.canal = null;
    ancienne?.close();
    this.echangeFini = false;
    this.changer({ nom: 'recherche', serveurs: this.rdv?.serveursActifs ?? [] });
    this.repeter();
  }

  private async signaler(signal: Signal): Promise<void> {
    if (!this.rdv) return;
    await this.rdv.envoyer(signal);
    if (this.rdv?.dernierEnvoi) this.options.surEnvoiChiffre?.(this.rdv.dernierEnvoi);
  }

  private async recevoir({ message, serveur }: Recu): Promise<void> {
    if (this.termine || this.etat.nom === 'connecte') return;
    if (!estSignal(message) || message.de === this.moi || this.oublies.has(message.de)) return;
    if (message.type !== 'bonjour' && message.pour !== this.moi) return;
    if (this.autre && message.de !== this.autre) this.oublierAutre();

    let pair = this.pair;
    try {
      if (message.type === 'bonjour') {
        // Celui qui a le plus petit identifiant fait l'offre : pas de double offre.
        if (this.autre) return;
        // Réponse immédiate : dans un onglet caché, les répétitions sont ralenties.
        if (this.moi > message.de) return await this.signaler(this.bonjour());
        this.choisir(message);
        pair = this.preparerPair();
        this.brancherCanal(pair.createDataChannel('test'));
        await this.decrire(pair, 'offre', message.de);
      } else if (message.type === 'offre') {
        if (this.autre) {
          // Offre répétée : notre réponse s'est perdue.
          if (this.descriptionEnvoyee) await this.signaler(this.descriptionEnvoyee);
          return;
        }
        this.choisir(message);
        pair = this.preparerPair();
        pair.ondatachannel = (e) => this.brancherCanal(e.channel);
        // Les adresses de l'autre sont ajoutées après notre propre collecte : si la connexion
        // s'ouvre pendant la collecte, Chrome l'arrête et notre adresse publique manque.
        const { sansCandidats, candidats } = separerCandidats(message.sdp);
        await pair.setRemoteDescription({ type: 'offer', sdp: sansCandidats });
        await this.decrire(pair, 'reponse', message.de);
        if (this.pair !== pair) return;
        for (const candidate of candidats) {
          await pair.addIceCandidate({ candidate, sdpMLineIndex: 0 });
        }
        this.adressesRecues(serveur);
      } else if (pair?.signalingState === 'have-local-offer') {
        this.reseauAutre = message.reseau ?? this.reseauAutre;
        await pair.setRemoteDescription({ type: 'answer', sdp: message.sdp });
        if (this.pair !== pair) return;
        this.adressesRecues(serveur);
      }
    } catch (erreur) {
      if (this.termine || this.pair !== pair) return; // connexion déjà abandonnée
      console.error(erreur);
      this.finir({ nom: 'bloque' });
    }
  }

  private preparerPair(): RTCPeerConnection {
    const creer = this.options.creerPair ?? ((c) => new RTCPeerConnection(c));
    const pair = creer({ iceServers: this.options.iceServers });
    this.pair = pair;
    pair.onconnectionstatechange = () => {
      if (this.pair === pair) this.surveiller(pair.connectionState);
    };
    return pair;
  }

  private async decrire(
    pair: RTCPeerConnection,
    type: 'offre' | 'reponse',
    pour: string,
  ): Promise<void> {
    await pair.setLocalDescription();
    await this.attendreCollecte(pair);
    if (this.termine || this.pair !== pair) return;
    this.descriptionEnvoyee = {
      v: 1,
      type,
      de: this.moi,
      reseau: this.options.reseau,
      pour,
      sdp: pair.localDescription!.sdp,
    };
    await this.signaler(this.descriptionEnvoyee);
  }

  private attendreCollecte(pair: RTCPeerConnection): Promise<void> {
    if (pair.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((fini) => {
      this.apres(this.delais.collecte, fini);
      pair.addEventListener('icegatheringstatechange', () => {
        if (pair.iceGatheringState === 'complete') fini();
      });
    });
  }

  private adressesRecues(serveur: string): void {
    if (this.termine || this.echangeFini) return;
    this.echangeFini = true;
    this.serveur = serveur;
    if (this.etat.nom === 'recherche') this.changer({ nom: 'adresses-recues', serveur });
    const pair = this.pair;
    this.apres(this.delais.connexion, () => {
      if (this.pair === pair && this.etat.nom === 'adresses-recues') this.finir({ nom: 'bloque' });
    });
  }

  private brancherCanal(canal: RTCDataChannel): void {
    this.canal = canal;
    canal.onopen = () => {
      if (this.canal === canal) void this.ouvert();
    };
    canal.onmessage = (e) => this.lire(String(e.data));
    canal.onclose = () => {
      if (this.canal === canal && this.etat.nom === 'connecte') this.finir({ nom: 'perdue' });
    };
    if (canal.readyState === 'open') void this.ouvert();
  }

  private async ouvert(): Promise<void> {
    if (this.termine || this.etat.nom === 'connecte' || !this.pair) return;
    const locales = adressesPubliques(this.pair.localDescription?.sdp ?? '');
    const distantes = adressesPubliques(this.pair.remoteDescription?.sdp ?? '');
    const pair = this.pair;
    const utilisee = await familleUtilisee(pair);
    if (this.termine || this.pair !== pair) return;
    this.echangeFini = true;
    this.changer({
      nom: 'connecte',
      serveur: this.serveur,
      famille: utilisee,
      memeReseau: memeReseau(locales, distantes),
    });
    if (utilisee) this.ecrire({ type: 'famille', famille: utilisee });
    // Le rendez-vous ne sert plus : tout passe maintenant en direct.
    this.rdv?.fermer();
    this.rdv = null;
  }

  private surveiller(etat: RTCPeerConnectionState): void {
    if (this.termine) return;
    if (this.minuteurCoupure) clearTimeout(this.minuteurCoupure);
    this.minuteurCoupure = null;
    if (etat === 'failed') {
      this.finir({ nom: this.etat.nom === 'connecte' ? 'perdue' : 'bloque' });
    } else if (etat === 'disconnected' && this.etat.nom === 'connecte') {
      this.minuteurCoupure = setTimeout(() => this.finir({ nom: 'perdue' }), this.delais.coupure);
    }
  }

  private lire(brut: string): void {
    let d: Donnee;
    try {
      d = JSON.parse(brut) as Donnee;
    } catch {
      return;
    }
    if (d.type === 'famille') {
      // Chrome cache parfois l'adresse d'un côté : l'autre appareil complète.
      if (this.etat.nom === 'connecte' && !this.etat.famille && /^IPv[46]$/.test(d.famille)) {
        this.changer({ ...this.etat, famille: d.famille });
      }
    } else if (d.type === 'message') {
      this.recus.set(d.id, d.texte);
      this.options.surMessage({ id: d.id, sens: 'recu', texte: d.texte, tempsMs: null });
      this.ecrire({ type: 'accuse', id: d.id });
    } else if (d.type === 'accuse') {
      const envoi = this.envois.get(d.id);
      if (!envoi) return;
      this.envois.delete(d.id);
      const ms = Math.max(1, Math.round(performance.now() - envoi.debut));
      this.options.surMessage({ id: d.id, sens: 'envoye', texte: envoi.texte, tempsMs: ms });
      this.ecrire({ type: 'temps', id: d.id, ms });
    } else if (d.type === 'temps') {
      const texte = this.recus.get(d.id);
      if (texte === undefined) return;
      this.recus.delete(d.id);
      this.options.surMessage({ id: d.id, sens: 'recu', texte, tempsMs: d.ms });
    }
  }

  private ecrire(d: Donnee): void {
    if (this.canal?.readyState === 'open') this.canal.send(JSON.stringify(d));
  }

  private changer(etat: Etat): void {
    this.etat = etat;
    this.options.surEtat(etat);
  }

  private finir(etat: Etat): void {
    if (this.termine) return;
    this.termine = true;
    this.nettoyer();
    this.changer(etat);
  }

  private nettoyer(): void {
    for (const m of this.minuteurs) clearTimeout(m);
    this.minuteurs.clear();
    clearTimeout(this.minuteurRepetition);
    if (this.minuteurCoupure) clearTimeout(this.minuteurCoupure);
    this.rdv?.fermer();
    this.rdv = null;
    this.pair?.close();
  }

  private apres(ms: number, action: () => void): void {
    const m = setTimeout(() => {
      this.minuteurs.delete(m);
      action();
    }, ms);
    this.minuteurs.add(m);
  }
}

/** Lit la famille d'adresse du chemin réellement utilisé. */
export async function familleUtilisee(pair: RTCPeerConnection): Promise<Famille | null> {
  const stats = await pair.getStats();
  let choisi: string | undefined;
  stats.forEach((s) => {
    if (s.type === 'transport' && s.selectedCandidatePairId) choisi = s.selectedCandidatePairId;
  });
  const paire = choisi ? stats.get(choisi) : undefined;
  if (!paire) return null;
  for (const [id, description] of [
    [paire.remoteCandidateId, pair.remoteDescription],
    [paire.localCandidateId, pair.localDescription],
  ] as const) {
    const c = stats.get(id);
    const f = famille(c?.address ?? '') ?? famillePort(description?.sdp ?? '', c?.port);
    if (f) return f;
  }
  return null;
}
