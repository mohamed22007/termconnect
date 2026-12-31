// La vraie page publiée, sans moteur Android derrière.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build, preview } from 'vite';

test('le faux moteur est absent de la version publiée, et rien ne reste figé sans moteur', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const outDir = mkdtempSync(join(tmpdir(), 'termconnect-dist-'));
  try {
    await build({ root, build: { outDir }, logLevel: 'error' });
    const textes = readdirSync(outDir, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.(js|html|css)$/.test(f))
      .map((f) => readFileSync(join(outDir, f), 'utf8'))
      .join('\n');
    assert.ok(textes.includes('Scannez le QR code du laptop'), 'la page contient les écrans');
    assert.doesNotMatch(textes, /fauxDepart|IMG_2042|mohamed-laptop/);
    assert.doesNotMatch(textes, /hivemq|emqx/i);

    const serveur = await preview({ root, build: { outDir }, preview: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
    const chrome = await chromium.launch({ channel: 'chrome' });
    try {
      const page = await chrome.newPage();
      await page.goto(serveur.resolvedUrls!.local[0]!);
      await page.getByRole('heading', { name: "L'app n'a pas pu démarrer" }).waitFor({ timeout: 8000 });
    } finally {
      await chrome.close();
      await serveur.close();
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
