import { setup } from './commandes/setup.ts';
import { outils } from './systeme.ts';

// Remplacé par le numéro du tag au moment de la construction.
declare const __VERSION__: string;

const AIDE = `Term Connect ${__VERSION__}

Usage : termconnect <commande>

Commandes :
  setup            prépare ce laptop, en demandant votre accord pour chaque réglage

Options :
  --version, -v    affiche le numéro de version
  --help, -h       affiche cette aide`;

const args = process.argv.slice(2);
const commande = args.length <= 1 ? (args[0] ?? '--help') : undefined;

if (commande === '--version' || commande === '-v') {
  console.log(`termconnect ${__VERSION__}`);
} else if (commande === '--help' || commande === '-h') {
  console.log(AIDE);
} else if (commande === 'setup') {
  setup(outils()).then((code) => (process.exitCode = code));
} else {
  console.error(`Commande inconnue : ${args.join(' ')}\n\n${AIDE}`);
  process.exitCode = 2;
}
