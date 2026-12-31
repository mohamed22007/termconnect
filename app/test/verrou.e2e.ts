import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appels, avecApp, capture, CONNECTE, preparer, verifierTaille } from './outils.ts';

preparer();
const FERME = { codeCree: true, ouvert: false };

test("E07-REQ-01 : premier lancement, code créé et empreinte proposée, puis demande d'un laptop", () =>
  avecApp({}, async (page) => {
    await page.getByRole('heading', { name: 'Créez votre code' }).waitFor();
    const empreinte = page.getByRole('checkbox', { name: "Ouvrir aussi avec l'empreinte" });
    assert.equal(await empreinte.isChecked(), true);
    await verifierTaille(page);
    await capture(page, '1-creation');
    const valider = page.getByRole('button', { name: 'Créer le code' });
    await page.getByLabel('Code, 6 chiffres au moins').fill('12345');
    await valider.click();
    assert.equal(await page.getByRole('alert').textContent(), 'Tapez au moins 6 chiffres');
    await page.getByLabel('Code, 6 chiffres au moins').fill('123456');
    await page.getByLabel('Le même code, encore une fois').fill('123457');
    await valider.click();
    assert.equal(await page.getByRole('alert').textContent(), 'Les deux codes sont différents');
    await capture(page, '1-creation-erreur');
    assert.deepEqual(await appels(page, 'creerCode'), []);
    await page.getByLabel('Le même code, encore une fois').fill('123456');
    await valider.click();
    await page.getByRole('heading', { name: 'Scannez le QR code du laptop' }).waitFor();
    assert.deepEqual(await appels(page, 'creerCode'), [{ code: '123456', empreinte: true }]);
  }));

test('E07-REQ-01 : téléphone sans empreinte, ou empreinte annulée', async () => {
  await avecApp({ etat: { verrou: { empreintePossible: false } } }, async (page) => {
    assert.equal(await page.getByRole('checkbox').count(), 0);
  });
  await avecApp({}, async (page) => {
    await page.evaluate(() => window.faux.echouer('creerCode', 'annule'));
    await page.getByLabel('Code, 6 chiffres au moins').fill('123456');
    await page.getByLabel('Le même code, encore une fois').fill('123456');
    await page.getByRole('button', { name: 'Créer le code' }).click();
    await page.getByText("L'empreinte n'a pas été confirmée").waitFor();
  });
});

test("E07-REQ-02 : l'empreinte est demandée tout de suite et ouvre l'app", () =>
  avecApp({ etat: { ...CONNECTE, verrou: { ...FERME, empreinteActive: true } } }, async (page) => {
    await page.getByRole('heading', { name: 'Posez votre doigt pour ouvrir' }).waitFor();
    await page.waitForFunction(() => window.faux.appels.some((a) => a.methode === 'ouvrirAvecEmpreinte'));
    await verifierTaille(page);
    await capture(page, '1-empreinte');
    await page.evaluate(() => window.faux.regler({ verrou: { codeCree: true, ouvert: true, empreinteActive: true, empreintePossible: true } }));
    await page.getByRole('heading', { name: 'Terminaux' }).waitFor();
  }));

test("E07-REQ-03 : l'empreinte échoue, le code ouvre", () =>
  avecApp({ etat: { ...CONNECTE, verrou: { ...FERME, empreinteActive: true } } }, async (page) => {
    await page.getByRole('button', { name: 'Utiliser le code' }).click();
    await verifierTaille(page);
    await capture(page, '1-code');
    await page.getByLabel('Code', { exact: true }).fill('123456');
    await page.getByRole('button', { name: 'Ouvrir', exact: true }).click();
    await page.getByRole('heading', { name: 'Terminaux' }).waitFor();
  }));

test('E07-REQ-03 : empreinte devenue indisponible, le code est demandé', async () => {
  await avecApp({ etat: { ...CONNECTE, verrou: { ...FERME, empreinteActive: true } }, auto: true }, async (page) => {
    // Le premier essai est déjà parti : verrouiller de nouveau en prévoyant l'échec.
    await page.evaluate(() => window.faux.echouer('ouvrirAvecEmpreinte', 'empreinte_indisponible'));
    await page.getByRole('heading', { name: 'Terminaux' }).waitFor();
    await page.evaluate(() => window.faux.verrouiller());
    await page.getByText('Empreinte indisponible, tapez le code').waitFor();
    await page.getByLabel('Code', { exact: true }).waitFor();
  });
});

test("E07-REQ-02 : verrouillée en arrière-plan, l'empreinte est demandée une fois au retour", () =>
  avecApp({ etat: { ...CONNECTE, verrou: { codeCree: true, ouvert: true, empreinteActive: true } } }, async (page) => {
    const cacher = (oui: boolean) =>
      page.evaluate((c) => {
        Object.defineProperty(document, 'hidden', { value: c, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }, oui);
    await page.getByRole('button', { name: /^projet/ }).waitFor();
    await cacher(true);
    await page.evaluate(() => window.faux.verrouiller());
    await page.waitForTimeout(50);
    assert.equal((await appels(page, 'ouvrirAvecEmpreinte')).length, 0);
    await page.evaluate(() => window.faux.echouer('ouvrirAvecEmpreinte', 'annule'));
    await cacher(false);
    await page.getByRole('heading', { name: 'Posez votre doigt pour ouvrir' }).waitFor();
    await page.waitForTimeout(50);
    assert.equal((await appels(page, 'ouvrirAvecEmpreinte')).length, 1);
    // Après une annulation, un changement du lien ne redemande rien. Le bouton, si.
    await page.evaluate(() => window.faux.regler({ lien: 'reconnexion' }));
    await page.waitForTimeout(50);
    assert.equal((await appels(page, 'ouvrirAvecEmpreinte')).length, 1);
    await page.getByRole('button', { name: "Déverrouiller avec l'empreinte" }).click();
    await page.waitForTimeout(50);
    assert.equal((await appels(page, 'ouvrirAvecEmpreinte')).length, 2);
  }));

test('Clavier ouvert : le champ et son erreur restent visibles', () =>
  avecApp(
    {},
    async (page) => {
      const dansEcran = async (texte: string) => {
        for (const boite of [await page.locator(':focus').boundingBox(), await page.getByText(texte).boundingBox()]) {
          assert.ok(boite && boite.y >= 0 && boite.y + boite.height <= 400, `${texte} : ${JSON.stringify(boite)}`);
        }
      };
      await page.getByLabel('Code, 6 chiffres au moins').fill('123456');
      await page.getByLabel('Le même code, encore une fois').fill('1');
      await page.keyboard.press('Enter');
      await capture(page, '7-creation-clavier');
      await dansEcran('Les deux codes sont différents');
      await page.evaluate(() => window.faux.regler({ laptop: 'l', verrou: { codeCree: true, ouvert: false, empreinteActive: false, empreintePossible: true } }));
      const code = page.getByLabel('Code', { exact: true });
      await code.fill('999999');
      await page.keyboard.press('Enter');
      await page.getByText('Mauvais code').waitFor();
      await capture(page, '7-code-clavier');
      await dansEcran('Mauvais code');
      await page.getByRole('button', { name: 'Code oublié' }).click();
      await capture(page, '7-oublie-clavier');
      const boite = (await page.getByRole('dialog').boundingBox())!;
      assert.ok(boite.y >= 0 && boite.y + boite.height <= 400);
    },
    { viewport: { width: 360, height: 400 } },
  ));

test('E07-REQ-04 : mauvais code, puis attente', () =>
  avecApp({ etat: { ...CONNECTE, verrou: FERME } }, async (page) => {
    const champ = page.getByLabel('Code', { exact: true });
    const ouvrir = page.getByRole('button', { name: /^(Ouvrir|Attendez)/ });
    await champ.fill('999999');
    await ouvrir.click();
    await page.getByText('Mauvais code').waitFor();
    assert.equal(await champ.inputValue(), '');
    await page.evaluate(() => window.faux.echouer('ouvrirAvecCode', 'attendre', { secondes: 2 }));
    await champ.fill('999999');
    await ouvrir.click();
    await page.getByText('Trop de mauvais codes. Attendez 2 secondes.').waitFor();
    assert.equal(await ouvrir.isDisabled(), true);
    await capture(page, '1-attente');
    await page.getByRole('button', { name: 'Ouvrir', exact: true }).waitFor();
    await champ.fill('123456');
    await ouvrir.click();
    await page.getByRole('heading', { name: 'Terminaux' }).waitFor();
  }));

test('E07-REQ-07 : code oublié, avec confirmation', () =>
  avecApp({ etat: { ...CONNECTE, verrou: FERME } }, async (page) => {
    await page.getByRole('button', { name: 'Code oublié' }).click();
    await capture(page, '1-oublie');
    await verifierTaille(page);
    await page.getByRole('dialog').getByRole('button', { name: 'Annuler' }).click();
    assert.deepEqual(await appels(page, 'toutEffacer'), []);
    await page.getByRole('button', { name: 'Code oublié' }).click();
    await page.evaluate(() => window.faux.retour());
    assert.equal(await page.getByRole('dialog').count(), 0);
    await page.getByRole('button', { name: 'Code oublié' }).click();
    await page.getByRole('button', { name: 'Tout effacer' }).click();
    await page.getByRole('heading', { name: 'Créez votre code' }).waitFor();
    assert.equal((await appels(page, 'toutEffacer')).length, 1);
  }));

test('E07-REQ-04 et 05 : verrouillée, le DOM ne contient plus rien du laptop', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    const secret = /laptop|projet|npm|rapport|Documents|mohamed/;
    const contenu = () => page.evaluate(() => document.querySelector('#racine')!.outerHTML);
    const verrouiller = async () => {
      await page.evaluate(() => window.faux.verrouiller());
      await page.getByRole('heading', { name: 'Tapez votre code' }).waitFor();
      assert.doesNotMatch((await contenu()).replaceAll('./logo.svg', ''), secret);
    };
    const ouvrir = async () => {
      await page.getByLabel('Code', { exact: true }).fill('123456');
      await page.getByRole('button', { name: 'Ouvrir', exact: true }).click();
    };

    // Terminal ouvert, avec une question affichée.
    await page.getByRole('button', { name: /^projet/ }).click();
    await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent?.includes('package.json'));
    assert.match(await contenu(), secret);
    await page.getByRole('button', { name: 'Fermer ce terminal' }).click();
    await page.getByRole('dialog').waitFor();
    await verrouiller();

    // Les événements continuent d'arriver : ils ne montrent rien.
    await page.evaluate(() => {
      window.faux.terminauxSont([{ id: '$9', nom: 'projet', dossier: '/', commande: 'npm', libre: false, attaches: 1 }]);
      window.faux.transfert({ id: 'x', sens: 'vers_telephone', nom: 'rapport.pdf', octets: 1, taille: 1, etat: 'fini' });
      window.faux.regler({ lien: 'reconnexion' });
      window.faux.regler({ lien: 'connecte' });
    });
    await page.waitForTimeout(100);
    assert.doesNotMatch((await contenu()).replaceAll('./logo.svg', ''), secret);
    await ouvrir();

    // Liste de fichiers demandée avant le verrouillage, reçue après.
    await page.evaluate(() => ((window as never as { laisser: () => void }).laisser = window.faux.retenir('lister')));
    await page.getByRole('button', { name: 'Fichiers' }).click();
    await verrouiller();
    await page.evaluate(() => (window as never as { laisser: () => void }).laisser());
    await page.waitForTimeout(100);
    assert.doesNotMatch((await contenu()).replaceAll('./logo.svg', ''), secret);
  }));

test("E07-REQ-05 et 08 : au retour dans l'app, rien n'est montré avant d'avoir relu l'état", () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    const cacher = (oui: boolean) =>
      page.evaluate((c) => {
        Object.defineProperty(document, 'hidden', { value: c, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }, oui);
    const visible = () => page.locator('#racine').isVisible();
    await page.getByRole('button', { name: /^projet/ }).waitFor();
    await cacher(true);
    assert.equal(await visible(), false);
    await page.evaluate(() => ((window as never as { laisser: () => void }).laisser = window.faux.retenir('etat')));
    await cacher(false);
    await page.waitForTimeout(50);
    assert.equal(await visible(), false);
    await page.evaluate(() => (window as never as { laisser: () => void }).laisser());
    await page.getByRole('button', { name: /^projet/ }).waitFor();
  }));

test("Le moteur ne répond pas : l'app le dit, et permet de réessayer", () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await page.evaluate(() => {
      window.faux.echouer('etat', 'interne');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.getByRole('heading', { name: "L'app n'a pas pu démarrer" }).waitFor();
    await capture(page, '1-panne');
    await page.getByRole('button', { name: 'Réessayer' }).click();
    await page.getByRole('heading', { name: 'Terminaux' }).waitFor();
  }));
