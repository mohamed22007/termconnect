// Vraie page, vrai Chrome, vrais serveurs STUN : il faut Internet et Chrome installé.
import assert from 'node:assert/strict';
import { isIP } from 'node:net';
import { after, before, test } from 'node:test';
import { chromium, type Page } from 'playwright-core';
import { preview, type PreviewServer } from 'vite';

// 192.0.2.1 est réservée à la documentation : rien n'y répond jamais.
// Chrome ajoute un point final aux noms des serveurs STUN, d'où le « * ».
const bloquer = (...hotes: string[]) => [
  `--host-resolver-rules=${hotes.map((hote) => `MAP ${hote}* 192.0.2.1`).join(',')}`,
];
const CLOUDFLARE = 'stun.cloudflare.com';
const GOOGLE = 'stun.l.google.com';

let serveur: PreviewServer;
let url: string;

before(async () => {
  serveur = await preview({ preview: { port: 0, host: '127.0.0.1' } });
  url = serveur.resolvedUrls!.local[0]!;
});
after(() => serveur.close());

async function avecPage(args: string[], essai: (page: Page) => Promise<void>): Promise<void> {
  const chrome = await chromium.launch({ channel: 'chrome', args });
  try {
    const page = await chrome.newPage({ viewport: { width: 390, height: 844 } });
    const erreurs: string[] = [];
    page.on('pageerror', (erreur) => erreurs.push(erreur.message));
    await page.goto(url);
    await essai(page);
    assert.deepEqual(erreurs, []);
  } finally {
    await chrome.close();
  }
}

async function voirAdresse(page: Page): Promise<string[]> {
  const bouton = page.getByRole('button', { name: 'Voir mon adresse' });
  await bouton.click();
  await page.waitForFunction(
    () => !document.querySelector<HTMLButtonElement>('#voir')!.disabled,
    undefined,
    { timeout: 25_000 },
  );
  return page.locator('#resultat p').allTextContents();
}

function verifierAdresses(lignes: string[], serveurAttendu: string): void {
  assert.equal(lignes.at(-1), `Serveur utilisé : ${serveurAttendu}`);
  const adresses = lignes.slice(0, -1);
  assert.ok(adresses.length > 0);
  for (const ligne of adresses) {
    const [, version, ip] = /^IPv([46]) : (.+)$/.exec(ligne) ?? [];
    assert.equal(isIP(ip ?? ''), Number(version));
  }
}

test('E01-REQ-01 : adresse affichée avec IPv4 ou IPv6', () =>
  avecPage([], async (page) => verifierAdresses(await voirAdresse(page), 'Cloudflare')));

test('E01-REQ-02 : Google répond quand Cloudflare est bloqué', () =>
  avecPage(bloquer(CLOUDFLARE), async (page) => verifierAdresses(await voirAdresse(page), 'Google')));

test("E01-REQ-03 : mode avion après le chargement, l'ancienne adresse disparaît", () =>
  avecPage([], async (page) => {
    await voirAdresse(page);
    await page.context().setOffline(true);
    assert.deepEqual(await voirAdresse(page), ["Pas d'Internet"]);
  }));

test('E01-REQ-03 : réseau sans accès à Internet', () =>
  avecPage(bloquer(CLOUDFLARE, GOOGLE), async (page) => {
    await page.route('**/*sonde=*', (route) => route.abort());
    assert.deepEqual(await voirAdresse(page), ["Pas d'Internet"]);
  }));

test('E01-REQ-04 : Internet marche, aucun serveur STUN ne répond', () =>
  avecPage(bloquer(CLOUDFLARE, GOOGLE), async (page) => {
    assert.deepEqual(await voirAdresse(page), ['Adresse introuvable : STUN bloqué']);
  }));
