import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bilan, charger, compte, noter, texteTableau, type Essai } from '../src/essais.ts';

const essai = (n: number, suite: Partial<Essai> = {}): Essai => ({
  id: String(n),
  date: new Date(2026, 11, 30 + (n % 2), 8 + (n % 10)).toISOString(),
  ici: '4G/5G',
  autre: 'Box Bouygues',
  resultat: 'Connecté',
  famille: 'IPv6',
  memeReseau: false,
  ...suite,
});
const serie = (reussis: number, bloques: number) => [
  ...Array.from({ length: reussis }, (_, i) => essai(i)),
  ...Array.from({ length: bloques }, (_, i) =>
    essai(100 + i, { resultat: 'Bloqué', famille: null }),
  ),
];

test('E01-REQ-17 et 18 : le verdict vient à 10 essais, avec 9 réussites au moins', () => {
  assert.equal(bilan(serie(9, 0)).verdict, 'en-cours');
  assert.equal(bilan(serie(10, 0)).verdict, 'reussi');
  assert.equal(bilan(serie(9, 1)).verdict, 'reussi');
  assert.equal(bilan(serie(8, 2)).verdict, 'echoue');
  assert.equal(bilan(serie(10, 2)).verdict, 'echoue');
  assert.deepEqual(bilan(serie(9, 1)), { total: 10, reussis: 9, jours: 2, verdict: 'reussi' });
});

test('seuls les essais 4G/5G vers la box Bouygues comptent', () => {
  assert.equal(compte(essai(1)), true);
  assert.equal(compte(essai(1, { ici: 'Box Bouygues', autre: '4G/5G' })), true);
  assert.equal(compte(essai(1, { memeReseau: true })), false);
  assert.equal(compte(essai(1, { autre: 'Autre box' })), false);
  assert.equal(compte(essai(1, { autre: null, resultat: 'Rendez-vous impossible' })), true);
  assert.equal(compte(essai(1, { ici: 'Box Bouygues', autre: 'Box Bouygues' })), false);
});

test('un essai complété plus tard ne compte pas deux fois', () => {
  const liste = noter(noter([], essai(1, { famille: null })), essai(1));
  assert.equal(liste.length, 1);
  assert.equal(liste[0]!.famille, 'IPv6');
});

test('E01-REQ-16 : la copie ne contient aucune adresse', () => {
  const texte = texteTableau(serie(9, 1));
  assert.match(texte, /Connecté \| IPv6 \| 4G\/5G → Box Bouygues \| oui/);
  assert.match(texte, /Total : 9 réussis sur 10, sur 2 jour\(s\)/);
  assert.doesNotMatch(texte, /\d+\.\d+\.\d+\.\d+|[0-9a-f]{1,4}:[0-9a-f]{1,4}:/i);
});

test('un stockage abîmé donne un tableau vide', () => {
  assert.deepEqual(charger({ getItem: () => '{abc' }), []);
  assert.deepEqual(charger({ getItem: () => null }), []);
});
