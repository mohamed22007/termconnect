import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import type { Outils } from './commandes/setup.ts';
import { comptePrive } from './programme/serveurs.ts';
import { cheminReglages } from './reglages.ts';

/** Les vrais outils : terminal, commandes et fichiers de ce laptop. */
export function outils(): Outils {
  const o: Outils = {
    chemin: cheminReglages(),
    bashrc: join(homedir(), '.bashrc'),
    administrateur: process.getuid?.() === 0,
    parSsh: Boolean(process.env.SSH_CONNECTION),
    dire: (texte) => console.log(texte),
    // Une interface par question : elle est fermée avant sudo, qui lit aussi le clavier.
    async demander(question) {
      const lecture = createInterface({ input: process.stdin, output: process.stdout });
      const fin = new Promise<null>((ok) => {
        lecture.once('close', () => ok(null));
        lecture.once('SIGINT', () => lecture.close());
      });
      try {
        return await Promise.race([lecture.question(question).catch(() => null), fin]);
      } finally {
        lecture.close();
      }
    },
    async demanderCache(question) {
      process.stdout.write(question);
      const muet = new Writable({ write: (_morceau, _codage, fini) => fini() });
      const lecture = createInterface({ input: process.stdin, output: muet, terminal: process.stdin.isTTY });
      const fin = new Promise<null>((ok) => {
        lecture.once('close', () => ok(null));
        lecture.once('SIGINT', () => lecture.close());
      });
      try {
        return await Promise.race([lecture.question('').catch(() => null), fin]);
      } finally {
        lecture.close();
        process.stdout.write('\n');
      }
    },
    comptePrive: () => comptePrive() !== null,
    rendezvous: async () => (await import('./commandes/rendezvous.ts')).rendezvous(o),
    lancer(commande, args) {
      const silencieux = args[0] === 'verifier';
      return spawnSync(commande, args, { stdio: silencieux ? 'ignore' : 'inherit' }).status ?? 1;
    },
    ecoutesSsh() {
      const { stdout } = spawnSync('ss', ['-Hltn', 'sport = :22'], { encoding: 'utf8' });
      return (stdout ?? '').split('\n').filter(Boolean).map((l) => l.trim().split(/\s+/)[3]!);
    },
  };
  return o;
}
