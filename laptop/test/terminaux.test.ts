import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyser, estLibre, limiter, lisible } from '../src/commandes/terminaux.ts';

test('E05-REQ-02 : la liste garde les accents, les espaces et les retours à la ligne', () => {
  const sortie = '$0\t2\t10\t0\tbash\t/home/é a\tb\n$12\t0\t11\tnotes\tnpm\t/tmp/x\ny\n';
  assert.deepEqual(analyser(sortie, (c) => c === 'bash'), [
    { id: '$0', nom: '0', dossier: '/home/é a\tb', commande: 'bash', libre: true, attaches: 2 },
    { id: '$12', nom: 'notes', dossier: '/tmp/x\ny', commande: 'npm', libre: false, attaches: 0 },
  ]);
  assert.deepEqual(analyser(''), []);
});

test('E05-REQ-13 : un script bash n’est pas un shell libre', () => {
  const stat = (tpgid: number) => () => `42 (ba) sh) S 1 42 42 34816 ${tpgid} 4194304 1`;
  assert.equal(estLibre('bash', '42', stat(42)), true);
  assert.equal(estLibre('bash', '42', stat(77)), false);
  assert.equal(estLibre('npm', '42', stat(42)), false);
});

test('list : un nom de dossier ne peut pas agir sur le terminal', () => {
  assert.equal(lisible('/tmp/é \x1b]0;titre\x07\x1b[31m\n\x9b'), '/tmp/é ?]0;titre??[31m??');
});

test('_historique : trop long, les lignes les plus récentes sont gardées entières', () => {
  assert.equal(limiter('un\ndeux\n', 100), 'un\ndeux\n');
  assert.equal(limiter('premiere\ndeux\ntrois\n', 14), 'deux\ntrois\n');
});
