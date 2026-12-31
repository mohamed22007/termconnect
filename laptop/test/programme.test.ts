import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as attendre } from 'node:timers/promises';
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
    await (await import(${JSON.stringify(new URL('../src/programme/programme.ts', import.meta.url).href)})).lancer();`;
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
