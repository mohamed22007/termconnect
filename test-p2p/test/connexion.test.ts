import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  chiffrer,
  codeValide,
  creerCode,
  dechiffrer,
  deriverSecret,
  formaterCode,
} from '../src/crypto.ts';
import { Rendezvous, RendezvousImpossible, type Connecteur, type Recu } from '../src/rendezvous.ts';
import { adressesPubliques, famillePort, memeReseau, separerCandidats } from '../src/reseau.ts';
import { Session, type Etat, type Options } from '../src/session.ts';

const secret = (code: string) => deriverSecret(code, 1000); // rapide pour les tests

test('le code créé est valable, même tapé en minuscules avec des espaces', () => {
  const code = creerCode();
  assert.ok(codeValide(code));
  assert.ok(codeValide(` ${code.toLowerCase().replace('-', ' ')} `));
  assert.equal(formaterCode('abcdefghjk'), 'ABCDE-FGHJK');
  assert.equal(codeValide('ABCDE'), false);
  assert.equal(codeValide('ABCDE-FGHJ0'), false);
});

test('E01-REQ-06 : le message est illisible sans le bon code', async () => {
  const a = await secret('ABCDE-FGHJK');
  const b = await secret('ABCDE-FGHJM');
  const message = { sdp: 'a=candidate 203.0.113.7' };
  const chiffre = await chiffrer(a.cle, message);
  assert.ok(!Buffer.from(chiffre).toString('latin1').includes('203.0.113.7'));
  assert.deepEqual(await dechiffrer(a.cle, chiffre), message);
  assert.equal(await dechiffrer(b.cle, chiffre), null);
  assert.notEqual(a.sujet, b.sujet);
  assert.ok(!a.sujet.includes('ABCDE'));
  chiffre[20]! ^= 1;
  assert.equal(await dechiffrer(a.cle, chiffre), null);
});

/** Faux serveurs MQTT : `pannes` liste ceux qui ne répondent pas, pour un appareil donné. */
function reseauMqtt() {
  const abonnes = new Map<string, Set<(d: Uint8Array) => void>>();
  return (pannes: string[] = []): Connecteur =>
    async (serveur, sujet, recevoir) => {
      if (pannes.includes(serveur.nom)) throw new Error('en panne');
      const cle = `${serveur.nom}/${sujet}`;
      const groupe = abonnes.get(cle) ?? new Set();
      abonnes.set(cle, groupe.add(recevoir));
      return {
        publier: (d) => groupe.forEach((r) => r(d)),
        fermer: () => void groupe.delete(recevoir),
      };
    };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('E01-REQ-07 : HiveMQ en panne pour un seul appareil, EMQX les réunit', async () => {
  const mqtt = reseauMqtt();
  const s = await secret('ABCDE-FGHJK');
  const recus: Recu[] = [];
  const a = await Rendezvous.ouvrir(s, () => {}, { connecteur: mqtt(['HiveMQ']) });
  const b = await Rendezvous.ouvrir(s, (r) => recus.push(r), { connecteur: mqtt() });
  await pause(5);
  await a.envoyer('salut');
  await pause(20);
  assert.deepEqual(recus, [{ message: 'salut', serveur: 'EMQX' }]);
  assert.deepEqual(a.serveursActifs, ['EMQX']);
  a.fermer();
  b.fermer();
});

test('E01-REQ-09 : aucun serveur ne répond', async () => {
  const s = await secret('ABCDE-FGHJK');
  await assert.rejects(
    Rendezvous.ouvrir(s, () => {}, { connecteur: reseauMqtt()(['HiveMQ', 'EMQX']) }),
    RendezvousImpossible,
  );
});

function session(options: Partial<Options>) {
  const etats: string[] = [];
  const s = new Session({
    iceServers: [],
    surEtat: (e: Etat) => etats.push(e.nom),
    surMessage: () => {},
    enLigne: () => true,
    deriver: secret,
    ...options,
  });
  return { s, etats };
}

test('E01-REQ-08 : personne avec ce code', async () => {
  const connecteur = reseauMqtt()();
  const { s, etats } = session({
    delais: { recherche: 60, repetition: 10 },
    ouvrirRendezvous: (sec, sur) => Rendezvous.ouvrir(sec, sur, { connecteur }),
  });
  await s.demarrer('ABCDE-FGHJK');
  await pause(100);
  assert.equal(etats.at(-1), 'introuvable');
});

test("rendez-vous impossible, pas d'Internet et code incorrect sont distingués", async () => {
  const ouvrirRendezvous: Options['ouvrirRendezvous'] = async () => {
    throw new RendezvousImpossible();
  };
  const finale = async (options: Partial<Options>, code = 'ABCDE-FGHJK') => {
    const { s, etats } = session({ ouvrirRendezvous, ...options });
    await s.demarrer(code);
    return etats.at(-1);
  };
  assert.equal(await finale({ internetRepond: async () => true }), 'rendezvous-impossible');
  assert.equal(await finale({ internetRepond: async () => false }), 'pas-internet');
  assert.equal(await finale({ enLigne: () => false }), 'pas-internet');
  assert.equal(await finale({}, 'ABC'), 'code-invalide');
});

test('E01-REQ-13 : reconnaît deux appareils derrière la même box', () => {
  assert.equal(memeReseau(['203.0.113.7'], ['203.0.113.7']), true);
  assert.equal(memeReseau(['203.0.113.7'], ['198.51.100.2']), false);
  assert.equal(memeReseau(['2001:db8:1:2::7'], ['2001:db8:1:2:aaaa::1']), true);
  assert.equal(memeReseau(['2001:db8:1:2::7'], ['2001:db8:1:3::7']), false);
  assert.equal(memeReseau([], []), false);
});

test('lit seulement les adresses publiques dans la description', () => {
  const sdp = [
    'a=candidate:1 1 udp 2113937151 b1f0.local 50000 typ host generation 0',
    'a=candidate:2 1 udp 1677729535 203.0.113.7 50000 typ srflx raddr 0.0.0.0 rport 0',
    'a=candidate:3 1 udp 1677729535 2001:DB8::7 50001 typ srflx raddr :: rport 0',
  ].join('\r\n');
  assert.deepEqual(adressesPubliques(sdp), ['203.0.113.7', '2001:db8::7']);
  assert.equal(famillePort(sdp, 50000), 'IPv4');
  assert.equal(famillePort(sdp, 50001), 'IPv6');
  assert.equal(famillePort(sdp, 5000), null);
  const { sansCandidats, candidats } = separerCandidats(`v=0\r\n${sdp}\r\n`);
  assert.equal(sansCandidats, 'v=0\r\n');
  assert.equal(candidats.length, 3);
});
