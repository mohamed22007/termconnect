import type { Outils } from './setup.ts';
import { essayer } from '../programme/rendezvous.ts';
import { garderCompte, normaliser } from '../programme/serveurs.ts';
import { demander } from './programme.ts';

const ECHECS = {
  refuse: "Nom d'utilisateur ou mot de passe refusé par le serveur.",
  introuvable: 'Adresse introuvable. Vérifiez l\'adresse et Internet.',
  injoignable: 'Le serveur ne répond pas. Vérifiez l\'adresse et Internet.',
};

/** Demande les accès d'un compte MQTT privé, les essaie, puis les garde. */
export async function rendezvous(o: Pick<Outils, 'dire' | 'demander' | 'demanderCache'>, essai = essayer): Promise<number> {
  o.dire(
    'Compte de rendez-vous privé, par exemple EMQX Serverless.\n' +
      "Il sert seulement à l'échange chiffré des adresses. Le serveur public reste utilisé en secours.",
  );
  const lire = async (question: string) => (await o.demander(question))?.trim() || null;
  const adresse = await lire('Adresse (par exemple xxx.emqxsl.com) : ');
  if (!adresse) return rien(o);
  const url = normaliser(adresse);
  if (!url) {
    o.dire('Cette adresse ne convient pas. Il faut un nom comme xxx.emqxsl.com, ou une adresse wss://.');
    return 1;
  }
  const utilisateur = await lire("Nom d'utilisateur : ");
  if (!utilisateur) return rien(o);
  const motdepasse = await o.demanderCache('Mot de passe (non affiché) : ');
  if (!motdepasse) return rien(o);

  o.dire('Essai de connexion…');
  const compte = { url, utilisateur, motdepasse };
  const r = await essai(compte);
  if (r !== 'marche') {
    o.dire(`${ECHECS[r]}\nRien n'a été enregistré. Pour réessayer : termconnect rendezvous`);
    return 1;
  }
  garderCompte(compte);
  await demander({ type: 'serveurs' });
  o.dire('La connexion marche. Accès enregistrés.');
  return 0;
}

function rien(o: Pick<Outils, 'dire'>): number {
  o.dire("\nRien n'a été changé.");
  return 1;
}
