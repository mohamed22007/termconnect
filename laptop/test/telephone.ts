import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { nettoyer } from '../src/programme/tunnel.ts';
import { apparier, cleSsh, connecterRdv, garder, LienTelephone, relire } from './faux-telephone.ts';

/**
 * Le faux téléphone en ligne de commande. <dossier> garde sa clé et son appairage.
 *   telephone.ts appairer <dossier> [nom] < texte-du-qr-code
 *   telephone.ts connecter <dossier> <port> [délai]   chaque connexion à 127.0.0.1:<port> devient un lien :
 *       ssh -p <port> -i <dossier>/cle <utilisateur>@127.0.0.1
 *     Sur l'entrée standard : « couper » ferme le tunnel, « changer » en ouvre un autre sans couper.
 */
const [action, dossier, ...reste] = process.argv.slice(2);
if (!dossier) throw new Error('Usage : telephone.ts appairer <dossier>');
if (!existsSync(dossier)) mkdirSync(dossier, { recursive: true, mode: 0o700 });
const fichier = join(dossier, 'appairage.json');

async function agir(): Promise<void> {
  if (action === 'appairer') {
    const texte = readFileSync(0, 'utf8').trim();
    const surCode = (code: string) => console.log(`Code : ${code}`);
    const a = await apparier(texte, cleSsh(join(dossier, 'cle')), { nom: reste[0], surCode, delai: 60_000 });
    garder(fichier, a);
    console.log(`Laptop ajouté : ${a.laptop}`);
  } else if (action === 'connecter') {
    const ajout = relire(fichier);
    const rdv = await connecterRdv(ajout.rdv);
    const liens: LienTelephone[] = []; // le dernier est le courant
    const serveur = createServer((s) => {
      const l = new LienTelephone(rdv, ajout, s, Number(reste[1] ?? 300));
      liens.push(l);
      l.essayer().then(
        () => console.log('Connecté'),
        (e: Error) => {
          console.log(`Échec : ${e.message}`);
          s.destroy();
        },
      );
      void l.fini.then((r) => console.log(`Fin : ${r} (tunnels : ${l.tunnels}, octets renvoyés : ${l.flux.renvoyes})`));
    });
    serveur.listen(Number(reste[0]), '127.0.0.1', () => console.log('Prêt'));
    for await (const ligne of createInterface({ input: process.stdin })) {
      const lien = liens.at(-1);
      if (ligne === 'couper' && lien?.actif) {
        lien.actif.tunnel.fermer();
        console.log('Coupé');
      }
      if (ligne === 'changer') void lien?.reprendre();
    }
    await new Promise(() => {}); // jusqu'à Ctrl-C
  } else throw new Error(`Action inconnue : ${action}`);
}

agir()
  .catch((e: Error) => {
    console.log(`Échec : ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => {
    nettoyer();
    process.exit();
  });
