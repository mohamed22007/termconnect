// Recrée exemples/*.json. Valeurs fixes : ce ne sont pas de vrais secrets.
import { createCipheriv, hkdfSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const suite = (n, d = 0) => Buffer.from(Array.from({ length: n }, (_, i) => (i + d) & 255));
const secret = suite(32), b64 = (b) => Buffer.from(b).toString('base64url');
const d = (etiquette, n) => Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), etiquette, n));
const sens = Object.fromEntries(['vers-laptop', 'vers-telephone'].map((s) => [s, { cle: b64(d(`tc1/cle/${s}`, 32)), sujet: d(`tc1/sujet/${s}`, 16).toString('hex') }]));
const enveloppe = (s, message, nonce) => {
  const c = createCipheriv('aes-256-gcm', Buffer.from(sens[s].cle, 'base64url'), nonce);
  c.setAAD(Buffer.from(`tc1|${sens[s].sujet}`));
  return { sens: s, clair: message, nonce: b64(nonce), chiffre: b64(Buffer.concat([Buffer.from([1]), nonce, c.update(message, 'utf8'), c.final(), c.getAuthTag()])) };
};
const id = b64(suite(16, 100)), essai = b64(suite(16, 200));
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const json = (t, o) => ({ type: t, json: o, octets: b64(Buffer.concat([Buffer.from([t]), Buffer.from(JSON.stringify(o))])) });
const ecrire = (nom, o) => writeFileSync(new URL(`exemples/${nom}.json`, import.meta.url), JSON.stringify(o, null, 2) + '\n');
ecrire('rendezvous', { secret: b64(secret), sens, messages: [
  enveloppe('vers-laptop', JSON.stringify({ id, essai, type: 'offre', sdp: 'v=0\r\né' }), suite(12, 50)),
  enveloppe('vers-telephone', JSON.stringify({ id, essai, type: 'refus', raison: 'deja_utilise' }), suite(12, 70)),
] });
ecrire('trames', { trames: [
  json(1, { version: 1, telephone: id, lien: essai, tunnel: 2, mode: 'reprise', recu: 70000 }),
  { type: 2, position: 4294967301, donnees: b64(suite(5)), octets: b64(Buffer.concat([Buffer.from([2]), u64(4294967301), suite(5)])) },
  { type: 3, recu: 4294967306, octets: b64(Buffer.concat([Buffer.from([3]), u64(4294967306)])) },
  { type: 4, octets: b64([4]) }, { type: 5, octets: b64([5]) },
  json(6, { delai: 300 }), json(7, { raison: 'stop' }),
] });
ecrire('qr', { valide: 'TC1:' + JSON.stringify({ laptop: id, secret: b64(secret), cert: b64(suite(32, 9)), ssh: b64(suite(32, 90)), fin: 1798700000, rdv: [{ url: 'wss://exemple.test:8084/mqtt', utilisateur: 'u', motdepasse: 'p' }, { url: 'wss://broker.emqx.io:8084/mqtt' }] }),
  autres: { 'https://exemple.test': 'pas_term_connect', 'TC2:{}': 'version', 'TC1:{abime': 'pas_term_connect' } });
