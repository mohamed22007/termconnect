import { send, suivi } from './commandes/send.ts';
import { setup } from './commandes/setup.ts';
import { attacherId, fermer, list, nouveau, open } from './commandes/terminaux.ts';
import { outils } from './systeme.ts';

// Remplacé par le numéro du tag au moment de la construction.
declare const __VERSION__: string;

const AIDE = `Term Connect ${__VERSION__}

Usage : termconnect <commande>

Commandes :
  setup            prépare ce laptop, en demandant votre accord pour chaque réglage
  list             montre les terminaux partagés
  open <nom>       ouvre ici un terminal partagé
  send <fichier>   envoie un fichier au téléphone

Options :
  --version, -v    affiche le numéro de version
  --help, -h       affiche cette aide`;

/** Commandes avec des arguments. Celles qui commencent par « _ » sont réservées à l'app. */
const COMMANDES: Record<string, (args: string[]) => number | Promise<number>> = {
  list,
  open,
  send: async (a) => process.exit(await send(a, outils())),
  _nouveau: nouveau,
  _attacher: attacherId,
  _fermer: fermer,
  _suivi: suivi,
};

const args = process.argv.slice(2);
const commande = args.length <= 1 ? (args[0] ?? '--help') : undefined;

if (args[0] && Object.hasOwn(COMMANDES, args[0])) {
  void Promise.resolve(COMMANDES[args[0]]!(args.slice(1))).then((code) => (process.exitCode = code));
} else if (commande === '--version' || commande === '-v') {
  console.log(`termconnect ${__VERSION__}`);
} else if (commande === '--help' || commande === '-h') {
  console.log(AIDE);
} else if (commande === 'setup') {
  setup(outils()).then((code) => (process.exitCode = code));
} else {
  console.error(`Commande inconnue : ${args.join(' ')}\n\n${AIDE}`);
  process.exitCode = 2;
}
