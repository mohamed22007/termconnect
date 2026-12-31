import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as attendre } from 'node:timers/promises';
import { servir, type Message } from '../src/programme/api.ts';

test('« oui » tapé pendant le QR code n’est pas l’accord pour ajouter un téléphone', async () => {
  const dossier = mkdtempSync(join(tmpdir(), 'tc-'));
  for (const d of ['run/termconnect', 'config/termconnect']) mkdirSync(join(dossier, d), { recursive: true });
  writeFileSync(join(dossier, 'config/termconnect/config.toml'), '[veille]\nautomatique = false\necran_ferme = false\n');
  let qr = () => {};
  const affiche = new Promise<void>((ok) => (qr = ok));
  let question = () => {};
  const posee = new Promise<void>((ok) => (question = ok));
  let reponse: Message | undefined;
  const serveur = await servir(join(dossier, 'run/termconnect/programme.sock'), {
    etat: async (_, e) => e.envoyer({ type: 'etat', ouvert: true, telephones: [] }),
    async pair(_, e) {
      e.envoyer({ type: 'qr', texte: 'TC1:x', fin: Date.now() / 1000 + 300 });
      qr();
      await attendre(2_000);
      e.envoyer({ type: 'question', nom: 'Inconnu', code: '0427' });
      question();
      for await (const m of e.recus) {
        reponse = m;
        break;
      }
      e.envoyer({ type: 'fini', resultat: 'non' });
    },
  });
  const script = `process.exit(await (await import(${JSON.stringify(new URL('../src/commandes/pair.ts', import.meta.url).href)})).pair())`;
  // « script » donne un vrai terminal à la commande.
  const p = spawn('script', ['-qec', `'${process.execPath}' --input-type=module -e '${script}'`, '/dev/null'], {
    env: { ...process.env, HOME: dossier, XDG_CONFIG_HOME: join(dossier, 'config'), XDG_RUNTIME_DIR: join(dossier, 'run') },
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  const fin = new Promise((ok) => p.once('exit', ok));
  await affiche;
  await attendre(500);
  p.stdin.write('oui\n');
  await posee;
  await attendre(1_000);
  assert.equal(reponse, undefined);
  p.stdin.write('non\n');
  await fin;
  assert.equal(reponse!.oui, false);
  serveur.close();
});
