import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { test } from 'node:test';
import { decalage, decompresser, lireLigne } from '../src/historique.ts';

const texte = (l: string) => lireLigne(l, {}).morceaux.map((m) => m.texte).join('');

test('Historique : couleurs et styles, gardés d’une ligne à la suivante', () => {
  const a = lireLigne('\x1b[1;31mrouge\x1b[39m gras', {});
  assert.deepEqual(a.morceaux.map((m) => [m.texte, m.style.texte, m.style.gras]), [['rouge', '#cc0000', true], [' gras', undefined, true]]);
  const b = lireLigne('suite\x1b[0;38;5;196;48;2;1;2;3mx\x1b[mfin', a.style);
  assert.equal(b.morceaux[0]!.style.gras, true);
  assert.deepEqual(b.morceaux[1]!.style, { texte: 'rgb(255,0,0)', fond: 'rgb(1,2,3)' });
  assert.deepEqual(b.style, {});
});

test('Historique : liens, titres et presse-papiers sont jetés', () => {
  assert.equal(texte('a\x1b]8;;https://exemple.test\x1b\\lien\x1b]8;;\x1b\\b'), 'alienb');
  assert.equal(texte('a\x1b]52;c;cGlyYXRl\x07b\x1b[2J\x1b(0c\x9b\x07'), 'abc');
  assert.equal(texte('a\x1b]52;c;jamais fini'), 'a');
  assert.equal(texte('\tété 日本'), '\tété 日本');
});

test('Historique : la suite est ajoutée, un autre contenu est refait', () => {
  assert.equal(decalage([], ['a']), 0);
  assert.equal(decalage(['a', 'b'], ['a', 'b', 'c']), 0);
  assert.equal(decalage(['a', 'b', 'c'], ['b', 'c', 'd']), 1);
  assert.equal(decalage(['a', 'b'], ['x', 'y']), -1);
  assert.equal(decalage(['a', 'b'], []), -1);
});

test('Historique : gzip', async () => {
  assert.deepEqual(await decompresser(gzipSync('é\n\nb\n')), ['é', '', 'b']);
  assert.deepEqual(await decompresser(new Uint8Array()), []);
});
