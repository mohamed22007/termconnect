import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Element } from '../src/moteur.ts';
import { depuisBase64, texteVersBase64, versBase64 } from '../src/octets.ts';
import { date, joindre, nomDe, parent, propre, taille, trier } from '../src/textes.ts';
import { avecCtrl, collage, fleche } from '../src/touches.ts';

test('les caractères qui déguisent un nom sont montrés', () => {
  assert.equal(propre('photo\u202egpj.exe'), 'photo\ufffdgpj.exe');
  assert.equal(propre('a\nb\x1b[31m'), 'a\ufffdb\ufffd[31m');
  assert.equal(propre('été 日本 👍.txt'), 'été 日本 👍.txt');
});

test('tailles', () => {
  const lire = (n: number) => taille(n).replace(/\s/g, ' ');
  assert.equal(lire(0), '0 o');
  assert.equal(lire(999), '999 o');
  assert.equal(lire(6200), '6,2 Ko');
  assert.equal(lire(999_960), '1 Mo');
  assert.equal(lire(2_400_000), '2,4 Mo');
  assert.equal(lire(5e15), '5 000 To');
});

test('dates', () => {
  const maintenant = new Date(2026, 11, 31, 9, 0);
  const lire = (...d: [number, number, number, number, number]) => date(new Date(...d).getTime() / 1000, maintenant);
  assert.equal(lire(2026, 11, 31, 8, 5), '08:05');
  assert.equal(lire(2026, 11, 30, 23, 59), 'hier');
  assert.equal(lire(2026, 11, 12, 8, 0), '12 déc.');
  assert.equal(lire(2025, 11, 12, 8, 0), '12 déc. 2025');
});

test('chemins', () => {
  assert.equal(joindre('/', 'etc'), '/etc');
  assert.equal(joindre('/home', 'a'), '/home/a');
  assert.equal(parent('/home/a'), '/home');
  assert.equal(parent('/home'), '/');
  assert.equal(nomDe('/home/a'), 'a');
});

test('dossiers, fichiers, puis éléments cachés', () => {
  const e = (nom: string, type: Element['type']): Element => ({ nom, type, taille: 0, date: 0 });
  const noms = trier([e('.b', 'fichier'), e('z10', 'fichier'), e('z9', 'fichier'), e('Été', 'dossier'), e('.a', 'dossier'), e('eau', 'dossier')]);
  assert.deepEqual(noms.map((x) => x.nom), ['eau', 'Été', 'z9', 'z10', '.a', '.b']);
});

test('base64 : texte accentué, octets et long texte', () => {
  assert.equal(new TextDecoder().decode(depuisBase64(texteVersBase64('é👍'))), 'é👍');
  const long = new Uint8Array(100_000).map((_, i) => i % 256);
  assert.deepEqual(depuisBase64(versBase64(long)), long);
});

test('touches : Ctrl et flèches', () => {
  assert.equal(avecCtrl('c'), '\x03');
  assert.equal(avecCtrl('C'), '\x03');
  assert.equal(avecCtrl('['), '\x1b');
  assert.equal(avecCtrl(' '), '\0');
  assert.equal(avecCtrl('é'), null);
  assert.equal(avecCtrl('1'), null);
  assert.equal(fleche('haut', false, false), '\x1b[A');
  assert.equal(fleche('haut', true, false), '\x1bOA');
  assert.equal(fleche('gauche', true, true), '\x1b[1;5D');
});

test('texte collé : les caractères de commande cachés sont retirés', () => {
  assert.equal(collage('a\x1b[201~b\tc\nd\x03'), 'a[201~b\tc\nd');
});
