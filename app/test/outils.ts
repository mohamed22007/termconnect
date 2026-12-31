// Vraie page dans le vrai Chrome, en taille de téléphone, avec le faux moteur de dev/faux-moteur.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';

/** Dossier des captures d'écran, facultatif : CAPTURES=/tmp/ecrans npm run test:e2e */
const captures = process.env.CAPTURES;

let serveur: ViteDevServer;
let chrome: Browser;

export function preparer(): void {
  // Un cache par fichier de test : ils tournent en même temps.
  const cacheDir = mkdtempSync(join(tmpdir(), 'termconnect-vite-'));
  before(async () => {
    serveur = await createServer({
      root: fileURLToPath(new URL('..', import.meta.url)),
      cacheDir,
      server: { port: 0, host: '127.0.0.1', hmr: false, watch: null },
      logLevel: 'error',
    });
    await serveur.listen();
    chrome = await chromium.launch({ channel: 'chrome' });
  });
  after(async () => {
    await chrome.close();
    await serveur.close();
    rmSync(cacheDir, { recursive: true, force: true });
  });
}

export const VERROU_OUVERT = { codeCree: true, ouvert: true };
export const CONNECTE = { laptop: 'mohamed-laptop', lien: 'connecte', verrou: VERROU_OUVERT } as const;

/** Ouvre l'app. La démonstration automatique du faux moteur est arrêtée. */
export async function avecApp(
  depart: Window['fauxDepart'],
  essai: (page: Page) => Promise<void>,
  options: BrowserContextOptions = {},
): Promise<void> {
  const contexte = await chrome.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    locale: 'fr-FR',
    ...options,
  });
  try {
    const page = await contexte.newPage();
    page.setDefaultTimeout(5000);
    const erreurs: string[] = [];
    const dehors: string[] = [];
    page.on('pageerror', (e) => erreurs.push(e.message));
    page.on('console', (m) => m.type() === 'error' && erreurs.push(m.text()));
    page.on('request', (r) => {
      if (!/^(http:\/\/127\.0\.0\.1:|data:|blob:)/.test(r.url())) dehors.push(r.url());
    });
    await page.addInitScript((d) => (window.fauxDepart = d), { auto: false, ...depart });
    await page.goto(serveur.resolvedUrls!.local[0]!);
    await page.waitForSelector('h1');
    await essai(page);
    assert.deepEqual(erreurs, [], 'aucune erreur dans la page');
    assert.deepEqual(dehors, [], "rien n'est chargé depuis Internet");
  } finally {
    await contexte.close();
  }
}

export async function capture(page: Page, nom: string): Promise<void> {
  if (!captures) return;
  mkdirSync(captures, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${captures}/${nom}.png` });
}

export const appels = (page: Page, methode: string): Promise<unknown[]> =>
  page.evaluate((m) => window.faux.appels.filter((a) => a.methode === m).map((a) => a.options), methode);

/** Boutons plus petits que 48 px, texte ou bouton qui dépasse de l'écran. */
export async function verifierTaille(page: Page): Promise<void> {
  const defauts = await page.evaluate(() => {
    const liste: string[] = [];
    for (const b of document.querySelectorAll<HTMLElement>('button, select, input:not([type=checkbox])')) {
      const r = b.getBoundingClientRect();
      if (!r.width) continue;
      const nom = b.textContent || b.getAttribute('aria-label') || b.id;
      if (r.height < 48 || r.width < 48) liste.push(`${nom} : ${r.width} x ${r.height}`);
      if (r.left < 0 || r.right > innerWidth) liste.push(`${nom} dépasse`);
      if (!b.matches('select, input') && !(b.textContent || b.getAttribute('aria-label'))) liste.push('bouton sans nom');
    }
    if (document.documentElement.scrollWidth > innerWidth) liste.push('la page dépasse en largeur');
    return liste;
  });
  assert.deepEqual(defauts, []);
}
