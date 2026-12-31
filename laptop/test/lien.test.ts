import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { after, before, test } from 'node:test';
import { setTimeout as attendre } from 'node:timers/promises';
import { Acces } from '../src/programme/acces.ts';
import { decoder, encoder, Flux } from '../src/programme/lien.ts';
import { identifiant, type Rendezvous } from '../src/programme/rendezvous.ts';
import type { Telephone } from '../src/programme/telephones.ts';
import { nettoyer, type Canal } from '../src/programme/tunnel.ts';
import { Appels, connecterRdv, LienTelephone, Refus } from './faux-telephone.ts';
import { serveurMqtt } from './serveur-mqtt.ts';

console.log = () => {}; // le journal du programme gêne la sortie des tests
process.env.XDG_STATE_HOME = mkdtempSync(join(tmpdir(), 'tc-'));
const b64 = (t: string) => Buffer.from(t, 'base64url');
const jusque = async (vrai: () => boolean, ms = 20_000) => {
  for (const fin = Date.now() + ms; !vrai(); await attendre(20)) if (Date.now() > fin) throw new Error('trop long');
};

let mqtt: Awaited<ReturnType<typeof serveurMqtt>>, rdvL: Rendezvous, rdvT: Rendezvous, ssh: Server;
/** Connexions reçues par le faux sshd, qui renvoie tout ce qu'il reçoit. */
const sessions: Socket[] = [];
before(async () => {
  mqtt = await serveurMqtt();
  [rdvL, rdvT] = await Promise.all([connecterRdv([mqtt]), connecterRdv([mqtt])]);
  ssh = createServer((s) => {
    sessions.push(s);
    s.on('error', () => {});
    s.pipe(s);
  });
  await new Promise<void>((ok) => ssh.listen(0, '127.0.0.1', ok));
});
after(async () => {
  rdvL.fermer();
  rdvT.fermer();
  ssh.close();
  await mqtt.fermer();
  nettoyer();
});

function appaires(delai?: number) {
  const secret = randomBytes(32).toString('base64url');
  const t: Telephone = { id: identifiant(), nom: 'Pixel', secret, ajoute: 0, derniere: null, revoque: null };
  const perdus: string[] = [];
  const acces = new Acces(rdvL, t, { perdu: (id) => perdus.push(id), portSsh: (ssh.address() as AddressInfo).port });
  const ajout = { telephone: t.id, secret, utilisateur: 'u', laptop: 'l', ssh: '', rdv: [mqtt] };
  const recus: Buffer[] = [];
  const nouveau = () => {
    const app = new Duplex({
      read() {},
      write(o, _c, suite) {
        recus.push(Buffer.from(o));
        suite();
      },
    });
    return { app, lien: new LienTelephone(rdvT, ajout, app, delai) };
  };
  return { acces, perdus, recus, ajout, nouveau, ...nouveau() };
}

test('trames des exemples du protocole', () => {
  const { trames } = JSON.parse(readFileSync(new URL('../../protocole/exemples/trames.json', import.meta.url), 'utf8'));
  for (const t of trames) {
    const attendue = { ...t, ...(t.donnees && { donnees: b64(t.donnees) }) };
    delete attendue.octets;
    assert.deepEqual(decoder(b64(t.octets)), attendue);
    assert.deepEqual(encoder(attendue), b64(t.octets));
  }
  for (const o of ['', 'CA', 'AgA', 'AXs', 'AW51bGw']) assert.equal(decoder(b64(o)), null);
  assert.equal(decoder(Buffer.alloc(16 * 1024 + 1, 4)), null);
});

test('flux : au plus 4 Mio non confirmés, doublons ignorés, trou refusé', async () => {
  const envoyes: Buffer[] = [];
  const canal = { envoyer: (o: Buffer) => envoyes.push(o), enAttente: () => 0, surPlace() {} } as unknown as Canal;
  let lus = 0;
  const ecrits: Buffer[] = [];
  const source = new Duplex({
    read() {
      lus++;
      setImmediate(() => this.push(Buffer.alloc(64 * 1024, lus)));
    },
    write(o, _c, ok) {
      ecrits.push(o);
      ok();
    },
  });
  const f = new Flux(source);
  f.brancher(canal, 0);
  await attendre(200);
  const donnees = () => envoyes.filter((o) => o[0] === 2);
  const total = donnees().reduce((n, o) => n + o.length - 9, 0);
  assert.ok(total <= 4 * 1024 * 1024 && total > 4 * 1024 * 1024 - 16 * 1024, String(total));
  assert.ok(donnees().every((o) => o.length <= 16 * 1024));
  assert.ok(lus <= 66, String(lus));
  assert.equal(f.confirmer(total + 1), false);
  assert.equal(f.recevoir(0, Buffer.from('abc')), true);
  assert.equal(f.recevoir(1, Buffer.from('bcde')), true);
  assert.equal(f.recevoir(0, Buffer.from('ab')), true);
  assert.equal(f.recevoir(6, Buffer.from('x')), false);
  assert.equal(Buffer.concat(ecrits).toString(), 'abcde');

  // Reprise au milieu d'un morceau : la suite repart exactement de là.
  envoyes.length = 0;
  f.debrancher();
  f.brancher(canal, 20_000);
  assert.equal(donnees()[0]!.readBigUInt64BE(1), 20_000n);
  f.detruire();
});

test('coupures au hasard pendant un gros transfert dans les deux sens : octets identiques, une seule session', async () => {
  const p = appaires();
  const avant = sessions.length;
  await p.lien.essayer();
  assert.equal(p.acces.etat()?.etat, 'connecte');
  const envoi = randomBytes(32 * 1024 * 1024);
  let pris = 0;
  // Environ 2 Mio par seconde : les coupures tombent pendant le transfert.
  let couper = false;
  const source = setInterval(() => {
    if (pris >= envoi.length) return clearInterval(source);
    // Un vrai réseau perd ce qui est en route : ces octets partent, mais n'arrivent pas.
    if (couper) p.lien.actif!.canal.envoyer = () => {};
    p.app.push(envoi.subarray(pris, (pris += 64 * 1024)));
    if (couper) p.lien.actif!.tunnel.fermer();
    couper = false;
  }, 30);
  const taille = () => p.recus.reduce((n, o) => n + o.length, 0);
  for (let i = 0; i < 7; i++) {
    await jusque(() => p.lien.actif !== null);
    await attendre(300 + Math.random() * 500);
    assert.ok(taille() < envoi.length, 'coupure trop tard');
    if (i % 4 === 3) void p.lien.reprendre(); // changement sans coupure
    else {
      couper = true;
      await jusque(() => p.lien.actif === null);
    }
  }
  await jusque(() => taille() >= envoi.length, 60_000);
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  assert.equal(sha(Buffer.concat(p.recus)), sha(envoi));
  assert.equal(sessions.length, avant + 1);
  assert.ok(p.lien.tunnels >= 7, String(p.lien.tunnels));
  assert.ok(p.lien.flux.renvoyes > 0, 'aucun renvoi');
  assert.deepEqual(p.perdus, []);
  p.lien.arreter();
  await jusque(() => p.acces.etat() === null);
  assert.deepEqual(p.perdus, [p.ajout.telephone]);
  await jusque(() => sessions[avant]!.destroyed);
});

test('délai dépassé : SSH est coupé, puis un nouveau lien marche ; l’ancien est inconnu', async () => {
  const p = appaires();
  await p.lien.essayer();
  p.lien.arreter = () => {};
  Object.assign(p.lien, { reprendre: async () => {} }); // un téléphone qui ne revient pas
  const lien = (p.acces as unknown as { lien: { delai: number } }).lien;
  await attendre(100);
  lien.delai = 1;
  p.lien.actif!.tunnel.fermer();
  await jusque(() => p.acces.etat()?.etat === 'reconnexion');
  await jusque(() => p.acces.etat() === null, 3_000);
  assert.deepEqual(p.perdus, [p.ajout.telephone]);
  await p.lien.essayer().catch(() => {});
  assert.equal(await p.lien.fini, 'lien_inconnu');
  const b = p.nouveau();
  await b.lien.essayer();
  assert.equal(p.acces.etat()?.etat, 'connecte');

  // L'app redémarre : le nouveau lien remplace l'ancien, prévenu avant la nouvelle connexion SSH.
  const n = sessions.length;
  const c = p.nouveau();
  await c.lien.essayer();
  assert.equal(p.perdus.length, 2);
  assert.equal(sessions.length, n + 1);
  await jusque(() => sessions[n - 1]!.destroyed);
  assert.equal(p.acces.etat()?.etat, 'connecte');
  c.lien.arreter();
});

test('stop, puis revoke : raisons dites au téléphone, plus aucun accès', async () => {
  const p = appaires();
  await p.lien.essayer();
  (p.acces as unknown as { lien: { delai: number } }).lien.delai = 1;
  p.acces.finir('stop');
  assert.equal(await p.lien.fini, 'stop');
  const b = p.nouveau();
  await b.lien.essayer();
  await attendre(3_500);
  assert.equal(p.acces.etat()?.etat, 'connecte'); // le délai de l'ancien lien ne touche pas le nouveau
  const session = sessions.at(-1)!;
  p.acces.retirer();
  assert.equal(await b.lien.fini, 'revoque');
  await jusque(() => session.destroyed);
  const n = sessions.length;
  await assert.rejects(p.nouveau().lien.essayer(), (e) => e instanceof Refus && e.message === 'revoque');
  assert.equal(sessions.length, n);
});

test('BONJOUR d’un autre téléphone, d’une autre version, ou absent : refusé sans ouvrir SSH', async () => {
  const p = appaires();
  const n = sessions.length;
  const bon = { version: 1, telephone: p.ajout.telephone, lien: identifiant(), tunnel: 1, mode: 'nouveau' as const, recu: 0 };
  for (const o of [
    encoder({ type: 1, json: { ...bon, telephone: identifiant() } }),
    encoder({ type: 1, json: { ...bon, version: 2 } }),
    encoder({ type: 2, position: 0, donnees: Buffer.from('x') }),
    Buffer.from([99]),
  ]) {
    let ferme = () => {};
    const fin = new Promise<void>((ok) => (ferme = ok));
    const { canal } = await new Appels(rdvT, p.ajout.secret).ouvrir('lien', { fin: () => ferme() });
    canal.envoyer(o);
    await fin;
  }
  assert.equal(sessions.length, n);
  assert.equal(p.acces.etat(), null);
});

test('sshd ferme la session : la fin arrive au téléphone après les derniers octets', async () => {
  const p = appaires();
  await p.lien.essayer();
  await jusque(() => p.acces.etat() !== null && sessions.at(-1)!.readyState === 'open');
  await attendre(100);
  const dernier = randomBytes(3 * 1024 * 1024);
  sessions.at(-1)!.end(dernier);
  assert.equal(await p.lien.fini, 'utilisateur');
  assert.deepEqual(Buffer.concat(p.recus), dernier);
});
