import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ecranFerme, surSecteur } from '../src/programme/veille.ts';

function faux(contenu: Record<string, Record<string, string>>) {
  const base = mkdtempSync(join(tmpdir(), 'tc-'));
  for (const [dossier, fichiers] of Object.entries(contenu)) {
    mkdirSync(join(base, dossier));
    for (const [f, texte] of Object.entries(fichiers)) writeFileSync(join(base, dossier, f), texte + '\n');
  }
  return base;
}

test('secteur : chargeur, batterie seule, ordinateur fixe', () => {
  const BAT0 = { type: 'Battery' };
  assert.equal(surSecteur(faux({ BAT0, AC: { type: 'Mains', online: '1' } })), true);
  assert.equal(surSecteur(faux({ BAT0, AC: { type: 'Mains', online: '0' }, usb: { type: 'USB', online: '1' } })), true);
  assert.equal(surSecteur(faux({ BAT0, AC: { type: 'Mains', online: '0' } })), false);
  assert.equal(surSecteur(faux({ BAT0 })), false);
  assert.equal(surSecteur(faux({ souris: { type: 'Battery', scope: 'Device' } })), true);
  assert.equal(surSecteur('/absent'), true);
});

test('écran fermé ou ouvert', () => {
  assert.equal(ecranFerme(faux({ LID0: { state: 'state:      closed' } })), true);
  assert.equal(ecranFerme(faux({ LID0: { state: 'state:      open' } })), false);
  assert.equal(ecranFerme('/absent'), false);
});
