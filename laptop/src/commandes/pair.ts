import { createInterface } from 'node:readline';
import { encode } from 'uqr';
import { appeler, type Echange } from '../programme/api.ts';
import type { Resultat } from '../programme/appairage.ts';
import { assurerProgramme, lireEtat } from './programme.ts';

const ERREURS: Record<string, string> = {
  pas_internet: "Pas d'Internet. Connectez ce laptop, puis relancez « termconnect pair ».",
  panne: 'Le service de rendez-vous ne répond pas. Réessayez dans quelques minutes.',
  ssh: 'Le serveur SSH n\'est pas prêt. Lancez d\'abord « termconnect setup ».',
  inconnu: 'Term Connect a été mis à jour. Lancez « termconnect stop », puis recommencez.',
};

/** Deux carrés par caractère, noir sur blanc quelle que soit la couleur du terminal. */
export function dessiner(texte: string): string[] {
  const { data } = encode(texte, { ecc: 'L', border: 2 });
  const lignes = [];
  for (let y = 0; y < data.length; y += 2) {
    const cases = data[y]!.map((haut, x) => ' ▀▄█'[(haut ? 1 : 0) + (data[y + 1]?.[x] ? 2 : 0)]);
    lignes.push(`\x1b[38;5;16;48;5;231m${cases.join('')}\x1b[0m`);
  }
  return lignes;
}

/** Affiche le QR code et le temps restant. Redessine quand la fenêtre change. Rend la fonction qui arrête. */
function afficher(texte: string, fin: number, sortie = process.stdout): () => void {
  const qr = dessiner(texte);
  const largeur = encode(texte, { ecc: 'L', border: 2 }).size;
  const reste = () => {
    const s = Math.max(0, Math.ceil(fin - Date.now() / 1000));
    return `Temps restant : ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}   (Ctrl-C pour annuler)`;
  };
  if (!sortie.isTTY) {
    sortie.write(`${qr.join('\n')}\n${reste()}\n`);
    return () => {};
  }
  const tout = () => {
    const place = sortie.columns >= largeur && sortie.rows >= qr.length + 3;
    const dessin = place
      ? `Scannez ce code avec l'app Term Connect.\n${qr.join('\n')}`
      : `La fenêtre est trop petite pour le QR code.\nAgrandissez-la, ou réduisez le texte avec Ctrl et -.\n` +
        `Il faut ${largeur} colonnes et ${qr.length + 3} lignes. Maintenant : ${sortie.columns} et ${sortie.rows}.`;
    sortie.write(`\x1b[2J\x1b[H${dessin}\n${reste()}`);
  };
  tout();
  const minuteur = setInterval(() => sortie.write(`\r\x1b[K${reste()}`), 1000);
  sortie.on('resize', tout);
  process.stdin.resume(); // ce qui est tapé maintenant est jeté : ce n'est pas la réponse à la question
  const quitter = () => {
    ranger();
    console.log("Annulé. Aucun téléphone n'a été ajouté.");
    process.exit(130);
  };
  process.on('SIGINT', quitter);
  const ranger = () => {
    process.off('SIGINT', quitter);
    clearInterval(minuteur);
    sortie.off('resize', tout);
    process.stdin.pause();
    sortie.write('\x1b[2J\x1b[H'); // le code ne doit pas rester à l'écran
  };
  return ranger;
}

/** Pose la question sans bloquer : le programme peut finir l'appairage pendant ce temps. */
function questionner(texte: string, repondre: (oui: boolean) => void, abandonner: () => void): () => void {
  const lecture = createInterface({ input: process.stdin, output: process.stdout });
  let fini = false;
  const poser = () =>
    lecture.question(texte, (r) => {
      const reponse = r.trim().toLowerCase();
      if (!['oui', 'o', 'non', 'n'].includes(reponse)) {
        console.log('Répondez oui ou non.');
        return poser();
      }
      fini = true;
      lecture.close();
      repondre(reponse[0] === 'o');
    });
  lecture.on('close', () => !fini && abandonner());
  poser();
  return () => {
    fini = true;
    lecture.close();
  };
}

async function unCode(e: Echange): Promise<{ resultat: Resultat | 'erreur'; nom: string }> {
  let nom = '';
  let ranger = () => {};
  try {
    for await (const m of e.recus) {
      if (m.type === 'erreur') {
        console.error(ERREURS[String(m.raison)] ?? "L'appairage a échoué. Relancez « termconnect pair ».");
        return { resultat: 'erreur', nom };
      }
      ranger();
      ranger = () => {};
      if (m.type === 'qr') ranger = afficher(String(m.texte), Number(m.fin));
      else if (m.type === 'question') {
        nom = String(m.nom);
        console.log(`Un téléphone veut accéder à ce laptop.\n\n  Téléphone : ${nom}\n  Code      : ${m.code}\n`);
        ranger = questionner(
          'Le téléphone affiche-t-il le même code ? L\'ajouter ? (oui/non) : ',
          (oui) => e.envoyer({ type: 'reponse', oui }),
          () => e.fermer(),
        );
      } else if (m.type === 'fini') return { resultat: m.resultat as Resultat, nom };
    }
    return { resultat: 'annule', nom };
  } finally {
    ranger();
    e.fermer();
  }
}

export async function pair(): Promise<number> {
  for (;;) {
    if (!(await assurerProgramme())) return 1;
    const e = await appeler({ type: 'pair' });
    const { resultat, nom } = e ? await unCode(e) : { resultat: 'erreur', nom: '' };
    if (resultat === 'ajoute') {
      const ouvert = (await lireEtat())?.ouvert;
      console.log(`${nom} est ajouté.${ouvert ? '' : " Pour qu'il puisse se connecter : termconnect start"}`);
      return 0;
    }
    if (resultat === 'expire') {
      const encore = await new Promise<boolean>((ok) => {
        questionner('Le QR code a expiré. En créer un nouveau ? (oui/non) : ', ok, () => ok(false));
      });
      if (encore) continue;
      return 1;
    }
    const FINS: Record<string, string> = {
      non: "Refusé. Ce téléphone n'a aucun accès.",
      delai: "Pas de réponse en 2 minutes : refusé. Ce téléphone n'a aucun accès.",
      echec: "Le téléphone n'a pas confirmé. Il n'est pas ajouté. Relancez « termconnect pair ».",
      ecriture: "L'accès n'a pas pu être enregistré. Vérifiez la place sur le disque et les droits du dossier ~/.ssh.",
      remplace: 'Un nouveau QR code a été demandé ailleurs. Celui-ci ne marche plus.',
      annule: "\nAnnulé. Aucun téléphone n'a été ajouté.",
    };
    if (FINS[resultat]) console.log(FINS[resultat]);
    return 1;
  }
}
