// Remplacé par le numéro du tag au moment de la construction.
declare const __VERSION__: string;

const AIDE = `Term Connect ${__VERSION__}

Usage : termconnect [option]

Options :
  --version, -v   affiche le numéro de version
  --help, -h      affiche cette aide`;

const [option, ...reste] = process.argv.slice(2);

if (reste.length === 0 && (option === '--version' || option === '-v')) {
  console.log(`termconnect ${__VERSION__}`);
} else if (reste.length === 0 && (option === undefined || option === '--help' || option === '-h')) {
  console.log(AIDE);
} else {
  console.error(`Commande inconnue : ${process.argv.slice(2).join(' ')}\n\n${AIDE}`);
  process.exitCode = 2;
}
