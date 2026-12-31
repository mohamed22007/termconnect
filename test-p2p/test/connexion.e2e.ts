// Deux vrais Chrome, vrais serveurs MQTT et STUN : il faut Internet et Chrome installé.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { preview, type PreviewServer } from 'vite';

const bloquer = (...hotes: string[]) => [
  `--host-resolver-rules=${hotes.map((hote) => `MAP ${hote}* 192.0.2.1`).join(',')}`,
];
const HIVEMQ = 'broker.hivemq.com';
const EMQX = 'broker.emqx.io';

let serveur: PreviewServer;
let url: string;

before(async () => {
  serveur = await preview({ preview: { port: 0, host: '127.0.0.1' } });
  url = serveur.resolvedUrls!.local[0]!;
});
after(() => serveur.close());

async function ouvrir(args: string[] = []): Promise<{ chrome: Browser; page: Page }> {
  const chrome = await chromium.launch({ channel: 'chrome', args });
  const page = await chrome.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(url);
  return { chrome, page };
}

async function avecDeux(
  args: [string[], string[]],
  essai: (a: Page, b: Page, fermerB: () => Promise<void>) => Promise<void>,
): Promise<void> {
  const [a, b] = await Promise.all([ouvrir(args[0]), ouvrir(args[1])]);
  try {
    await essai(a.page, b.page, () => b.chrome.close());
  } finally {
    await Promise.all([a.chrome.close(), b.chrome.close()]);
  }
}

async function creerCode(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Créer un code' }).click();
  return page.locator('#cx-code').inputValue();
}

async function echanger(page: Page, code: string): Promise<void> {
  await page.locator('#cx-code').fill(code);
  await page.getByRole('button', { name: 'Échanger' }).click();
}

const attendre = (page: Page, etat: string, timeout = 45_000) =>
  page.locator(`#cx-etat[data-etat="${etat}"]`).waitFor({ timeout });
const texte = (page: Page) => page.locator('#cx-etat').innerText();

// En parallèle : plusieurs essais attendent 30 secondes.
describe('connexion entre deux appareils', { concurrency: 3 }, () => {
  test('E01-REQ-05, 06, 10, 11, 13 : échange, connexion, message, même réseau', () =>
    avecDeux([[], []], async (a, b) => {
      // Garde la suite des états affichés : « Adresses reçues » peut passer vite.
      for (const page of [a, b]) {
        await page.evaluate(() => {
          const boite = document.querySelector<HTMLElement>('#cx-etat')!;
          const vus: string[] = ((window as unknown as { vus: string[] }).vus = []);
          new MutationObserver(() => vus.push(boite.innerText)).observe(boite, {
            subtree: true,
            childList: true,
            characterData: true,
          });
        });
      }
      const code = await creerCode(a);
      await echanger(a, code);
      await echanger(b, code.toLowerCase());
      await Promise.all([attendre(a, 'connecte'), attendre(b, 'connecte')]);
      for (const page of [a, b]) {
        const vus = await page.evaluate(() =>
          (window as unknown as { vus: string[] }).vus.join('|'),
        );
        assert.match(vus, /Adresses reçues/);
        assert.match(await texte(page), /Connecté en IPv[46]/);
        assert.match(await texte(page), /Même réseau : cet essai ne compte pas/);
        console.log('état final :', (await texte(page)).replace(/\n+/g, ' / '));
      }
      await a.getByRole('button', { name: 'Envoyer un message test' }).click();
      await a.getByText(/^Envoyé : Bonjour n° 1 \(\d+ ms\)$/).waitFor();
      await b.getByText(/^Reçu : Bonjour n° 1 \(\d+ ms\)$/).waitFor();
      const chiffre = Buffer.from((await a.locator('#cx-chiffre').textContent())!, 'base64');
      assert.ok(chiffre.length > 28);
      assert.doesNotMatch(chiffre.toString('latin1'), /candidate|bonjour|offre/);
    }));

  test('E01-REQ-07 : HiveMQ bloqué sur un seul appareil, EMQX prend le relais', () =>
    avecDeux([bloquer(HIVEMQ), []], async (a, b) => {
      const code = await creerCode(a);
      await Promise.all([echanger(a, code), echanger(b, code)]);
      await Promise.all([attendre(a, 'connecte'), attendre(b, 'connecte')]);
      assert.match(await texte(a), /EMQX/);
    }));

  test('E01-REQ-08 : codes différents', () =>
    avecDeux([[], []], async (a, b) => {
      await echanger(a, await creerCode(a));
      await echanger(b, await creerCode(b));
      await Promise.all([attendre(a, 'introuvable'), attendre(b, 'introuvable')]);
    }));

  test('E01-REQ-09 : aucun serveur de rendez-vous', async () => {
    const { chrome, page } = await ouvrir(bloquer(HIVEMQ, EMQX));
    try {
      await echanger(page, await creerCode(page));
      await attendre(page, 'rendezvous-impossible');
    } finally {
      await chrome.close();
    }
  });

  test('E01-REQ-12 : connexion directe bloquée', () =>
    avecDeux([[], []], async (a, b) => {
      // Sans serveur TURN, « relay » interdit tout chemin direct à l'appareil A.
      await a.evaluate(() => {
        const Vraie = RTCPeerConnection;
        window.RTCPeerConnection = class extends Vraie {
          constructor(config?: RTCConfiguration) {
            super({ ...config, iceTransportPolicy: 'relay' });
          }
        };
      });
      const code = await creerCode(a);
      await Promise.all([echanger(a, code), echanger(b, code)]);
      await Promise.all([attendre(a, 'bloque', 70_000), attendre(b, 'bloque', 70_000)]);
    }));

  test("E01-REQ-14 : l'autre appareil disparaît", () =>
    avecDeux([[], []], async (a, b, fermerB) => {
      const code = await creerCode(a);
      await Promise.all([echanger(a, code), echanger(b, code)]);
      await Promise.all([attendre(a, 'connecte'), attendre(b, 'connecte')]);
      await fermerB();
      await attendre(a, 'perdue', 60_000);
    }));
});
