import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CodeErreur } from '../src/moteur.ts';
import { appels, avecApp, capture, preparer, verifierTaille, VERROU_OUVERT } from './outils.ts';

preparer();
const SANS_LAPTOP = { etat: { verrou: VERROU_OUVERT } };

test('E03-REQ-28 et 20 : scan, recherche, code de 4 chiffres, puis « Laptop ajouté »', () =>
  avecApp(SANS_LAPTOP, async (page) => {
    await verifierTaille(page);
    await capture(page, '2-depart');
    await page.getByRole('button', { name: 'Scanner le QR code' }).click();
    await page.getByRole('heading', { name: 'Recherche du laptop…' }).waitFor();
    assert.deepEqual(await appels(page, 'appairer'), [{ texte: 'TC1:{}' }]);
    await capture(page, '2-recherche');
    await page.evaluate(() => window.faux.appairage({ etape: 'code', code: '0427' }));
    await page.getByRole('heading', { name: 'Comparez ce code' }).waitFor();
    await page.getByText('0427').waitFor();
    await verifierTaille(page);
    await capture(page, '2-code');
    // Le nom du laptop arrive avant la fin : « Laptop ajouté » est quand même montré.
    await page.evaluate(() => window.faux.regler({ laptop: 'mohamed-laptop' }));
    await page.waitForTimeout(50);
    assert.deepEqual(await appels(page, 'connecter'), []);
    await page.evaluate(() => window.faux.appairage({ etape: 'ajoute', laptop: 'mohamed-laptop' }));
    await page.getByRole('heading', { name: 'Laptop ajouté' }).waitFor();
    await capture(page, '2-ajoute');
    await page.getByRole('button', { name: 'Continuer' }).click();
    await page.getByRole('heading', { name: 'Connexion au laptop…' }).waitFor();
    assert.equal((await appels(page, 'connecter')).length, 1);
  }));

const ERREURS: [string, CodeErreur, string, 'meme' | 'nouveau'][] = [
  ['E03-REQ-21 refusé', 'refuse', 'Refusé', 'nouveau'],
  ['E03-REQ-22 expiré', 'qr_expire', 'QR code expiré, relancez termconnect pair', 'nouveau'],
  ['E03-REQ-23 déjà utilisé', 'qr_deja_utilise', 'QR code déjà utilisé, relancez termconnect pair', 'nouveau'],
  ['E03-REQ-25 pas d’Internet', 'pas_internet', "Pas d'Internet", 'meme'],
  ['E03-REQ-29 connexion bloquée', 'p2p_bloque', 'Connexion directe bloquée, essayez un autre réseau', 'meme'],
  ['laptop injoignable', 'laptop_injoignable', 'Laptop injoignable', 'meme'],
  ['autre version', 'version', "Mettez l'app à jour", 'nouveau'],
];
for (const [nom, code, texte, suite] of ERREURS) {
  test(nom, () =>
    avecApp(SANS_LAPTOP, async (page) => {
      await page.getByRole('button', { name: 'Scanner le QR code' }).click();
      await page.getByRole('heading', { name: 'Recherche du laptop…' }).waitFor();
      await page.evaluate((c) => window.faux.appairage({ etape: 'erreur', erreur: c }), code);
      await page.getByRole('heading', { name: texte, exact: true }).waitFor();
      await verifierTaille(page);
      await capture(page, `2-erreur-${code}`);
      if (suite === 'meme') {
        // Le même QR code est réessayé, sans nouveau scan.
        await page.evaluate(() => window.faux.qr({ raison: 'panne' }));
        await page.getByRole('button', { name: 'Réessayer' }).click();
        await page.getByRole('heading', { name: 'Recherche du laptop…' }).waitFor();
        assert.equal((await appels(page, 'appairer')).length, 2);
      } else {
        await page.getByRole('button', { name: 'Scanner à nouveau' }).click();
        await page.getByRole('heading', { name: 'Recherche du laptop…' }).waitFor();
      }
    }),
  );
}

test('E03-REQ-24 : mauvais QR code', () =>
  avecApp(SANS_LAPTOP, async (page) => {
    await page.evaluate(() => window.faux.qr({ texte: 'https://example.com' }));
    await page.getByRole('button', { name: 'Scanner le QR code' }).click();
    await page.getByRole('heading', { name: "Ce n'est pas un code Term Connect" }).waitFor();
  }));

test('Scan annulé, appareil photo refusé', () =>
  avecApp(SANS_LAPTOP, async (page) => {
    await page.evaluate(() => window.faux.qr({ raison: 'annule' }));
    await page.getByRole('button', { name: 'Scanner le QR code' }).click();
    await page.waitForTimeout(100);
    assert.equal(await page.getByRole('alert').textContent(), '');
    await page.evaluate(() => window.faux.qr({ raison: 'camera' }));
    await page.getByRole('button', { name: 'Scanner le QR code' }).click();
    await page.getByText("L'app n'a pas accès à l'appareil photo").waitFor();
    await capture(page, '2-camera');
    assert.deepEqual(await appels(page, 'appairer'), []);
  }));

test("Bouton Retour : annule l'appairage, puis quitte l'écran", () =>
  avecApp(SANS_LAPTOP, async (page) => {
    await page.getByRole('button', { name: 'Scanner le QR code' }).click();
    await page.getByRole('heading', { name: 'Recherche du laptop…' }).waitFor();
    await page.evaluate(() => window.faux.retour());
    await page.getByRole('heading', { name: 'Scannez le QR code du laptop' }).waitFor();
    assert.equal((await appels(page, 'annulerAppairage')).length, 1);
    assert.deepEqual(await appels(page, 'reduire'), []);
    await page.evaluate(() => window.faux.retour());
    assert.equal((await appels(page, 'reduire')).length, 1);
  }));
