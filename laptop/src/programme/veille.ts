import { spawn, type ChildProcess } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Veille } from '../reglages.ts';

const POURQUOI = 'Term Connect attend le téléphone';
const BLOCAGES = {
  // Pas « idle » : l'écran ne s'éteindrait plus et ne se verrouillerait plus.
  automatique: ['gnome-session-inhibit', '--app-id', 'termconnect', '--reason', POURQUOI, '--inhibit', 'suspend'],
  ecran_ferme: ['systemd-inhibit', '--what=handle-lid-switch', '--mode=block', '--who=Term Connect', `--why=${POURQUOI}`],
};
type Nom = keyof typeof BLOCAGES;

const lire = (...parties: string[]) => {
  try {
    return readFileSync(join(...parties), 'utf8').trim();
  } catch {
    return '';
  }
};
const dossiers = (chemin: string) => {
  try {
    return readdirSync(chemin);
  } catch {
    return [];
  }
};

/** Un chargeur est branché, ou l'ordinateur n'a pas de batterie. */
export function surSecteur(base = '/sys/class/power_supply'): boolean {
  const sources = dossiers(base).filter((s) => lire(base, s, 'scope') !== 'Device'); // pas la batterie d'une souris
  if (sources.some((s) => lire(base, s, 'type') !== 'Battery' && lire(base, s, 'online') === '1')) return true;
  return !sources.some((s) => lire(base, s, 'type') === 'Battery');
}

export function ecranFerme(base = '/proc/acpi/button/lid'): boolean {
  return dossiers(base).some((l) => /closed/.test(lire(base, l, 'state')));
}

/** Avec l'écran fermé et sans veille, Ubuntu ne verrouille rien : le faire ici. */
function verrouiller(): void {
  const voir = spawn('loginctl', ['show-user', String(process.getuid!()), '-P', 'Display'], { stdio: ['ignore', 'pipe', 'ignore'] });
  voir.on('error', () => {});
  voir.stdout.once('data', (id: Buffer) => {
    if (/^\w+$/.test(id.toString().trim())) spawn('loginctl', ['lock-session', id.toString().trim()], { stdio: 'ignore' }).on('error', () => {});
  });
}

/** Blocages temporaires : ils disparaissent avec le programme. Aucun réglage du système ne change (AD-12). */
export class GardeVeille {
  private actifs = new Map<Nom, ChildProcess>();
  /** Après un échec, attendre avant de recommencer. */
  private pasAvant = new Map<Nom, number>();
  private minuteur: NodeJS.Timeout;
  private ferme = false;
  private readonly choix: Veille;
  private readonly secteur: () => boolean;
  private readonly ecran: () => boolean;

  constructor(choix: Veille, secteur = surSecteur, ecran = ecranFerme) {
    this.choix = choix;
    this.secteur = secteur;
    this.ecran = ecran;
    this.suivre();
    this.minuteur = setInterval(() => this.suivre(), 2_000);
  }

  private suivre(): void {
    this.regler('automatique', this.choix.automatique);
    this.regler('ecran_ferme', this.choix.ecran_ferme && this.secteur());
    const ferme = this.ecran();
    if (ferme && !this.ferme && this.actifs.has('ecran_ferme')) verrouiller();
    this.ferme = ferme;
  }

  private regler(nom: Nom, voulu: boolean): void {
    const actuel = this.actifs.get(nom);
    if (!voulu) {
      actuel?.stdin?.end();
      this.actifs.delete(nom);
    } else if (!actuel && performance.now() >= (this.pasAvant.get(nom) ?? 0)) {
      // « cat » finit quand ce programme finit, même après un plantage.
      const [commande, ...args] = BLOCAGES[nom];
      const p = spawn(commande!, [...args, 'cat'], { stdio: ['pipe', 'ignore', 'ignore'] });
      p.stdin.on('error', () => {});
      p.on('error', () => {
        this.pasAvant.set(nom, Infinity);
        console.log(`Blocage de la veille impossible : ${commande} est absent.`);
      });
      p.on('close', () => {
        if (this.actifs.get(nom) !== p) return; // fin demandée
        this.actifs.delete(nom);
        this.pasAvant.set(nom, Math.max(this.pasAvant.get(nom) ?? 0, performance.now() + 30_000));
      });
      this.actifs.set(nom, p);
    }
  }

  arreter(): void {
    clearInterval(this.minuteur);
    for (const p of this.actifs.values()) p.stdin?.end();
    this.actifs.clear();
  }
}
