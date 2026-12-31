import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appeler, servir } from '../src/programme/api.ts';

test('la socket est privée et les messages passent dans les deux sens', async () => {
  const chemin = join(mkdtempSync(join(tmpdir(), 'tc-')), 's');
  assert.equal(await appeler({ type: 'etat' }, chemin), null);
  const serveur = await servir(chemin, {
    async echo(demande, e) {
      e.envoyer({ type: 'un', x: demande.x });
      for await (const m of e.recus) {
        e.envoyer({ type: 'deux', y: m.y });
        break;
      }
    },
  });
  assert.equal(statSync(chemin).mode & 0o777, 0o600);
  const e = (await appeler({ type: 'echo', x: 1 }, chemin))!;
  const recus = [];
  for await (const m of e.recus) {
    recus.push(m);
    if (m.type === 'un') e.envoyer({ type: 'suite', y: 2 });
  }
  assert.deepEqual(recus, [{ type: 'un', x: 1 }, { type: 'deux', y: 2 }]);
  const inconnu = (await appeler({ type: 'rien' }, chemin))!;
  for await (const m of inconnu.recus) assert.equal(m.raison, 'inconnu');
  serveur.close();
});
