import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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

test('flux : un RECU plus loin que le renvoi en cours ne décale pas les octets', async () => {
  const trames: { position: number; donnees: Buffer }[] = [];
  let attente = 0;
  const canal = () =>
    ({ envoyer: (o: Buffer) => o[0] === 2 && trames.push({ position: Number(o.readBigUInt64BE(1)), donnees: o.subarray(9) }), enAttente: () => attente, surPlace() {} }) as unknown as Canal;
  const source = new Duplex({ read() {}, write: (_o, _c, ok) => ok() });
  const f = new Flux(source);
  f.brancher(canal(), 0);
  const tout = randomBytes(200_000);
  source.push(tout);
  await attendre(20);
  // Le nouveau tunnel est plein. Pendant ce temps, l'ancien a livré plus que ce que BONJOUR disait.
  attente = Infinity;
  trames.length = 0;
  const nouveau = canal();
  f.brancher(nouveau, 0);
  assert.equal(f.confirmer(100_000), true);
  attente = 0;
  nouveau.surPlace();
  assert.equal(trames[0]!.position, 100_000);
  assert.ok(Buffer.concat(trames.map((t) => t.donnees)).equals(tout.subarray(100_000)));
  f.detruire();
});

test('flux : une source bloquée ne remplit pas la mémoire', () => {
  const f = new Flux(new Duplex({ read() {}, write() {} })); // n'écrit jamais
  const morceau = Buffer.alloc(16_000);
  let position = 0;
  while (position < 20 * 1024 * 1024 && f.recevoir(position, morceau)) position += morceau.length;
  assert.ok(position > 4 * 1024 * 1024 + 64 * 1024 && position <= 8 * 1024 * 1024, String(position));
  f.detruire();
});

test('coupures au hasard pendant un gros transfert dans les deux sens : octets identiques, une seule session', async () => {
  const p = appaires();
  const avant = sessions.length;
  await p.lien.essayer();
  assert.equal(p.acces.etat()?.etat, 'connecte');
  const envoyes: Buffer[] = [];
  const taille = (l: Buffer[]) => l.reduce((n, o) => n + o.length, 0);
  // La source dure jusqu'à la dernière coupure, quelle que soit la vitesse des reconnexions.
  let couper = false;
  const source = setInterval(() => {
    if (taille(envoyes) - taille(p.recus) > 8 * 1024 * 1024) return;
    const morceau = randomBytes(64 * 1024);
    envoyes.push(morceau);
    // Un vrai réseau perd ce qui est en route : ces octets partent, mais n'arrivent pas.
    if (couper) p.lien.actif!.canal.envoyer = () => {};
    p.app.push(morceau);
    if (couper) p.lien.actif!.tunnel.fermer();
    couper = false;
  }, 30);
  for (let i = 0; i < 6; i++) {
    await jusque(() => p.lien.actif !== null);
    await attendre(300 + Math.random() * 500);
    const avantTunnels = p.lien.tunnels;
    if (i % 3 === 2) void p.lien.reprendre(); // changement sans coupure
    else {
      couper = true;
      await jusque(() => p.lien.actif === null);
    }
    await jusque(() => p.lien.tunnels > avantTunnels, 60_000);
  }
  clearInterval(source);
  await jusque(() => taille(p.recus) >= taille(envoyes), 60_000);
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  assert.equal(sha(Buffer.concat(p.recus)), sha(Buffer.concat(envoyes)));
  assert.equal(sessions.length, avant + 1);
  assert.ok(p.lien.tunnels >= 7, String(p.lien.tunnels));
  assert.ok(p.lien.flux.renvoyes > 0, 'aucun renvoi');
  assert.deepEqual(p.perdus, []);
  p.lien.arreter();
  await jusque(() => p.acces.etat() === null);
  assert.deepEqual(p.perdus, [p.ajout.telephone]);
  await jusque(() => sessions[avant]!.destroyed);
});

test('changement de réseau pendant un transfert : les RECU de l’ancien tunnel dépassent le BONJOUR du nouveau', async () => {
  const p = appaires();
  await p.lien.essayer();
  // Le nouveau tunnel est plus lent que l'ancien, comme la 4G après le Wi-Fi.
  const appels = (p.lien as unknown as { appels: Appels }).appels;
  const ouvrir = appels.ouvrir.bind(appels);
  appels.ouvrir = async (...a) => {
    const t = await ouvrir(...a);
    const envoyer = t.canal.envoyer.bind(t.canal);
    t.canal.envoyer = (m) => void (m[0] === 1 ? setTimeout(() => envoyer(m), 500) : envoyer(m));
    return t;
  };
  const envoyes: Buffer[] = [];
  const source = setInterval(() => {
    envoyes.push(randomBytes(64 * 1024));
    p.app.push(envoyes.at(-1));
  }, 20);
  await attendre(300);
  const n = sessions.length;
  for (const attendus of [2, 3]) {
    await attendre(300);
    void p.lien.reprendre();
    await jusque(() => p.lien.tunnels === attendus);
  }
  clearInterval(source);
  const total = Buffer.concat(envoyes);
  await jusque(() => p.recus.reduce((t, o) => t + o.length, 0) >= total.length);
  assert.ok(Buffer.concat(p.recus).equals(total));
  assert.equal(sessions.length, n);
  p.lien.arreter();
});

test('le plus grand tunnel gagne, même si un plus ancien parle après lui', async () => {
  const p = appaires();
  const appels = new Appels(rdvT, p.ajout.secret);
  const lien = identifiant();
  const ouvrir = async (tunnel: number) => {
    const t = { ferme: false, canal: null as unknown as Canal };
    t.canal = (await appels.ouvrir('lien', { fin: () => (t.ferme = true) })).canal;
    t.canal.envoyer(encoder({ type: 1, json: { version: 1, telephone: p.ajout.telephone, lien, tunnel, mode: tunnel === 1 ? 'nouveau' : 'reprise', recu: 0 } }));
    await attendre(200);
    return t;
  };
  const reglage = encoder({ type: 6, json: { delai: 300 } });
  const un = await ouvrir(1);
  const deux = await ouvrir(2);
  const trois = await ouvrir(3);
  trois.canal.envoyer(reglage);
  await jusque(() => un.ferme);
  deux.canal.envoyer(reglage);
  await jusque(() => deux.ferme || trois.ferme);
  assert.deepEqual([deux.ferme, trois.ferme], [true, false]);
  assert.equal(p.acces.etat()?.etat, 'connecte');
  p.acces.finir('stop');
});

test('disque plein : la date de connexion ne peut pas être écrite, la connexion marche', async () => {
  const avant = process.env.XDG_STATE_HOME;
  const fichier = join(mkdtempSync(join(tmpdir(), 'tc-')), 'fichier');
  writeFileSync(fichier, '');
  process.env.XDG_STATE_HOME = fichier; // aucune écriture possible dessous
  const p = appaires();
  await p.lien.essayer(10_000);
  assert.equal(p.acces.etat()?.etat, 'connecte');
  p.acces.finir('stop');
  assert.deepEqual(p.perdus, [p.ajout.telephone]);
  process.env.XDG_STATE_HOME = avant;
});

test('revoke pendant qu’un tunnel attend BONJOUR : SSH n’est pas ouvert', async () => {
  const p = appaires();
  let ferme = () => {};
  const fin = new Promise<void>((ok) => (ferme = ok));
  const { canal } = await new Appels(rdvT, p.ajout.secret).ouvrir('lien', { fin: () => ferme() });
  await attendre(300);
  const n = sessions.length;
  p.acces.retirer();
  canal.envoyer(encoder({ type: 1, json: { version: 1, telephone: p.ajout.telephone, lien: identifiant(), tunnel: 1, mode: 'nouveau', recu: 0 } }));
  await fin;
  await attendre(200);
  assert.equal(sessions.length, n);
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
  await attendre(200);
  const n = sessions.length;
  const c = p.nouveau();
  await c.lien.essayer();
  assert.equal(p.perdus.length, 2);
  await jusque(() => sessions.length === n + 1);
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
  await attendre(200);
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
