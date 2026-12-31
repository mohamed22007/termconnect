import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import type { CodeErreur, Transfert } from '../src/moteur.ts';
import { appels, avecApp, capture, CONNECTE, preparer, verifierTaille } from './outils.ts';

preparer();
const ligne = (page: Page, nom: string) => page.getByRole('button', { name: new RegExp(`^${nom}`) });
const titre = (page: Page, nom: string) => page.getByRole('heading', { name: nom, exact: true, level: 1 }).waitFor();
async function ouvrir(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Fichiers' }).click();
  await ligne(page, 'rapport.pdf').waitFor();
}
const T = (o: Partial<Transfert>): Transfert => ({
  id: 'x', sens: 'vers_telephone', nom: 'rapport.pdf', octets: 0, taille: 2_400_000, etat: 'en_cours', ...o,
});
const transfert = (page: Page, o: Partial<Transfert>) => page.evaluate((t) => window.faux.transfert(t), T(o));

test('E06-REQ-01 à 05 : dossier personnel, navigation, racine, accès refusé, dossier vide', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await titre(page, 'Dossier personnel');
    assert.deepEqual(await appels(page, 'lister'), [{}]);
    const noms = await page.locator('.liste .fort').allTextContents();
    assert.deepEqual(noms.slice(0, 5), ['Dossier parent', 'Documents', 'Images', 'Vide', 'notes.md']);
    assert.match((await ligne(page, 'rapport.pdf').textContent())!.replace(/\s/g, ' '), /2,4 Mo, /);
    await verifierTaille(page);
    await capture(page, '5-fichiers');

    await ligne(page, 'Vide').click();
    await titre(page, 'Vide');
    await page.getByRole('heading', { name: 'Dossier vide' }).waitFor();
    await capture(page, '5-vide');

    for (const nom of ['Dossier personnel', 'home', 'Racine du laptop']) {
      await ligne(page, 'Dossier parent').click();
      await titre(page, nom);
    }
    assert.equal(await ligne(page, 'Dossier parent').count(), 0);
    await ligne(page, 'root').click();
    await page.getByText('Accès refusé', { exact: true }).waitFor();
    await titre(page, 'Racine du laptop');
    await capture(page, '5-refuse');
    await ligne(page, 'etc').click();
    await titre(page, 'etc');
    // Le dossier est gardé d'un onglet à l'autre.
    await page.getByRole('button', { name: 'Terminaux' }).click();
    await titre(page, 'Terminaux');
    await page.getByRole('button', { name: 'Fichiers' }).click();
    await titre(page, 'etc');
  }));

test('Bouton Retour : remonte, puis quitte depuis le dossier personnel', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await ligne(page, 'Documents').click();
    await titre(page, 'Documents');
    await page.evaluate(() => window.faux.retour());
    await titre(page, 'Dossier personnel');
    await page.evaluate(() => window.faux.retour());
    assert.equal((await appels(page, 'reduire')).length, 1);
  }));

test('Noms hostiles ou très longs : affichés comme du texte', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    const piege = '<img src=x onerror="window.pirate=1">';
    await page.evaluate((p) => window.faux.dossier('/home/mohamed/Documents', [
      { nom: p, type: 'dossier', taille: 0, date: 0 },
      { nom: 'photo\u202egpj.exe', type: 'fichier', taille: 1, date: 0 },
      { nom: 'un-nom-vraiment-très-long-'.repeat(8) + '.txt', type: 'fichier', taille: 1, date: 0 },
    ]), piege);
    await ligne(page, 'Documents').click();
    await page.getByText(piege, { exact: true }).waitFor();
    await page.getByText('photo\ufffdgpj.exe').waitFor();
    assert.equal(await page.locator('li img').count(), 0);
    await verifierTaille(page);
    await capture(page, '5-hostile');
    // Le vrai nom est envoyé au moteur, pas le nom nettoyé.
    await ligne(page, 'photo').click();
    await page.evaluate(() => window.faux.echouer('telecharger', 'introuvable'));
    await page.getByRole('button', { name: 'Télécharger (1)' }).click();
    await page.getByText(/^Introuvable sur le laptop/).waitFor();
    assert.deepEqual(await appels(page, 'telecharger'), [{ chemin: '/home/mohamed/Documents/photo\u202egpj.exe' }]);
    assert.equal(await page.evaluate(() => (window as never as { pirate?: number }).pirate), undefined);
  }));

test('E06-REQ-06 : téléchargement de deux fichiers, progression, fin', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    assert.equal(await page.getByRole('button', { name: 'Télécharger' }).isDisabled(), true);
    await ligne(page, 'rapport.pdf').click();
    await ligne(page, 'notes.md').click();
    assert.equal(await ligne(page, 'rapport.pdf').getAttribute('aria-pressed'), 'true');
    await capture(page, '5-choix');
    await page.getByRole('button', { name: 'Télécharger (2)' }).click();
    await titre(page, 'Transferts');
    assert.deepEqual(await appels(page, 'telecharger'), [
      { chemin: '/home/mohamed/rapport.pdf' },
      { chemin: '/home/mohamed/notes.md' },
    ]);
    const barre = page.getByRole('progressbar', { name: 'rapport.pdf' });
    const id = (await page.evaluate(() => window.faux.moteur.transferts())).transferts.find((t) => t.nom === 'rapport.pdf')!.id;
    const annuler = page.getByRole('button', { name: 'Annuler rapport.pdf' });
    await annuler.focus();
    await transfert(page, { id, octets: 1_560_000 });
    await page.waitForFunction(() => document.querySelector('[aria-valuenow="65"]'));
    assert.equal(await barre.getAttribute('aria-valuenow'), '65');
    // La progression ne prend pas le focus.
    assert.equal(await annuler.evaluate((b) => b === document.activeElement), true);
    await verifierTaille(page);
    await capture(page, '5-progression');
    await transfert(page, { id, octets: 2_400_000, etat: 'fini' });
    await page.getByText(/^Dans Téléchargements, 2,4/).waitFor();
    await page.getByText('rapport.pdf est dans Téléchargements').waitFor();
    assert.equal(await barre.count(), 0);
  }));

test('E06-REQ-07 : coupure courte, la même progression continue', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await transfert(page, { octets: 1_200_000 });
    await page.evaluate(() => window.faux.regler({ lien: 'reconnexion' }));
    await page.getByRole('button', { name: 'Transferts (1)' }).click();
    assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '50');
    await page.evaluate(() => window.faux.regler({ lien: 'connecte' }));
    await transfert(page, { octets: 1_800_000 });
    await page.waitForFunction(() => document.querySelector('[aria-valuenow="75"]'));
  }));

test('E06-REQ-08 : coupure longue, « Transfert interrompu », recommencer à zéro', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await ligne(page, 'rapport.pdf').click();
    await page.getByRole('button', { name: 'Télécharger (1)' }).click();
    await titre(page, 'Transferts');
    const id = (await page.evaluate(() => window.faux.moteur.transferts())).transferts[0]!.id;
    await page.evaluate(() => window.faux.regler({ lien: 'deconnecte', erreur: 'non_connecte' }));
    await transfert(page, { id, octets: 100, etat: 'erreur', erreur: 'transfert_interrompu' });
    await page.getByText('Transfert interrompu', { exact: true }).waitFor();
    await verifierTaille(page);
    await capture(page, '5-interrompu');
    // Encore coupé : le bouton reste.
    await page.getByRole('button', { name: 'Recommencer rapport.pdf à zéro' }).click();
    await page.getByText('Non connecté', { exact: true }).waitFor();
    await page.evaluate(() => window.faux.regler({ lien: 'connecte' }));
    await page.getByRole('button', { name: 'Recommencer rapport.pdf à zéro' }).click();
    assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '0');
    assert.equal(await page.getByRole('button', { name: /^Recommencer/ }).count(), 0);
    assert.deepEqual((await appels(page, 'telecharger')).at(-1), { chemin: '/home/mohamed/rapport.pdf' });
  }));

test('Transfert lancé par termconnect send : pas de faux bouton « Recommencer »', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await transfert(page, { id: 'send', etat: 'erreur', erreur: 'transfert_interrompu' });
    await page.getByRole('button', { name: 'Transferts' }).click();
    await page.getByText('Transfert interrompu', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: /^Recommencer/ }).count(), 0);
  }));

test('E06-REQ-10 : pas assez de place, dit avant de commencer', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await ligne(page, 'sauvegarde.tar.gz').click();
    await page.evaluate(() => window.faux.echouer('telecharger', 'plus_de_place'));
    await page.getByRole('button', { name: 'Télécharger (1)' }).click();
    await page.getByText('Pas assez de place sur le téléphone : sauvegarde.tar.gz').waitFor();
    await titre(page, 'Dossier personnel');
    await capture(page, '5-place');
  }));

test('Appuis répétés : aucun fichier ne part deux fois', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await ligne(page, 'notes.md').click();
    await ligne(page, 'rapport.pdf').click();
    // Le premier part, le deuxième est retenu, pendant que la progression arrive.
    await page.evaluate(() => {
      const vrai = window.faux.moteur.telecharger;
      let n = 0;
      window.faux.moteur.telecharger = async (o) => {
        if (n++ === 0) return vrai(o);
        await new Promise<void>((suite) => ((window as never as { laisser: () => void }).laisser = suite));
        window.faux.moteur.telecharger = vrai;
        window.faux.echouer('telecharger', 'plus_de_place');
        return vrai(o);
      };
    });
    await page.getByRole('button', { name: 'Télécharger (2)' }).click();
    const reste = page.getByRole('button', { name: 'Télécharger (1)' });
    await reste.waitFor();
    await transfert(page, { id: 'autre', octets: 10 });
    await page.waitForTimeout(50);
    assert.equal(await reste.isDisabled(), true);
    await page.evaluate(() => (window as never as { laisser: () => void }).laisser());
    await page.getByText('Pas assez de place sur le téléphone : rapport.pdf').waitFor();
    assert.equal(await ligne(page, 'notes.md').getAttribute('aria-pressed'), 'false');
    await reste.click();
    await titre(page, 'Transferts');
    const chemins = (await appels(page, 'telecharger')).map((a) => (a as { chemin: string }).chemin);
    assert.equal(chemins.filter((c) => c.endsWith('notes.md')).length, 1);

    // « Recommencer », deux fois de suite.
    const t = (await page.evaluate(() => window.faux.moteur.transferts())).transferts.find((x) => x.nom === 'notes.md')!;
    await transfert(page, { ...t, etat: 'erreur', erreur: 'transfert_interrompu' });
    await page.getByRole('button', { name: 'Recommencer notes.md à zéro' }).evaluate((b: HTMLElement) => {
      b.click();
      b.click();
    });
    await page.getByRole('progressbar', { name: 'notes.md' }).waitFor();
    assert.equal((await appels(page, 'telecharger')).length, chemins.length + 1);
  }));

test('E06-REQ-11 : envoi dans le dossier ouvert, ou rien de choisi', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await ligne(page, 'Images').click();
    await titre(page, 'Images');
    // Rien n'est choisi : le contrat répond null, qu'Android enlève.
    await page.evaluate(() => {
      const vrai = window.faux.moteur.envoyer;
      window.faux.moteur.envoyer = async () => ((window.faux.moteur.envoyer = vrai), {} as { id: null });
    });
    await page.getByRole('button', { name: 'Envoyer ici' }).click();
    await page.waitForTimeout(50);
    await titre(page, 'Images');
    await page.getByRole('button', { name: 'Envoyer ici' }).click();
    await titre(page, 'Transferts');
    assert.deepEqual(await appels(page, 'envoyer'), [{ dossier: '/home/mohamed/Images' }]);
    await page.getByText('Du téléphone vers le laptop').waitFor();
    await page.getByRole('button', { name: 'Annuler IMG_2042.jpg' }).click();
    await page.getByText('Annulé', { exact: true }).waitFor();
    await page.evaluate(() => window.faux.retour());
    await titre(page, 'Images');
  }));

const CAUSES: [CodeErreur, string][] = [
  ['acces_refuse', 'Accès refusé dans ce dossier du laptop'],
  ['plus_de_place', 'Plus assez de place sur le laptop'],
  ['transfert_interrompu', 'Transfert interrompu'],
];
test("E06-REQ-13 et 15 : la cause d'un envoi raté est affichée", () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await page.getByRole('button', { name: 'Transferts' }).click();
    for (const [erreur, texte] of CAUSES) {
      await transfert(page, { id: erreur, sens: 'vers_laptop', nom: `${erreur}.jpg`, etat: 'erreur', erreur });
      await page.getByRole('listitem').getByText(texte, { exact: true }).waitFor();
    }
    await capture(page, '5-causes');
  }));

test('E07-REQ-09 : un transfert avance pendant le verrouillage', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await transfert(page, { octets: 240_000 });
    await page.evaluate(() => window.faux.verrouiller());
    await page.getByLabel('Code', { exact: true }).waitFor();
    await transfert(page, { octets: 1_200_000 });
    await page.getByLabel('Code', { exact: true }).fill('123456');
    await page.getByRole('button', { name: 'Ouvrir', exact: true }).click();
    await page.getByRole('button', { name: 'Transferts (1)' }).click();
    assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '50');
  }));

test('Petit téléphone, 360 px de large', () =>
  avecApp(
    { etat: CONNECTE },
    async (page) => {
      await page.getByRole('button', { name: /^projet/ }).click();
      await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent?.includes('package.json'));
      await page.getByRole('button', { name: 'Ctrl', exact: true }).click();
      await verifierTaille(page);
      await capture(page, '6-petit-terminal');
      await page.getByRole('button', { name: 'Retour aux terminaux' }).click();
      await ouvrir(page);
      await transfert(page, {});
      await page.getByRole('button', { name: 'Transferts (1)' }).waitFor();
      await verifierTaille(page);
      await capture(page, '6-petit-fichiers');
    },
    { viewport: { width: 360, height: 640 } },
  ));
