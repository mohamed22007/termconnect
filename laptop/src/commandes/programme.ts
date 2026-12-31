import { spawnSync } from 'node:child_process';
import { setTimeout as attendre } from 'node:timers/promises';
import { cheminReglages, lireVeille } from '../reglages.ts';
import { appeler, type Message } from '../programme/api.ts';
import type { EtatTelephone } from '../programme/acces.ts';
import { actifs } from '../programme/telephones.ts';
import type { EtatRdv } from '../programme/programme.ts';

const SERVICE = 'termconnect.service';

export interface Etat {
  ouvert: boolean;
  rendezvous: EtatRdv;
  telephones: EtatTelephone[];
}

const systemctl = (...args: string[]) => spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' }).status === 0;

/** Première réponse du programme, ou null s'il n'est pas lancé. */
export async function demander(demande: Message): Promise<Message | null> {
  const e = await appeler(demande);
  if (!e) return null;
  try {
    for await (const m of e.recus) return m;
    return null;
  } finally {
    e.fermer();
  }
}

export const lireEtat = async () => (await demander({ type: 'etat' })) as unknown as Etat | null;

/** Lance le programme s'il ne tourne pas. Un message d'erreur est déjà affiché si le résultat est faux. */
export async function assurerProgramme(): Promise<boolean> {
  if (!lireVeille(cheminReglages())) {
    console.error('Ce laptop n\'est pas encore préparé. Lancez d\'abord « termconnect setup ».');
    return false;
  }
  if (await lireEtat()) return true;
  systemctl('daemon-reload'); // après une mise à jour du paquet
  if (systemctl('start', SERVICE)) {
    for (let i = 0; i < 50; i++) {
      if (await lireEtat()) return true;
      await attendre(100);
    }
  }
  console.error('Term Connect n\'a pas pu démarrer. Détails : journalctl --user -u termconnect');
  return false;
}

export function phrase(e: Etat): string {
  if (e.telephones.some((t) => t.etat === 'connecte')) return 'Connecté';
  if (e.rendezvous === 'pas_internet') return "Pas d'Internet, nouvel essai en cours";
  if (e.rendezvous === 'panne') return 'Service de rendez-vous en panne, nouvel essai en cours';
  return e.telephones.length ? 'Connexion coupée, reconnexion en cours' : 'En attente';
}

export const date = (s: number) => new Date(s * 1000).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
export const derniere = (s: number | null) => (s ? `dernière connexion le ${date(s)}` : 'jamais connecté');

export async function start(): Promise<number> {
  if (!(await assurerProgramme())) return 1;
  if ((await demander({ type: 'ouvrir' }))?.type !== 'fait') {
    console.error('Term Connect n\'a pas pu s\'ouvrir : un fichier de ~/.local/state/termconnect est peut-être abîmé.');
    return 1;
  }
  let etat = await lireEtat();
  for (let i = 0; i < 100 && etat?.rendezvous === 'attente'; i++) {
    await attendre(150);
    etat = await lireEtat();
  }
  if (!etat) {
    console.error('Term Connect s\'est arrêté. Détails : journalctl --user -u termconnect');
    return 1;
  }
  console.log(`Term Connect est démarré. ${phrase(etat)}.\nVous pouvez fermer cette fenêtre. Pour couper l'accès : termconnect stop`);
  return 0;
}

export function stop(): number {
  if (!systemctl('stop', SERVICE)) {
    console.error('Term Connect n\'a pas pu être arrêté. Détails : systemctl --user status termconnect');
    return 1;
  }
  console.log('Arrêté. Aucun téléphone ne peut se connecter.');
  return 0;
}

export async function status(): Promise<number> {
  const etat = await lireEtat();
  console.log(etat?.ouvert ? phrase(etat) : 'Arrêté');
  const ajoutes = actifs();
  if (!ajoutes.length) console.log('Aucun téléphone ajouté. Pour en ajouter un : termconnect pair');
  for (const t of ajoutes) {
    const lien = etat?.telephones.find((l) => l.id === t.id);
    const etats = { connecte: 'connecté', reconnexion: 'reconnexion en cours, connecté' };
    console.log(`- ${t.nom} : ${lien ? `${etats[lien.etat]} depuis le ${date(lien.depuis)}` : derniere(t.derniere)}`);
  }
  return 0;
}
