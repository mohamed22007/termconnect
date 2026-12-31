import { spawnSync } from 'node:child_process';
import { readFileSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { gzipSync } from 'node:zlib';

export interface Terminal {
  id: string;
  nom: string;
  dossier: string;
  commande: string;
  libre: boolean;
  attaches: number;
}

const TMUX = ['-u', '-L', 'termconnect'];
const REGLAGES = '/usr/share/termconnect/tmux.conf';
const SHELLS = ['bash', 'sh', 'dash', 'zsh', 'fish', 'ksh', 'tcsh', 'csh'];

/** Sans ces variables, tmux parle toujours à notre serveur, même depuis un autre tmux. */
function environnement(): NodeJS.ProcessEnv {
  const { TMUX: _a, TMUX_PANE: _b, TMUX_TMPDIR: _c, ...env } = process.env;
  return env;
}

/** Sortie de tmux, ou null en cas d'erreur (terminal inconnu, aucun terminal ouvert). */
function tmux(args: string[], env = environnement()): string | null {
  const r = spawnSync('tmux', [...TMUX, '-f', REGLAGES, ...args], { encoding: 'utf8', env, maxBuffer: 64 << 20 });
  return r.status === 0 ? r.stdout : null;
}

const idValide = (id: string | undefined): id is string => /^\$\d+$/.test(id ?? '');
const existe = (id: string) => tmux(['has-session', '-t', id]) !== null;

/** Le shell attend une commande. « bash script.sh » s'appelle aussi bash : il faut regarder qui a la main. */
export function estLibre(commande: string, pid: string, lireStat = (p: string) => readFileSync(`/proc/${p}/stat`, 'utf8')): boolean {
  if (!SHELLS.includes(commande)) return false;
  try {
    const stat = lireStat(pid);
    // Après le nom entre parenthèses : état, ppid, pgrp, session, tty, tpgid.
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[5] === pid;
  } catch {
    return true; // le shell vient de se terminer
  }
}

const FORMAT = ['session_id', 'session_attached', 'pane_pid', 'session_name', 'pane_current_command', 'pane_current_path']
  .map((v) => `#{${v}}`)
  .join('\t');

export function analyser(sortie: string, libre = estLibre): Terminal[] {
  // Un nom de dossier peut contenir un retour à la ligne : une fiche commence toujours par son id.
  return sortie
    .split(/\n(?=\$\d+\t)/)
    .filter((fiche) => /^\$\d+\t/.test(fiche))
    .map((fiche) => {
      const [id, attaches, pid, nom, commande, ...dossier] = fiche.replace(/\n$/, '').split('\t') as [string, string, string, string, string, ...string[]];
      return { id, nom, dossier: dossier.join('\t'), commande, libre: libre(commande, pid), attaches: Number(attaches) };
    });
}

const lire = () => analyser(tmux(['list-sessions', '-F', FORMAT]) ?? '');

export async function list(args: string[]): Promise<number> {
  const json = args.includes('--json');
  const suivre = args.includes('--suivre');
  if (args.some((a) => a !== '--json' && a !== '--suivre') || (suivre && !json)) {
    console.error('Usage : termconnect list [--json [--suivre]]');
    return 2;
  }
  if (!json) {
    const terminaux = lire();
    if (terminaux.length === 0) console.log('Aucun terminal ouvert.');
    else tableau(terminaux);
    return 0;
  }
  if (!suivre) {
    console.log(JSON.stringify({ terminaux: lire() }));
    return 0;
  }

  // L'app est partie : l'écriture échoue, ou SSH n'est plus notre parent.
  process.stdout.on('error', () => process.exit(0));
  const parent = process.ppid;
  let derniere = '';
  let repos = 0;
  for (;;) {
    const ligne = JSON.stringify({ terminaux: lire() });
    // Sans changement, la même ligne est renvoyée toutes les 30 s : c'est le seul moyen de voir un canal fermé.
    if (ligne !== derniere || ++repos >= 30) {
      console.log(ligne);
      derniere = ligne;
      repos = 0;
    }
    await new Promise((ok) => setTimeout(ok, 1000));
    if (process.ppid !== parent) return 0;
  }
}

/** Un dossier peut porter n'importe quel nom : ses caractères de contrôle ne doivent pas agir sur cet écran. */
export const lisible = (texte: string) => texte.replace(/\p{Cc}/gu, '?');

function tableau(terminaux: Terminal[]): void {
  const lignes = [['NOM', 'DOSSIER', 'COMMANDE'], ...terminaux.map((t) => [t.nom, t.dossier, t.commande].map(lisible))];
  const largeur = (i: number) => Math.max(...lignes.map((l) => l[i]!.length));
  for (const [nom, dossier, commande] of lignes) {
    console.log(`${nom!.padEnd(largeur(0))}  ${dossier!.padEnd(largeur(1))}  ${commande}`);
  }
}

/** Affiche le terminal ici, jusqu'à sa fermeture ou Ctrl-b d. */
function attacher(id: string): number {
  // -E : garder les variables du terminal, pas celles de cette connexion.
  return spawnSync('tmux', [...TMUX, 'attach-session', '-E', '-t', id], { stdio: 'inherit', env: environnement() }).status ?? 1;
}

export function open(args: string[]): number {
  if (args.length !== 1) {
    console.error('Usage : termconnect open <nom>');
    return 2;
  }
  const terminaux = lire();
  const voulu = terminaux.find((t) => t.nom === args[0]);
  if (!voulu) {
    console.error('Terminal introuvable.');
    if (terminaux.length === 0) console.error('Aucun terminal ouvert.');
    else console.error(`Terminaux ouverts : ${terminaux.map((t) => lisible(t.nom)).join(', ')}`);
    return 1;
  }

  const ici = terminalActuel();
  if (ici === voulu.id) {
    console.error('Vous êtes déjà dans ce terminal.');
    return 1;
  }
  // Déjà dans un terminal partagé : cette fenêtre affiche l'autre, puis revient ici.
  const ecran = ici && ecranActif(ici);
  if (ici && ecran) {
    const aller = (id: string) => `env -u TMUX_TMPDIR tmux ${TMUX.join(' ')} attach-session -E -t '${id}'`;
    return tmux(['detach-client', '-t', ecran, '-E', `${aller(voulu.id)}; exec ${aller(ici)}`]) === null ? 1 : 0;
  }
  return attacher(voulu.id);
}

/** Le terminal partagé où cette commande est tapée. */
function terminalActuel(): string | undefined {
  let tty: string;
  try {
    tty = readlinkSync('/proc/self/fd/0');
  } catch {
    return undefined;
  }
  const lignes = (tmux(['list-panes', '-a', '-F', '#{pane_tty} #{session_id}']) ?? '').split('\n');
  return lignes.find((l) => l.startsWith(`${tty} `))?.split(' ')[1];
}

/** Parmi les écrans qui affichent ce terminal, celui où l'on vient de taper. */
function ecranActif(id: string): string | undefined {
  const lignes = (tmux(['list-clients', '-t', id, '-F', '#{client_activity} #{client_name}']) ?? '').split('\n').filter(Boolean);
  return lignes.sort((a, b) => parseInt(b) - parseInt(a))[0]?.replace(/^\d+ /, '');
}

/**
 * Montre aussi sur le PC un terminal créé sur le téléphone, si une session graphique est ouverte.
 * systemd-run : la fenêtre ne dépend pas de cette connexion SSH. Un échec est sans gravité.
 */
async function montrerSurPc(id: string): Promise<void> {
  const bureau = spawnSync('systemctl', ['--user', 'show-environment'], { encoding: 'utf8', timeout: 2000 });
  if (!/^(WAYLAND_)?DISPLAY=./m.test(bureau.stdout ?? '')) return;
  const r = spawnSync(
    'systemd-run',
    ['--user', '--quiet', '--collect', '--expand-environment=no', 'x-terminal-emulator', '-e', 'termconnect', '_attacher', id],
    { stdio: 'ignore', timeout: 2000 },
  );
  if (r.status !== 0) return;
  // La taille suit le dernier écran arrivé : le téléphone doit passer après la fenêtre.
  for (let i = 0; i < 20 && tmux(['display-message', '-p', '-t', id, '#{session_attached}'])?.trim() === '0'; i++) {
    await new Promise((ok) => setTimeout(ok, 100));
  }
}

/** Un terminal neuf dans le dossier personnel, créé depuis le téléphone. */
export async function nouveau(): Promise<number> {
  const env = environnement();
  // Le terminal reste après cette connexion SSH : il ne doit pas croire qu'il en dépend.
  for (const v of ['SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) delete env[v];
  // -l : SSH n'a pas lu ~/.profile, où se trouve par exemple ~/.local/bin.
  const id = tmux(['new-session', '-d', '-c', homedir(), '-P', '-F', '#{session_id}', 'exec "$SHELL" -l'], env)?.trim();
  if (!idValide(id)) {
    console.error('Le terminal n’a pas pu être créé.');
    return 1;
  }
  await montrerSurPc(id);
  console.log(JSON.stringify({ id }));
  return 0;
}

/** Code 3 : terminal inconnu, ou fermé pendant l'affichage. */
export function attacherId(args: string[]): number {
  const id = args[0];
  if (args.length !== 1 || !idValide(id) || !existe(id)) return 3;
  const code = attacher(id);
  return existe(id) ? code : 3;
}

const LIGNES_HISTORIQUE = 2000;
const TAILLE_HISTORIQUE = 1 << 20;

/** Les lignes les plus récentes, sans dépasser la taille. */
export function limiter(texte: string, taille = TAILLE_HISTORIQUE): string {
  if (texte.length <= taille) return texte;
  const fin = texte.slice(-taille);
  return fin.slice(fin.indexOf('\n') + 1);
}

/**
 * Les lignes sorties par le haut de l'écran, gardées par l'app pour défiler sans réseau.
 * `plein` : vim, less ou top occupent l'écran, ou gèrent eux-mêmes la souris.
 */
export function historique(args: string[]): number {
  const id = args[0];
  if (args.length !== 1 || !idValide(id)) return 2;
  const etat = tmux(['display-message', '-p', '-t', id, '#{alternate_on}#{mouse_any_flag} #{history_size}'])?.trim();
  if (!etat) return 3;
  const [drapeaux, taille] = etat.split(' ');
  const plein = drapeaux!.includes('1');
  // Sans historique, tmux renverrait la première ligne de l'écran.
  const texte = plein || taille === '0' ? '' : tmux(['capture-pane', '-p', '-e', '-J', '-S', `-${LIGNES_HISTORIQUE}`, '-E', '-1', '-t', id]);
  if (texte === null) return 3;
  console.log(JSON.stringify({ plein, lignes: texte && gzipSync(limiter(texte)).toString('base64') }));
  return 0;
}

export function fermer(args: string[]): number {
  const id = args[0];
  if (!idValide(id) || args.length > 2 || (args.length === 2 && args[1] !== '--forcer')) {
    console.error('Usage : termconnect _fermer <id> [--forcer]');
    return 2;
  }
  if (args[1] !== '--forcer') {
    const panneaux = tmux(['list-panes', '-s', '-t', id, '-F', '#{pane_pid} #{pane_current_command}']) ?? '';
    for (const ligne of panneaux.split('\n').filter(Boolean)) {
      const [, pid, commande] = /^(\d+) (.*)$/.exec(ligne)!;
      if (!estLibre(commande!, pid!)) {
        console.log(JSON.stringify({ ferme: false, commande }));
        return 0;
      }
    }
  }
  tmux(['kill-session', '-t', id]);
  // Déjà fermé : c'est ce qui était demandé.
  const ferme = !existe(id);
  if (!ferme) {
    console.error('Le terminal n’a pas pu être fermé.');
    return 1;
  }
  console.log(JSON.stringify({ ferme }));
  return 0;
}
