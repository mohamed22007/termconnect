import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as attendre } from 'node:timers/promises';
import { start } from '../src/commandes/programme.ts';
import { appeler } from '../src/programme/api.ts';
import { identifiant } from '../src/programme/rendezvous.ts';
import { nettoyer } from '../src/programme/tunnel.ts';
import { Appels, connecterRdv, Refus } from './faux-telephone.ts';
import { serveurMqtt } from './serveur-mqtt.ts';

after(nettoyer);

/** Le vrai programme, dans un dossier temporaire. Sans DNS : il ne va pas sur le serveur public. */
function lancer(dossier: string) {
  const script = `
    import dns from 'node:dns/promises';
    import { syncBuiltinESMExports } from 'node:module';
    dns.lookup = async () => [];
    syncBuiltinESMExports();
    globalThis.__VERSION__ = 'essai';
    process.argv = ['node', 'termconnect', '_programme'];
    await import(${JSON.stringify(new URL('../src/cli.ts', import.meta.url).href)});`;
  const env = { ...process.env, HOME: dossier, XDG_STATE_HOME: join(dossier, 'etat'), XDG_CONFIG_HOME: join(dossier, 'config'), XDG_RUNTIME_DIR: join(dossier, 'run') };
  return spawn(process.execPath, ['--input-type=module', '-e', script], { env, stdio: 'ignore' });
}

test('revoke quand authorized_keys ne peut pas être changé : l’erreur est dite, et le téléphone est coupé', async () => {
  const mqtt = await serveurMqtt();
  const dossier = mkdtempSync(join(tmpdir(), 'tc-'));
  for (const d of ['etat/termconnect', 'run/termconnect']) mkdirSync(join(dossier, d), { recursive: true });
  const t = { id: identifiant(), nom: 'Pixel', secret: randomBytes(32).toString('base64url'), ajoute: 0, derniere: null, revoque: null };
  writeFileSync(join(dossier, 'etat/termconnect/telephones.json'), JSON.stringify({ laptop: 'l', telephones: [t] }));
  writeFileSync(join(dossier, 'etat/termconnect/rendezvous.json'), JSON.stringify({ url: mqtt.url, utilisateur: 'u', motdepasse: 'm' }));
  writeFileSync(join(dossier, 'run/termconnect/ouvert'), '');
  writeFileSync(join(dossier, '.ssh'), ''); // un fichier à la place du dossier
  const programme = lancer(dossier);
  const socket = join(dossier, 'run/termconnect/programme.sock');
  let e = null;
  for (let i = 0; i < 100 && !(e = await appeler({ type: 'revoke', telephone: t.id }, socket)); i++) await attendre(100);
  for await (const m of e!.recus) assert.equal(m.type, 'erreur');
  const rdv = await connecterRdv([mqtt]);
  await assert.rejects(new Appels(rdv, t.secret).ouvrir('lien', { delai: 10_000 }), (x) => x instanceof Refus && x.message === 'revoque');
  rdv.fermer();
  programme.kill();
  await mqtt.fermer();
});

test('telephones.json abîmé : start le dit, et le programme relancé s’arrête au lieu de rester sourd', async () => {
  const dossier = mkdtempSync(join(tmpdir(), 'tc-'));
  for (const d of ['etat/termconnect', 'run/termconnect', 'config/termconnect']) mkdirSync(join(dossier, d), { recursive: true });
  writeFileSync(join(dossier, 'etat/termconnect/telephones.json'), '{"abi');
  writeFileSync(join(dossier, 'config/termconnect/config.toml'), '[veille]\nautomatique = false\necran_ferme = false\n');
  const fin = (p: ChildProcess) => (p.exitCode === null ? new Promise((ok) => p.once('exit', ok)) : p.exitCode);
  const un = lancer(dossier);
  for (let i = 0; i < 100 && !(await appeler({ type: 'etat' }, join(dossier, 'run/termconnect/programme.sock'))); i++) await attendre(100);
  const { XDG_CONFIG_HOME, XDG_RUNTIME_DIR, PATH } = process.env;
  Object.assign(process.env, { XDG_CONFIG_HOME: join(dossier, 'config'), XDG_RUNTIME_DIR: join(dossier, 'run'), PATH: '' }); // jamais le vrai systemctl
  assert.equal(await start(), 1);
  for (const [nom, v] of Object.entries({ XDG_CONFIG_HOME, XDG_RUNTIME_DIR, PATH })) v === undefined ? delete process.env[nom] : (process.env[nom] = v);
  un.kill('SIGKILL');
  await fin(un);

  writeFileSync(join(dossier, 'run/termconnect/ouvert'), '');
  const deux = lancer(dossier);
  const code = await Promise.race([fin(deux), attendre(5_000, 'encore vivant')]);
  deux.kill('SIGKILL');
  assert.equal(code, 1);
});
