import { setup } from './commandes/setup.ts';
import { outils } from './systeme.ts';

// Remplacé par le numéro du tag au moment de la construction.
declare const __VERSION__: string;

const AIDE = `Term Connect ${__VERSION__}

Usage : termconnect <commande>

Commandes :
  setup            prépare ce laptop, en demandant votre accord pour chaque réglage
  pair             ajoute un téléphone, avec un QR code
  start            rend ce laptop joignable par vos téléphones
  stop             coupe l'accès
  status           montre qui est connecté
  rendezvous       ajoute un compte privé pour le rendez-vous (facultatif)

Options :
  --version, -v    affiche le numéro de version
  --help, -h       affiche cette aide`;

/** Chargées seulement au besoin : les autres commandes restent rapides. */
const RESEAU: Record<string, () => Promise<number | void>> = {
  pair: async () => (await import('./commandes/pair.ts')).pair(),
  start: async () => (await import('./commandes/programme.ts')).start(),
  stop: async () => (await import('./commandes/programme.ts')).stop(),
  status: async () => (await import('./commandes/programme.ts')).status(),
  rendezvous: async () => (await import('./commandes/rendezvous.ts')).rendezvous(outils()),
  // Lancé par systemd. Pour ajouter « send » et « suivi » : lancer(creerSuivi()).
  _programme: async () => (await import('./programme/programme.ts')).lancer(),
};

const args = process.argv.slice(2);
const commande = args.length <= 1 ? (args[0] ?? '--help') : undefined;

if (commande === '--version' || commande === '-v') {
  console.log(`termconnect ${__VERSION__}`);
} else if (commande === '--help' || commande === '-h') {
  console.log(AIDE);
} else if (commande === 'setup') {
  setup(outils()).then((code) => (process.exitCode = code));
} else if (commande && Object.hasOwn(RESEAU, commande)) {
  RESEAU[commande]!().then(
    (code) => (process.exitCode = code ?? 0),
    (e: Error) => {
      console.error(e.message);
      process.exitCode = 1;
    },
  );
} else {
  console.error(`Commande inconnue : ${args.join(' ')}\n\n${AIDE}`);
  process.exitCode = 2;
}
