import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { appels, avecApp, capture, CONNECTE, preparer, verifierTaille } from './outils.ts';

preparer();
const T = (id: string, nom: string, commande = 'bash') => ({
  id, nom, dossier: '/home/mohamed', commande, libre: commande === 'bash', attaches: 1,
});
const affiche = (page: Page, texte: string) =>
  page.waitForFunction((t) => document.querySelector('.xterm-rows')?.textContent?.includes(t), texte);
const ecrit = async (page: Page) =>
  (await appels(page, 'ecrire')).map((a) => Buffer.from((a as { donnees: string }).donnees, 'base64').toString()).join('');
async function ouvrir(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^projet/ }).click();
  await affiche(page, 'package.json');
}
const attendreEcrit = async (page: Page, attendu: string) => {
  for (let i = 0; i < 40 && (await ecrit(page)) !== attendu; i++) await page.waitForTimeout(25);
  assert.equal(await ecrit(page), attendu);
};

test('E05-REQ-02 et 03 : nom, dossier et commande, puis mise à jour sans recharger', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    const projet = page.getByRole('listitem').filter({ hasText: 'projet' });
    await projet.getByText('/home/mohamed/projets/site').waitFor();
    await projet.getByText('npm').waitFor();
    await verifierTaille(page);
    await capture(page, '4-liste');
    await page.getByRole('button', { name: /^bash/ }).focus();
    await page.evaluate((l) => window.faux.terminauxSont(l), [T('$7', 'nouveau'), T('$2', 'bash', 'htop')]);
    await page.getByRole('button', { name: /^nouveau/ }).waitFor();
    assert.equal(await projet.count(), 0);
    await page.getByRole('button', { name: /^bash.*htop/ }).waitFor();
    // La ligne gardée garde aussi le focus de TalkBack.
    assert.match(await page.evaluate(() => document.activeElement!.textContent!), /^bash/);
    assert.equal((await appels(page, 'terminaux')).length, 1);
  }));

test('E05-REQ-04 : aucun terminal', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await page.getByRole('button', { name: /^projet/ }).waitFor();
    await page.evaluate(() => window.faux.terminauxSont([]));
    await page.getByRole('heading', { name: 'Aucun terminal' }).waitFor();
    await page.getByRole('button', { name: 'Nouveau terminal' }).waitFor();
    await capture(page, '4-vide');
  }));

test('Noms hostiles ou très longs : affichés comme du texte', () =>
  avecApp({ etat: { ...CONNECTE, laptop: '<b>laptop</b>'.repeat(5) } }, async (page) => {
    await page.getByRole('button', { name: /^projet/ }).waitFor();
    const piege = '<img src=x onerror="window.pirate=1">';
    await page.evaluate((l) => window.faux.terminauxSont(l), [
      { ...T('$1', piege, `${piege}\u202etxt`), dossier: piege.repeat(4) },
    ]);
    await page.getByRole('listitem').getByText(piege, { exact: true }).waitFor();
    assert.equal(await page.locator('li img, li b, .nom b').count(), 0);
    await verifierTaille(page);
    await capture(page, '4-hostile');
    await page.evaluate((c) => window.faux.echouer('fermerTerminal', 'commande_en_cours', { commande: c }), piege);
    await page.getByRole('button', { name: /^Fermer/ }).click();
    await page.getByRole('dialog').getByText(piege).waitFor();
    assert.equal(await page.evaluate(() => (window as never as { pirate?: number }).pirate), undefined);
  }));

test('E05-REQ-11 : nouveau terminal, un seul malgré deux appuis', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await page.getByRole('button', { name: /^projet/ }).waitFor();
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => x.textContent === 'Nouveau terminal')!;
      b.click();
      b.click();
    });
    await affiche(page, 'package.json');
    assert.equal((await appels(page, 'creerTerminal')).length, 1);
    await page.getByRole('heading', { name: /^terminal-/ }).waitFor();
    await page.getByRole('button', { name: 'Retour aux terminaux' }).click();
    await page.getByRole('button', { name: /^terminal-/ }).waitFor();
    assert.equal((await appels(page, 'detacher')).length, 1);
  }));

test('E05-REQ-14 : pas connecté, rien n’est créé', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await page.evaluate(() => window.faux.regler({ lien: 'deconnecte' }));
    await page.getByRole('button', { name: 'Nouveau terminal' }).click();
    await page.getByText('Non connecté', { exact: true }).waitFor();
    await capture(page, '4-non-connecte');
    assert.deepEqual(await appels(page, 'creerTerminal'), []);
  }));

test('E05-REQ-12 et 13 : fermeture directe, ou confirmation qui nomme la commande', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await page.getByRole('button', { name: 'Fermer bash' }).click();
    await page.getByRole('button', { name: 'Fermer bash' }).waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Fermer projet' }).click();
    const boite = page.getByRole('dialog', { name: 'Fermer ce terminal ?' });
    assert.match((await boite.textContent())!, /«\s*npm\s*» est en cours/);
    await capture(page, '4-fermer');
    await boite.getByRole('button', { name: 'Annuler' }).click();
    assert.equal(await page.getByRole('button', { name: 'Fermer projet' }).count(), 1);
    await page.getByRole('button', { name: 'Fermer projet' }).click();
    await boite.getByRole('button', { name: 'Fermer' }).click();
    await page.getByRole('heading', { name: 'Aucun terminal' }).waitFor();
    assert.deepEqual((await appels(page, 'fermerTerminal')).at(-1), { id: '$1', forcer: true });
  }));

test('E05-REQ-06 et 08 : contenu actuel, frappe, touches spéciales', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await verifierTaille(page);
    await capture(page, '4-terminal');
    await page.keyboard.type('ls é');
    await page.keyboard.press('Enter');
    let attendu = 'ls é\r';
    await attendreEcrit(page, attendu);
    for (const [nom, suite] of [['Tab', '\t'], ['Échap', '\x1b'], ['Haut', '\x1b[A'], ['Bas', '\x1b[B'], ['Gauche', '\x1b[D'], ['Droite', '\x1b[C']] as const) {
      await page.getByRole('button', { name: nom, exact: true }).tap();
      attendu += suite;
    }
    await attendreEcrit(page, attendu);
    // Le focus reste dans le terminal : le clavier ne se ferme pas.
    assert.equal(await page.evaluate(() => document.activeElement!.className), 'xterm-helper-textarea');

    // Mode application, demandé par vim.
    await page.evaluate(() => window.faux.sortie('\x1b[?1h'));
    await page.waitForTimeout(50);
    await page.getByRole('button', { name: 'Haut', exact: true }).tap();
    attendu += '\x1bOA';
    await attendreEcrit(page, attendu);

    const ctrl = page.getByRole('button', { name: 'Ctrl', exact: true });
    // Ctrl, puis C sur l'écran.
    await ctrl.tap();
    assert.equal(await ctrl.getAttribute('aria-pressed'), 'true');
    await verifierTaille(page);
    await capture(page, '4-ctrl');
    await page.getByRole('button', { name: 'Ctrl C', exact: true }).tap();
    attendu += '\x03';
    assert.equal(await ctrl.getAttribute('aria-pressed'), 'false');
    // Ctrl, puis une lettre au clavier. La suivante est normale.
    await ctrl.tap();
    await page.keyboard.type('dd');
    attendu += '\x04d';
    await attendreEcrit(page, attendu);
  }));

test('Clavier Android : un mot en cours de composition est envoyé une seule fois', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    const cdp = await page.context().newCDPSession(page);
    for (const texte of ['b', 'bo', 'bon', 'bonjour']) {
      await cdp.send('Input.imeSetComposition', { text: texte, selectionStart: texte.length, selectionEnd: texte.length });
    }
    await cdp.send('Input.insertText', { text: 'bonjour' });
    await page.waitForTimeout(50);
    await cdp.send('Input.insertText', { text: ' ' });
    await attendreEcrit(page, 'bonjour ');
    // Un mot pas encore fini part avant Tab, une seule fois.
    await cdp.send('Input.imeSetComposition', { text: 'Doc', selectionStart: 3, selectionEnd: 3 });
    await page.waitForTimeout(50);
    assert.equal(await ecrit(page), 'bonjour ');
    await page.getByRole('button', { name: 'Tab', exact: true }).tap();
    await attendreEcrit(page, 'bonjour Doc\t');
    await cdp.send('Input.imeSetComposition', { text: 'x', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.insertText', { text: 'x' });
    await attendreEcrit(page, 'bonjour Doc\tx');
    // Après Ctrl, la lettre part tout de suite, même si le clavier compose.
    await page.getByRole('button', { name: 'Ctrl', exact: true }).tap();
    await cdp.send('Input.imeSetComposition', { text: 'c', selectionStart: 1, selectionEnd: 1 });
    await attendreEcrit(page, 'bonjour Doc\tx\x03');
    await page.waitForTimeout(100);
    await attendreEcrit(page, 'bonjour Doc\tx\x03');
  }));

test('La taille suit le clavier ouvert', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    const avant = (await appels(page, 'ouvrirTerminal'))[0] as { colonnes: number; lignes: number };
    assert.ok(avant.colonnes >= 40 && avant.lignes >= 25, JSON.stringify(avant));
    await page.setViewportSize({ width: 390, height: 480 });
    await page.waitForFunction(() => window.faux.appels.some((a) => a.methode === 'redimensionner'));
    const apres = (await appels(page, 'redimensionner')).at(-1) as { colonnes: number; lignes: number };
    assert.equal(apres.colonnes, avant.colonnes);
    assert.ok(apres.lignes < avant.lignes);
    await verifierTaille(page);
    await capture(page, '4-clavier');
    // Rien ne dépasse sous les touches.
    const bas = await page.locator('.touches').boundingBox();
    assert.ok(bas!.y + bas!.height <= 480);
  }));

test('E05-REQ-09 : coupure courte, le même canal continue ; coupure longue, tout est réaffiché', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await page.evaluate(() => window.faux.regler({ lien: 'reconnexion' }));
    await page.getByText('Les commandes continuent sur le laptop').waitFor();
    await capture(page, '4-reconnexion');
    await page.evaluate(() => {
      window.faux.regler({ lien: 'connecte' });
      window.faux.sortie('fini');
    });
    await affiche(page, 'fini');
    assert.equal((await appels(page, 'ouvrirTerminal')).length, 1);

    await page.evaluate(() => {
      window.faux.fermerCanal('non_connecte');
      window.faux.regler({ lien: 'deconnecte', erreur: 'laptop_injoignable' });
    });
    await page.getByText('Déconnecté. Laptop injoignable').waitFor();
    await verifierTaille(page);
    await capture(page, '4-coupe');
    await page.getByRole('button', { name: 'Réessayer' }).click();
    await page.getByText('Reconnexion…').waitFor();
    await page.evaluate(() => window.faux.regler({ lien: 'connecte' }));
    await page.waitForFunction(() => window.faux.appels.filter((a) => a.methode === 'ouvrirTerminal').length === 2);
    await affiche(page, 'package.json');
    // L'ancien contenu est remplacé, pas ajouté.
    await page.waitForFunction(() => !document.querySelector('.xterm-rows')!.textContent!.includes('fini'));
    await affiche(page, 'package.json');
    await page.keyboard.type('x');
    await attendreEcrit(page, 'x');
  }));

test('E05-REQ-10 : fermé sur le PC', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await page.evaluate(() => window.faux.fermerCanal('terminal_ferme'));
    await page.getByRole('heading', { name: 'Terminaux' }).waitFor();
    await page.getByText('Terminal fermé', { exact: true }).waitFor();
    await capture(page, '4-ferme');
  }));

test('Bouton Retour : quitte le terminal sans le fermer', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    await page.evaluate(() => window.faux.retour());
    await page.getByRole('heading', { name: 'Terminaux' }).waitFor();
    assert.equal((await appels(page, 'detacher')).length, 1);
    assert.deepEqual(await appels(page, 'fermerTerminal'), []);
  }));

test('Séquences dangereuses : ni lien, ni page, ni presse-papiers, ni réponse', () =>
  avecApp(
    { etat: CONNECTE },
    async (page) => {
      await page.evaluate(() => navigator.clipboard.writeText('à moi'));
      let ouvertures = 0;
      page.on('dialog', (d) => (ouvertures++, void d.dismiss()));
      page.context().on('page', () => ouvertures++);
      await ouvrir(page);
      await page.evaluate(() =>
        window.faux.sortie(
          '\x1b[2J\x1b[H\x1b]8;;https://example.com\x07CLIQUEZ\x1b]8;;\x07' + // lien caché
            '\x1b]52;c;cGlyYXRl\x07\x1b]52;c;?\x07' + // écrire puis lire le presse-papiers
            '\x1b]0;<img src=x>\x07' + // titre
            '\x1b[21t\x1b[14t\x1b[8;5;5t' + // lire le titre, la taille, redimensionner
            '<img src=x onerror=alert(1)>',
        ),
      );
      await affiche(page, 'CLIQUEZ');
      const lien = await page.evaluate(() => {
        const ligne = document.querySelector('.xterm-rows > div')!.getBoundingClientRect();
        return { x: ligne.left + 25, y: ligne.top + ligne.height / 2 };
      });
      await page.mouse.move(lien.x, lien.y);
      await page.waitForTimeout(100);
      await page.mouse.click(lien.x, lien.y);
      await page.waitForTimeout(100);
      assert.equal(ouvertures, 0);
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'à moi');
      assert.equal(await ecrit(page), '');
      assert.equal(await page.title(), 'Term Connect');
      assert.equal(await page.locator('.xterm img').count(), 0);
    },
    { permissions: ['clipboard-read', 'clipboard-write'] },
  ));

test('Glisser le doigt : molette pour tmux, jamais de flèches vers bash', () =>
  avecApp({ etat: CONNECTE }, async (page) => {
    await ouvrir(page);
    const cdp = await page.context().newCDPSession(page);
    const glisser = async () => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 300 }] });
      for (let y = 320; y <= 420; y += 20) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y }] });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(100);
    };
    await glisser();
    assert.equal(await ecrit(page), '');
    // tmux avec la souris active, en mode SGR : 64 est la molette vers le haut.
    await page.evaluate(() => window.faux.sortie('\x1b[?1002h\x1b[?1006h'));
    await page.waitForTimeout(50);
    await glisser();
    assert.match(await ecrit(page), /^(\x1b\[<64;\d+;\d+M)+$/);
  }));
