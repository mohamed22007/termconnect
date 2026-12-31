import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chercherAdresse, lireAdresse, type Adresse, type Reseau } from '../src/adresse.ts';

const V4: Adresse = { version: 'IPv4', ip: '203.0.113.7' };
const V6: Adresse = { version: 'IPv6', ip: '2001:db8::7' };

function reseau(options: { enLigne?: boolean; stun?: Record<string, Adresse[]>; internet?: boolean }) {
  const appels: string[] = [];
  const faux: Reseau = {
    enLigne: () => options.enLigne ?? true,
    interrogerStun: async ({ url }) => {
      appels.push(url);
      return options.stun?.[url] ?? [];
    },
    internetRepond: async () => {
      appels.push('sonde');
      return options.internet ?? false;
    },
  };
  return { faux, appels };
}

const CLOUDFLARE = 'stun:stun.cloudflare.com:3478';
const GOOGLE = 'stun:stun.l.google.com:19302';

test('lit une adresse IPv4 ou IPv6 donnée par STUN', () => {
  assert.deepEqual(lireAdresse({ type: 'srflx', address: '203.0.113.7' }), V4);
  assert.deepEqual(lireAdresse({ type: 'srflx', address: '2001:db8::7' }), V6);
  assert.deepEqual(lireAdresse({ type: 'srflx', address: '[2001:db8::7]' }), V6);
});

test('ignore les adresses qui ne viennent pas de STUN', () => {
  assert.equal(lireAdresse({ type: 'host', address: '192.168.1.20' }), null);
  assert.equal(lireAdresse({ type: 'host', address: '2001:db8::7' }), null);
  assert.equal(lireAdresse({ type: 'host', address: 'b1f0c5b2.local' }), null);
  assert.equal(lireAdresse({ type: 'srflx', address: null }), null);
});

test('Cloudflare répond : ses deux adresses sont gardées, Google ne sert pas', async () => {
  const { faux, appels } = reseau({ stun: { [CLOUDFLARE]: [V4, V6], [GOOGLE]: [V4] } });
  assert.deepEqual(await chercherAdresse(faux), {
    etat: 'trouvee',
    adresses: [V4, V6],
    serveur: 'Cloudflare',
  });
  assert.deepEqual(appels, [CLOUDFLARE]);
});

test('Cloudflare ne répond pas : Google prend le relais', async () => {
  const { faux, appels } = reseau({ stun: { [GOOGLE]: [V6] } });
  assert.deepEqual(await chercherAdresse(faux), { etat: 'trouvee', adresses: [V6], serveur: 'Google' });
  assert.deepEqual(appels, [CLOUDFLARE, GOOGLE]);
});

test("appareil hors ligne : « pas d'Internet » sans rien envoyer", async () => {
  const { faux, appels } = reseau({ enLigne: false, internet: true });
  assert.deepEqual(await chercherAdresse(faux), { etat: 'pas-internet' });
  assert.deepEqual(appels, []);
});

test('aucun STUN : la sonde sépare « STUN bloqué » et « pas d\'Internet »', async () => {
  assert.deepEqual(await chercherAdresse(reseau({ internet: true }).faux), { etat: 'stun-bloque' });
  assert.deepEqual(await chercherAdresse(reseau({ internet: false }).faux), { etat: 'pas-internet' });
});
