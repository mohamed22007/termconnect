import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LIGNE, partagerTerminaux } from '../src/bashrc.ts';
import { SCRIPT_SSH, setup, type Outils } from '../src/commandes/setup.ts';
import { ecrireVeille, lireVeille } from '../src/reglages.ts';

function faux(reponses: (string | null)[], options: Partial<Outils> & { codes?: Record<string, number> } = {}) {
  const chemin = join(mkdtempSync(join(tmpdir(), 'tc-')), 'termconnect', 'config.toml');
  const bashrc = join(mkdtempSync(join(tmpdir(), 'tc-')), '.bashrc');
  const lances: string[] = [];
  const dits: string[] = [];
  const codes: Record<string, number> = { [`${SCRIPT_SSH} verifier`]: 1, ...options.codes };
  const o: Outils = {
    chemin,
    bashrc,
    administrateur: false,
    parSsh: false,
    dire: (t) => dits.push(t),
    demander: async (q) => {
      dits.push(q);
      if (reponses.length === 0) throw new Error(`question en trop : ${q}`);
      return reponses.shift()!;
    },
    lancer: (c, a) => {
      const ligne = [c, ...a].join(' ');
      lances.push(ligne);
      return codes[ligne] ?? 0;
    },
    ecoutesSsh: () => [],
    demanderCache: async () => null,
    comptePrive: () => true,
    rendezvous: async () => 0,
    ...options,
  };
  return { o, chemin, bashrc, lances, reponses, texte: () => dits.join('\n') };
}

const APPLIQUER = `sudo ${SCRIPT_SSH} appliquer`;

test('E03-REQ-01 : quatre oui, chaque réglage est demandé puis fait', async () => {
  const f = faux(['oui', 'O', ' Oui ', 'oui']);
  assert.equal(await setup(f.o), 0);
  assert.deepEqual(f.lances, [`${SCRIPT_SSH} verifier`, 'sudo -v', APPLIQUER]);
  assert.deepEqual(lireVeille(f.chemin), { automatique: true, ecran_ferme: true });
  assert.equal(statSync(f.chemin).mode & 0o777, 0o600);
  assert.doesNotMatch(f.texte(), /ne marchera pas|ATTENTION/);
});

test('E03-REQ-01 : une réponse vide ou autre ne vaut pas oui', async () => {
  const f = faux(['', 'ok', 'non', 'non', 'non', 'non']);
  assert.equal(await setup(f.o), 0);
  assert.equal(f.lances.some((l) => l.startsWith('sudo')), false);
});

test('E03-REQ-03 : avertit seulement si SSH est ouvert au réseau', async () => {
  const f = faux(['non', 'non', 'non', 'non'], { ecoutesSsh: () => ['0.0.0.0:22', '[::]:22'] });
  await setup(f.o);
  assert.match(f.texte(), /SSH est ouvert au réseau[\s\S]*ne marcheront plus[\s\S]*Réserver SSH/);
  const g = faux(['non', 'non', 'non', 'non'], { ecoutesSsh: () => ['127.0.0.1:22', '[::1]:22'] });
  await setup(g.o);
  assert.doesNotMatch(g.texte(), /ATTENTION/);
});

test('E03-REQ-05 : quatre non, rien ne change et les conséquences sont dites', async () => {
  const f = faux(['non', 'n', 'non', 'non']);
  assert.equal(await setup(f.o), 0);
  assert.deepEqual(f.lances, [`${SCRIPT_SSH} verifier`]);
  assert.deepEqual(lireVeille(f.chemin), { automatique: false, ecran_ferme: false });
  assert.match(f.texte(), /ni terminal ni fichier[\s\S]*en veille[\s\S]*Fermer l'écran/);
});

test('E03-REQ-06 : mot de passe faux, setup s’arrête sans rien écrire', async () => {
  const f = faux(['oui'], { codes: { 'sudo -v': 1 } });
  assert.equal(await setup(f.o), 1);
  assert.equal(f.lances.includes(APPLIQUER), false);
  assert.equal(lireVeille(f.chemin), null);
  assert.match(f.texte(), /Accès administrateur refusé/);
});

test('E03-REQ-06 : réglage SSH en échec, setup s’arrête sans rien écrire', async () => {
  const f = faux(['oui'], { codes: { [APPLIQUER]: 1 } });
  assert.equal(await setup(f.o), 1);
  assert.equal(lireVeille(f.chemin), null);
});

test('Ctrl-C ou entrée fermée : rien n’est écrit', async () => {
  const f = faux(['non', null]);
  assert.equal(await setup(f.o), 1);
  assert.equal(lireVeille(f.chemin), null);
});

test('deuxième fois : SSH déjà fait, le choix actuel est montré', async () => {
  const f = faux(['oui', 'non', 'non'], { codes: { [`${SCRIPT_SSH} verifier`]: 0 } });
  ecrireVeille(f.chemin, { automatique: true, ecran_ferme: true });
  assert.equal(await setup(f.o), 0);
  assert.deepEqual(f.lances, [`${SCRIPT_SSH} verifier`]);
  assert.match(f.texte(), /Déjà fait[\s\S]*Choix actuel : oui/);
  assert.deepEqual(lireVeille(f.chemin), { automatique: true, ecran_ferme: false });
});

test('sudo termconnect setup est refusé', async () => {
  const f = faux([], { administrateur: true });
  assert.equal(await setup(f.o), 1);
  assert.deepEqual(f.lances, []);
});

test('les autres réglages sont gardés, un fichier abîmé n’est pas écrasé', async () => {
  const f = faux(['oui', 'oui', 'oui']);
  ecrireVeille(f.chemin, { automatique: false, ecran_ferme: false });
  writeFileSync(f.chemin, `turn = ""\n${readFileSync(f.chemin, 'utf8')}`);
  ecrireVeille(f.chemin, { automatique: true, ecran_ferme: false });
  assert.match(readFileSync(f.chemin, 'utf8'), /turn = ""/);
  writeFileSync(f.chemin, 'veille = [');
  assert.equal(await setup(f.o), 1);
  assert.equal(readFileSync(f.chemin, 'utf8'), 'veille = [');
  assert.deepEqual(f.lances, []);
});

test('compte de rendez-vous : proposé à la fin, seulement s’il manque', async () => {
  for (const [reponse, demandes] of [['oui', 1], ['non', 0]] as const) {
    let n = 0;
    const f = faux(['non', 'non', 'non', 'non', reponse], { comptePrive: () => false, rendezvous: async () => ++n });
    assert.equal(await setup(f.o), 0);
    assert.equal(n, demandes);
    assert.notEqual(lireVeille(f.chemin), null);
  }
});

test('E05-REQ-01 et 05 : oui ajoute une seule ligne, non la retire, le reste est gardé', async () => {
  const octets = Buffer.concat([Buffer.from('alias é=ls # '), Buffer.from([0xe9]), Buffer.from('\nexport X=1')]); // latin1, sans fin de ligne
  const f = faux(['non', 'non', 'non', 'oui']);
  writeFileSync(f.bashrc, octets, { mode: 0o600 });
  assert.equal(await setup(f.o), 0);
  assert.deepEqual(readFileSync(f.bashrc), Buffer.concat([octets, Buffer.from(`\n${LIGNE}\n`)]));
  assert.equal(statSync(f.bashrc).mode & 0o777, 0o600);
  f.reponses.push('non', 'non', 'non', 'oui');
  await setup(f.o);
  assert.equal(readFileSync(f.bashrc, 'utf8').split(LIGNE).length, 2);
  assert.match(f.texte(), /Choix actuel : non[\s\S]*Choix actuel : oui\.\nPartager/);
  f.reponses.push('non', 'non', 'non', 'non');
  await setup(f.o);
  assert.deepEqual(readFileSync(f.bashrc), Buffer.concat([octets, Buffer.from('\n')]));
  assert.match(f.texte(), /ne seront pas visibles/);
});

test('un ~/.bashrc absent est créé, un lien symbolique reste un lien', () => {
  const dossier = mkdtempSync(join(tmpdir(), 'tc-'));
  const lien = join(dossier, 'lien');
  partagerTerminaux(join(dossier, 'vrai'), true);
  symlinkSync('vrai', lien);
  partagerTerminaux(lien, false);
  assert.equal(readFileSync(join(dossier, 'vrai'), 'utf8'), '');
  assert.equal(lstatSync(lien).isSymbolicLink(), true);
});
