import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as attendre } from 'node:timers/promises';
import { rendezvous } from '../src/commandes/rendezvous.ts';
import { chiffrer, dechiffrer, deriver, essayer, Rendezvous, type MessageRdv, type Sens } from '../src/programme/rendezvous.ts';
import { normaliser, PUBLIC, serveurs } from '../src/programme/serveurs.ts';
import { serveurMqtt } from './serveur-mqtt.ts';

const exemples = JSON.parse(readFileSync(new URL('../../protocole/exemples/rendezvous.json', import.meta.url), 'utf8'));
const secret = Buffer.from(exemples.secret, 'base64url');
const jusque = async (vrai: () => boolean, ms = 5_000) => {
  for (const fin = Date.now() + ms; !vrai(); await attendre(20)) if (Date.now() > fin) throw new Error('trop long');
};

test('clés, sujets et messages des exemples du protocole', () => {
  for (const sens of ['vers-laptop', 'vers-telephone'] as Sens[]) {
    const c = deriver(secret, sens);
    assert.equal(c.cle.toString('base64url'), exemples.sens[sens].cle);
    assert.equal(c.sujet, exemples.sens[sens].sujet);
  }
  for (const m of exemples.messages) {
    assert.deepEqual(dechiffrer(deriver(secret, m.sens), Buffer.from(m.chiffre, 'base64url')), JSON.parse(m.clair));
  }
});

test('un message modifié, du mauvais sens ou trop grand est ignoré', () => {
  const c = deriver(secret, 'vers-laptop');
  const m = { id: 'a', essai: 'b', type: 'offre', sdp: 'x' };
  const bon = chiffrer(c, m);
  assert.deepEqual(dechiffrer(c, bon), m);
  for (const i of [0, 5, 20, bon.length - 1]) {
    const abime = Buffer.from(bon);
    abime[i]! ^= 1;
    assert.equal(dechiffrer(c, abime), null);
  }
  assert.equal(dechiffrer(deriver(secret, 'vers-telephone'), bon), null);
  assert.equal(dechiffrer(c, chiffrer(c, { ...m, sdp: 'x'.repeat(17_000) })), null);
  assert.equal(dechiffrer(c, chiffrer(c, { ...m, sdp: 3 } as never)), null);
  assert.equal(dechiffrer(c, Buffer.alloc(0)), null);
});

test('deux serveurs : tout passe par les deux, un doublon est reçu une fois, un serveur perdu ne gêne pas', async () => {
  const [a, b] = await Promise.all([serveurMqtt(), serveurMqtt()]);
  const cle = randomBytes(32);
  const laptop = new Rendezvous([a, b]);
  const tel = new Rendezvous([a, b]);
  const recus: MessageRdv[] = [];
  laptop.ecouter(cle, 'vers-laptop', (m) => recus.push(m));
  const versLaptop = tel.ecouter(cle, 'vers-telephone', () => {});
  await jusque(() => laptop.connectes === 2 && tel.connectes === 2);
  await attendre(100);
  versLaptop.envoyer({ essai: 'e', type: 'candidat', candidat: 'c', mid: '0' });
  await jusque(() => a.publies.length === 1 && b.publies.length === 1 && recus.length > 0);
  await attendre(100);
  assert.equal(recus.length, 1);
  assert.ok(![...a.publies, ...b.publies].some((p) => p.retain || p.octets.includes('candidat')));
  await a.fermer();
  await jusque(() => tel.connectes === 1);
  versLaptop.envoyer({ essai: 'e', type: 'offre', sdp: 's' });
  await jusque(() => recus.length === 2);

  // Retour du serveur perdu : nouvelle connexion, autre identifiant, abonnement refait.
  const a2 = await serveurMqtt({ port: a.port });
  await jusque(() => laptop.connectes === 2 && tel.connectes === 2, 10_000);
  assert.ok(a2.clients.every((c) => !a.clients.includes(c)));
  await b.fermer();
  await attendre(100);
  versLaptop.envoyer({ essai: 'e', type: 'offre', sdp: 's' });
  await jusque(() => recus.length === 3);
  laptop.fermer();
  tel.fermer();
  await a2.fermer();
});

test('un serveur à plusieurs adresses qui ne se parlent pas : le laptop est sur toutes, et suit les changements', async () => {
  const a = await serveurMqtt({ hote: '127.0.0.1' });
  const b = await serveurMqtt({ hote: '127.0.0.2', port: a.port });
  const url = `ws://deux.test:${a.port}/mqtt`;
  const resoudre = (...ips: string[]) => async () => ips.map((address) => ({ address, family: 4 }));
  const cle = randomBytes(32);
  const laptop = new Rendezvous([{ url }], resoudre('127.0.0.1', '127.0.0.2'));
  let recus = 0;
  laptop.ecouter(cle, 'vers-laptop', () => recus++);
  await jusque(() => laptop.connectes === 2);
  for (const [n, ip] of ['127.0.0.1', '127.0.0.2'].entries()) {
    const tel = new Rendezvous([{ url }], resoudre(ip));
    const e = tel.ecouter(cle, 'vers-telephone', () => {});
    await jusque(() => tel.connectes === 1);
    await attendre(100);
    e.envoyer({ essai: 'e', type: 'candidat', candidat: 'c', mid: '0' });
    await jusque(() => recus === n + 1);
    tel.fermer();
  }
  laptop.fermer();

  // Sans DNS au début, puis avec : la connexion se fait seule.
  let ips: { address: string; family: number }[] = [];
  const tard = new Rendezvous([{ url }], async () => ips);
  await attendre(200);
  assert.equal(tard.connectes, 0);
  ips = [{ address: '127.0.0.1', family: 4 }];
  await jusque(() => tard.connectes === 1);
  tard.fermer();
  await a.fermer();
  await b.fermer();
});

test('adresse nue, adresse complète, adresse refusée', () => {
  for (const a of ['exemple.test', ' Exemple.test ', 'exemple.test:8883', 'mqtts://exemple.test:8883', 'wss://exemple.test:8084/mqtt', 'wss://exemple.test:8084'])
    assert.equal(normaliser(a), 'wss://exemple.test:8084/mqtt', a);
  for (const a of ['', 'exemple', 'ws://exemple.test', 'mqtt://exemple.test:1883', 'https://exemple.test', 'a b.test', 'wss://u:p@exemple.test/mqtt'])
    assert.equal(normaliser(a), null, a);
});

test('compte privé : essayé, puis gardé dans un fichier privé ; un refus n’enregistre rien', async () => {
  const s = await serveurMqtt({ compte: ['moi', 'bon'] });
  const compte = { url: s.url, utilisateur: 'moi', motdepasse: 'bon' };
  assert.equal(await essayer(compte), 'marche');
  assert.equal(await essayer({ ...compte, motdepasse: 'faux' }), 'refuse');
  await s.fermer();
  assert.equal(await essayer(compte), 'injoignable');
  assert.equal(await essayer({ ...compte, url: 'wss://nom-absent.invalid:8084/mqtt' }), 'introuvable');

  process.env.XDG_STATE_HOME = mkdtempSync(join(tmpdir(), 'tc-'));
  process.env.XDG_RUNTIME_DIR = process.env.XDG_STATE_HOME;
  const dits: string[] = [];
  const o = (reponses: string[]) => ({
    dire: (t: string) => void dits.push(t),
    demander: async () => reponses.shift() ?? null,
    demanderCache: async () => 'motsecret',
  });
  assert.deepEqual(serveurs(), [PUBLIC]);
  assert.equal(await rendezvous(o(['exemple.test', 'moi']), async () => 'refuse'), 1);
  assert.equal(await rendezvous(o(['ws://exemple.test', 'moi'])), 1);
  assert.equal(await rendezvous(o(['exemple.test'])), 1);
  assert.deepEqual(serveurs(), [PUBLIC]);
  assert.equal(await rendezvous(o(['exemple.test', 'moi']), async () => 'marche'), 0);
  assert.deepEqual(serveurs(), [{ url: 'wss://exemple.test:8084/mqtt', utilisateur: 'moi', motdepasse: 'motsecret' }, PUBLIC]);
  const fichier = join(process.env.XDG_STATE_HOME, 'termconnect', 'rendezvous.json');
  assert.equal(statSync(fichier).mode & 0o777, 0o600);
  assert.doesNotMatch(dits.join('\n'), /motsecret/);
});
