import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CodeErreur } from '../src/moteur.ts';
import { appels, avecApp, capture, CONNECTE, preparer, verifierTaille } from './outils.ts';

preparer();
const COUPE = { ...CONNECTE, lien: 'deconnecte' } as const;

test("E04-REQ-01 : à l'ouverture, l'app se connecte et affiche « Connecté » avec le nom du laptop", () =>
  avecApp({ etat: COUPE }, async (page) => {
    await page.getByRole('heading', { name: 'Connexion au laptop…' }).waitFor();
    await capture(page, '3-connexion');
    await page.evaluate(() => window.faux.regler({ lien: 'connecte' }));
    const lien = page.locator('.lien-laptop');
    await page.waitForFunction(() => document.querySelector('.lien-laptop')?.textContent === 'mohamed-laptopConnecté');
    assert.equal(await lien.isVisible(), true);
    assert.equal((await appels(page, 'connecter')).length, 1);
  }));

const ERREURS: [string, CodeErreur | null, string][] = [
  ['E04-REQ-03', 'mauvais_laptop', "Ce n'est pas votre laptop"],
  ['E04-REQ-06', 'pas_internet', "Pas d'Internet sur le téléphone"],
  ['E04-REQ-07', 'laptop_injoignable', 'Laptop injoignable'],
  ['E04-REQ-08', 'p2p_bloque', 'Connexion directe bloquée, essayez un autre réseau'],
  ['E04-REQ-10', 'rendezvous_panne', 'Service de rendez-vous en panne'],
  ['E04-REQ-16', null, 'Déconnecté'],
];
for (const [numero, erreur, texte] of ERREURS) {
  test(`${numero}, E04-REQ-11 et 17 : « ${texte} », puis « Réessayer »`, () =>
    avecApp({ etat: CONNECTE }, async (page) => {
      await page.evaluate((e) => window.faux.regler({ lien: 'deconnecte', erreur: e }), erreur);
      const alerte = page.getByRole('alert');
      await alerte.getByRole('heading', { name: texte, exact: true }).waitFor();
      assert.match((await page.locator('.lien-laptop').textContent())!, /Déconnecté$/);
      const tout = await page.locator('#racine').innerText();
      assert.doesNotMatch(tout, /hivemq|emqx|mqtt/i);
      if (erreur === 'laptop_injoignable') assert.match(tout, /en veille, éteint, sans Internet, ou arrêté/);
      await verifierTaille(page);
      await capture(page, `3-erreur-${erreur ?? 'deconnecte'}`);
      await page.getByRole('button', { name: 'Réessayer' }).click();
      await page.getByRole('heading', { name: 'Connexion au laptop…' }).waitFor();
      assert.equal((await appels(page, 'connecter')).length, 1);
    }));
}

test('E07-REQ-13 : accès retiré par le laptop, dit même si le moteur a déjà oublié le laptop', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    // Comme le moteur : l'appairage est effacé dans le même événement.
    await page.evaluate(() => window.faux.regler({ laptop: null, lien: 'deconnecte', erreur: 'acces_retire' }));
    await page.getByRole('heading', { name: 'Scannez le QR code du laptop' }).waitFor();
    assert.match((await page.getByRole('alert').textContent())!, /^Accès retiré/);
    await verifierTaille(page);
    // Un scan annulé efface ce message.
    await page.evaluate(() => window.faux.qr({ raison: 'annule' }));
    await page.getByRole('button', { name: 'Scanner le QR code' }).click();
    await page.waitForFunction(() => document.querySelector('[role=alert]')?.textContent === '');
  }));

test("E04-REQ-12 : pendant la reconnexion, la liste reste et l'état change", () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await page.getByRole('button', { name: /^projet/ }).waitFor();
    await page.evaluate(() => window.faux.regler({ lien: 'reconnexion' }));
    await page.getByText('Reconnexion…').waitFor();
    assert.equal(await page.getByRole('button', { name: /^projet/ }).isVisible(), true);
    await page.evaluate(() => window.faux.regler({ lien: 'connecte' }));
    await page.getByText('Connecté', { exact: true }).waitFor();
  }));

test('E04-REQ-18 : durée des essais, version, déconnexion', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await page.getByRole('button', { name: 'Paramètres' }).click();
    const delai = page.getByLabel('Durée des essais après une coupure');
    assert.equal(await delai.inputValue(), '5');
    await verifierTaille(page);
    await capture(page, '3-parametres');
    await delai.selectOption('10');
    await page.getByText('Durée enregistrée').waitFor();
    assert.deepEqual(await appels(page, 'reglerDelai'), [{ secondes: 600 }]);
    await page.getByText('Term Connect, version 0.0.0-essai').waitFor();
    // Refusé : l'ancienne durée revient.
    await page.evaluate(() => window.faux.echouer('reglerDelai', 'interne'));
    await delai.selectOption('30');
    await page.getByText("Erreur de l'app, réessayez").waitFor();
    assert.equal(await delai.inputValue(), '10');
    await page.getByRole('button', { name: 'Se déconnecter' }).click();
    await page.getByRole('button', { name: 'Se connecter' }).waitFor();
    assert.deepEqual(await appels(page, 'connecter'), []);
    await page.evaluate(() => window.faux.retour());
    await page.getByRole('heading', { name: 'Terminaux' }).waitFor();
  }));

test("Champs null enlevés par le pont d'Android : même résultat", () =>
  avecApp({ etat: { verrou: { codeCree: true, ouvert: true } } }, async (page) => {
    await page.evaluate(() => window.faux.regler({ laptop: undefined, erreur: undefined }));
    await page.waitForTimeout(50);
    await page.getByRole('heading', { name: 'Scannez le QR code du laptop' }).waitFor();
    await page.evaluate(() => window.faux.regler({ laptop: 'mohamed-laptop', lien: 'deconnecte' }));
    await page.getByRole('heading', { name: 'Connexion au laptop…' }).waitFor();
    await page.evaluate(() => window.faux.regler({ lien: 'deconnecte', erreur: undefined }));
    await page.getByRole('heading', { name: 'Déconnecté' }).waitFor();
  }));

test('Supprimer ce laptop, avec confirmation', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await page.getByRole('button', { name: 'Paramètres' }).click();
    await page.getByRole('button', { name: 'Supprimer ce laptop' }).click();
    const boite = page.getByRole('dialog', { name: 'Supprimer ce laptop ?' });
    assert.match((await boite.textContent())!, /mohamed-laptop, sa clé et votre code/);
    await capture(page, '3-supprimer');
    await boite.getByRole('button', { name: 'Annuler' }).click();
    assert.deepEqual(await appels(page, 'toutEffacer'), []);
    await page.getByRole('button', { name: 'Supprimer ce laptop' }).click();
    await boite.getByRole('button', { name: 'Supprimer' }).click();
    await page.getByRole('heading', { name: 'Créez votre code' }).waitFor();
  }));
