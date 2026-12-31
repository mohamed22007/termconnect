import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nettoyer } from '../src/programme/tunnel.ts';
import { apparier, cleSsh, garder } from './faux-telephone.ts';

/**
 * Le faux téléphone en ligne de commande. <dossier> garde sa clé et son appairage.
 *   telephone.ts appairer <dossier> [nom] < texte-du-qr-code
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
