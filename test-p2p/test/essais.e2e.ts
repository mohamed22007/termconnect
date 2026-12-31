// Mode automatique et tableau, avec deux vrais Chrome et les vrais serveurs.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { preview, type PreviewServer } from 'vite';

let serveur: PreviewServer;
let url: string;
let chromes: Browser[];

before(async () => {
  serveur = await preview({ preview: { port: 0, host: '127.0.0.1' } });
  url = serveur.resolvedUrls!.local[0]!;
  chromes = await Promise.all([1, 2].map(() => chromium.launch({ channel: 'chrome' })));
});
after(async () => {
  await Promise.all(chromes.map((c) => c.close()));
  await serveur.close();
});

const attendre = (page: Page, etat: string) =>
  page.locator(`#cx-etat[data-etat="${etat}"]`).waitFor({ timeout: 40_000 });

async function deux(): Promise<{ laptop: Page; telephone: Page }> {
  const [laptop, telephone] = await Promise.all(
    chromes.map(async (c) => {
      const contexte = await c.newContext({
        viewport: { width: 390, height: 844 },
        permissions: ['clipboard-read', 'clipboard-write'],
      });
      const page = await contexte.newPage();
      await page.goto(url);
      return page;
    }),
  );
  await laptop!.click('#cx-creer');
  await telephone!.fill('#cx-code', await laptop!.inputValue('#cx-code'));
  await telephone!.selectOption('#cx-reseau', '4G/5G');
  await laptop!.click('#cx-auto');
  return { laptop: laptop!, telephone: telephone! };
}

describe('essais', { concurrency: true }, () => {
  test('E01-REQ-15, 16 : trois essais de suite sans toucher au laptop', async () => {
    const { laptop, telephone } = await deux();
    for (let n = 1; n <= 3; n++) {
      await telephone.click('#cx-echanger');
      await attendre(telephone, 'connecte');
      await telephone.locator(`#essais tbody tr:nth-child(${n})`).waitFor();
      await telephone.reload(); // le code et le tableau restent
      assert.equal(await telephone.locator('#essais tbody tr').count(), n);
      await telephone.selectOption('#cx-reseau', '4G/5G');
    }
    await laptop.locator('#essais tbody tr:nth-child(3)').waitFor();
    await telephone.click('#es-copier');
    const copie = await telephone.evaluate(() => navigator.clipboard.readText());
    assert.equal(copie.match(/Connecté \| IPv[46] \| 4G\/5G → Box Bouygues \| non/g)?.length, 3);
    assert.doesNotMatch(copie, /\d+\.\d+\.\d+\.\d+|[0-9a-f]{1,4}:[0-9a-f]{1,4}:/i);
  });

  test("téléphone rechargé au milieu de l'échange : l'essai suivant marche", async () => {
    const { telephone } = await deux();
    for (const pause of [300, 900, 1500]) {
      await telephone.click('#cx-echanger');
      await telephone.waitForTimeout(pause);
      await telephone.reload();
    }
    await telephone.click('#cx-echanger');
    await attendre(telephone, 'connecte');
  });

  test("le mode automatique s'arrête", async () => {
    const { laptop } = await deux();
    await attendre(laptop, 'recherche');
    await laptop.click('#cx-auto');
    await attendre(laptop, 'repos');
    assert.equal(await laptop.locator('#cx-echanger').isVisible(), true);
  });
});
