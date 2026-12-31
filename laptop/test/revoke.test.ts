import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { revoke } from '../src/commandes/revoke.ts';
import { actifs, ajouter } from '../src/programme/telephones.ts';

// Jamais dans le vrai ~/.ssh.
const maison = mkdtempSync(join(tmpdir(), 'tc-'));
process.env.HOME = maison;
delete process.env.XDG_STATE_HOME;
assert.equal(homedir(), maison);

const dits: string[] = [];
const o = (...reponses: string[]) => ({ dire: (t: string) => void dits.push(t), demander: async (q: string) => (dits.push(q), reponses.shift() ?? null) });
const cles = () => readFileSync(join(maison, '.ssh/authorized_keys'), 'utf8');

test('revoke : aucun téléphone, choix, annulation, puis accès retiré programme arrêté', async () => {
  assert.equal(await revoke(o(), async () => null), 0);
  assert.match(dits.join('\n'), /Aucun téléphone ajouté/);
  ajouter({ id: 'a', nom: 'Pixel', secret: 's' }, 'ssh-ed25519 AAAA');
  ajouter({ id: 'b', nom: 'Fairphone', secret: 's' }, 'ssh-ed25519 BBBB');
  assert.equal(await revoke(o('3'), async () => null), 1);
  assert.equal(await revoke(o('2', 'non'), async () => null), 1);
  assert.equal(await revoke(o('2'), async () => null), 1);
  assert.equal(actifs().length, 2);
  assert.match(dits.join('\n'), /1\. Pixel, jamais connecté\n {2}2\. Fairphone/);
  assert.equal(await revoke(o('2', 'oui'), async () => null), 0);
  assert.deepEqual(actifs().map((t) => t.id), ['a']);
  assert.doesNotMatch(cles(), /termconnect:b/);
  assert.match(cles(), /termconnect:a/);
  // Programme ancien ou bloqué : la commande retire elle-même.
  assert.equal(await revoke(o('oui'), async () => ({ type: 'erreur', raison: 'inconnu' })), 0);
  assert.equal(cles(), '');
});
