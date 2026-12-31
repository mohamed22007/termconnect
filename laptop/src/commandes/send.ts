import { spawnSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { appeler, type Message } from '../programme/api.ts';
import type { Outils } from './setup.ts';

const ECHECS: Record<string, string> = {
  aucun_telephone: 'Aucun téléphone ajouté. Ajoutez-en un avec « termconnect pair ».',
  plus_de_place: "Le téléphone n'a pas assez de place.",
  annule: 'Envoi annulé sur le téléphone.',
  introuvable: "Le fichier n'est plus là.",
  acces_refuse: "Vous n'avez pas le droit de lire ce fichier.",
};

export async function send(args: string[], o: Pick<Outils, 'dire' | 'demander'>): Promise<number> {
  if (args.length !== 1) {
    o.dire('Usage : termconnect send <fichier>');
    return 2;
  }
  // Sans clavier (script), une question vaut non.
  const oui = async (question: string) =>
    process.stdin.isTTY && ['oui', 'o'].includes((await o.demander(`${question} (oui/non) : `))?.trim().toLowerCase() ?? '');

  for (;;) {
    const chemin = resolve(args[0]!);
    let fichier: Message;
    try {
      const s = statSync(chemin);
      if (!s.isFile()) {
        o.dire("Ce n'est pas un fichier.");
        return 1;
      }
      accessSync(chemin, constants.R_OK);
      fichier = { type: 'send', chemin, nom: basename(chemin), taille: s.size, date: Math.floor(s.mtimeMs / 1000) };
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      o.dire(code === 'EACCES' ? ECHECS.acces_refuse! : 'Fichier introuvable.');
      return 1;
    }

    if (!(await demarre())) {
      o.dire('Term Connect est arrêté.');
      if (!(await oui('Lancer « termconnect start » maintenant ?'))) {
        o.dire('Lancez « termconnect start », puis recommencez.');
        return 1;
      }
      const code = spawnSync(process.execPath, [process.argv[1]!, 'start'], { stdio: 'inherit' }).status;
      if (code !== 0 || !(await demarre())) return 1;
    }

    const resultat = await envoyer(fichier, o);
    if (resultat !== 'interrompu') return resultat;
    if (!(await oui('Recommencer à zéro ?'))) return 1;
  }
}

/** Pendant un simple « pair », le programme tourne sans être ouvert aux téléphones. */
async function demarre(): Promise<boolean> {
  const e = await appeler({ type: 'etat' });
  if (!e) return false;
  const { value } = await e.recus[Symbol.asyncIterator]().next();
  e.fermer();
  return value !== undefined && value.ouvert !== false;
}

async function envoyer(fichier: Message, o: Pick<Outils, 'dire' | 'demander'>): Promise<number | 'interrompu'> {
  const e = await appeler(fichier);
  if (!e) {
    o.dire('Term Connect est arrêté.');
    return 1;
  }
  // Quitter ferme la socket : le programme prévient alors le téléphone.
  const annuler = () => {
    o.dire('\nEnvoi annulé.');
    process.exit(130);
  };
  process.on('SIGINT', annuler);
  const taille = Number(fichier.taille);
  let surLaLigne = false;
  const dire = (texte: string) => {
    o.dire(surLaLigne ? `\n${texte}` : texte);
    surLaLigne = false;
  };
  try {
    for await (const m of e.recus) {
      if (m.type === 'choix') {
        const telephones = m.telephones as { id: string; nom: string }[];
        process.off('SIGINT', annuler); // la question gère elle-même Ctrl-C
        const telephone = await choisir(telephones, o);
        if (!telephone) {
          o.dire('\nEnvoi annulé.');
          return 130;
        }
        process.on('SIGINT', annuler);
        e.envoyer({ type: 'telephone', telephone });
      } else if (m.type === 'attente') {
        dire("En attente du téléphone. Ouvrez l'app Term Connect, ou Ctrl-C pour annuler.");
      } else if (m.type === 'progression' && process.stdout.isTTY) {
        const octets = Math.min(Number(m.octets), taille);
        const pourcent = taille ? Math.floor((100 * octets) / taille) : 100;
        process.stdout.write(`\r\x1b[K${pourcent} %  ${mo(octets)} / ${mo(taille)}`);
        surLaLigne = true;
      } else if (m.type === 'fini') {
        dire(`Envoyé : ${fichier.nom}`);
        return 0;
      } else if (m.type === 'interrompu' || (m.type === 'echec' && m.raison === 'transfert_interrompu')) {
        dire('Transfert interrompu.');
        return 'interrompu';
      } else if (m.type === 'echec' || m.type === 'erreur') {
        dire(ECHECS[String(m.raison)] ?? "L'envoi a échoué.");
        return 1;
      }
    }
    dire("Term Connect s'est arrêté. Le fichier n'a pas été envoyé.");
    return 1;
  } finally {
    process.off('SIGINT', annuler);
    e.fermer();
  }
}

async function choisir(telephones: { id: string; nom: string }[], o: Pick<Outils, 'dire' | 'demander'>): Promise<string | null> {
  o.dire(`Vers quel téléphone ?\n${telephones.map((t, i) => `  ${i + 1}. ${t.nom}`).join('\n')}`);
  for (;;) {
    const reponse = await o.demander(`Numéro (1 à ${telephones.length}) : `);
    if (reponse === null) return null;
    const choisi = /^\d+$/.test(reponse.trim()) ? telephones[Number(reponse) - 1] : undefined;
    if (choisi) return choisi.id;
  }
}

const mo = (octets: number) => `${(octets / 1e6).toLocaleString('fr', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} Mo`;

/** Lancée par l'app dans SSH : relie l'entrée et la sortie au programme. */
export async function suivi(args: string[]): Promise<number> {
  if (args.length !== 1) return 2;
  const e = await appeler({ type: 'suivi', telephone: args[0] });
  if (!e) return 1;
  const lecture = createInterface({ input: process.stdin });
  lecture.on('line', (ligne) => {
    try {
      const m = JSON.parse(ligne) as Message;
      if (typeof m?.type === 'string') e.envoyer(m);
    } catch {
      // Une ligne illisible ne coupe pas le canal.
    }
  });
  lecture.on('close', () => e.fermer());
  process.stdout.on('error', () => process.exit(0));
  for await (const m of e.recus) console.log(JSON.stringify(m));
  process.exit(0); // l'entrée peut rester ouverte
}
