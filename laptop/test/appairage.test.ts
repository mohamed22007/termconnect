import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { Echange, Message } from '../src/programme/api.ts';
import { Appairage, DELAIS, nomPropre } from '../src/programme/appairage.ts';
import { Rendezvous } from '../src/programme/rendezvous.ts';
import { ajouter, cleValide, retirer, telephones } from '../src/programme/telephones.ts';
import { creerCertificat, nettoyer } from '../src/programme/tunnel.ts';
import { Appels, apparier, connecterRdv, lireQr, Refus } from './faux-telephone.ts';
import { serveurMqtt } from './serveur-mqtt.ts';

// Tout se passe dans un dossier temporaire : jamais dans le vrai ~/.ssh.
const maison = mkdtempSync(join(tmpdir(), 'tc-'));
process.env.HOME = maison;
delete process.env.XDG_STATE_HOME;
assert.equal(homedir(), maison);
const fichierCles = join(maison, '.ssh', 'authorized_keys');
const lignes = () => readFileSync(fichierCles, 'utf8').split('\n').filter((l) => l.includes('termconnect:'));

const nouvelleCle = () =>
  `ssh-ed25519 ${Buffer.concat([Buffer.from('\0\0\0\x0bssh-ed25519\0\0\0\x20', 'latin1'), randomBytes(32)]).toString('base64')}`;
const SSH = randomBytes(32);

let mqtt: Awaited<ReturnType<typeof serveurMqtt>>, rdv: Rendezvous;
before(async () => {
  mqtt = await serveurMqtt();
  rdv = await connecterRdv([mqtt]);
});
after(async () => {
  rdv.fermer();
  await mqtt.fermer();
  nettoyer();
});

/** Le laptop avec une commande « pair » simulée, qui répond `oui` à la question. */
async function pair(oui: boolean | null, delais = DELAIS) {
  const vus: Message[] = [];
  let suite!: (m: Message | null) => void;
  async function* recus() {
    for (;;) {
      const m = await new Promise<Message | null>((ok) => (suite = ok));
      if (!m) return;
      yield m;
    }
  }
  const e: Echange = {
    envoyer(m) {
      vus.push(m);
      if (m.type === 'question' && oui !== null) setTimeout(() => suite({ type: 'reponse', oui }), 50);
    },
    recus: recus(),
    fermer() {},
  };
  const a = await Appairage.creer(rdv, [{ url: mqtt.url }], e, delais, SSH);
  await new Promise((ok) => setTimeout(ok, 100));
  return { a, vus, texte: String(vus[0]!.texte), partir: () => suite(null), questions: () => vus.filter((m) => m.type === 'question').length };
}
const refus = (raison: string) => (e: unknown) => e instanceof Refus && e.message === raison;

test('oui : même code des deux côtés, accès écrit, QR sans adresse et à usage unique', async () => {
  const p = await pair(true);
  assert.deepEqual(Object.keys(lireQr(p.texte)), ['laptop', 'secret', 'cert', 'ssh', 'fin', 'rdv']);
  let code = '';
  const cle = nouvelleCle();
  const ajout = await apparier(p.texte, cle, { nom: 'Pixel\n9\x1b[31m', surCode: (c) => (code = c) });
  assert.equal(await p.a.fini, 'ajoute');
  assert.match(code, /^\d{4}$/);
  assert.deepEqual(p.vus[1], { type: 'question', nom: 'Pixel9[31m', code });
  assert.notEqual(ajout.secret, lireQr(p.texte).secret);
  const t = telephones().at(-1)!;
  assert.deepEqual([t.id, t.secret, t.nom], [ajout.telephone, ajout.secret, 'Pixel9[31m']);
  assert.equal(lignes().at(-1), `restrict,pty,from="127.0.0.1,::1" ${cle} termconnect:${t.id}`);
  assert.equal(statSync(join(maison, '.local/state/termconnect/telephones.json')).mode & 0o777, 0o600);
  assert.equal(statSync(fichierCles).mode & 0o777, 0o600);
  await assert.rejects(apparier(p.texte, nouvelleCle()), refus('deja_utilise'));
  assert.equal(p.questions(), 1);
});

test('non : aucun accès', async () => {
  const avant = lignes().length;
  const p = await pair(false);
  await assert.rejects(apparier(p.texte, nouvelleCle()), refus('non'));
  assert.equal(await p.a.fini, 'non');
  assert.equal(lignes().length, avant);
});

test('deux téléphones en même temps : un seul est accepté, une seule question', async () => {
  const p = await pair(true);
  const r = await Promise.allSettled([1, 2, 3].map(() => apparier(p.texte, nouvelleCle())));
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  for (const x of r) if (x.status === 'rejected') assert.equal(x.reason.message, 'deja_utilise');
  assert.equal(p.questions(), 1);
});

test('sans réponse : refusé après le délai, un autre téléphone est refusé pendant la question', async () => {
  const p = await pair(null, { ...DELAIS, question: 3 });
  const premier = apparier(p.texte, nouvelleCle());
  premier.catch(() => {});
  while (!p.questions()) await new Promise((ok) => setTimeout(ok, 50));
  await assert.rejects(apparier(p.texte, nouvelleCle()), refus('deja_utilise'));
  await assert.rejects(premier, refus('delai'));
  assert.equal(await p.a.fini, 'delai');
});

test('expiré, remplacé ou annulé : le code ne marche plus', async () => {
  const p = await pair(true, { ...DELAIS, code: 1 });
  assert.equal(await p.a.fini, 'expire');
  await assert.rejects(apparier(p.texte, nouvelleCle()), refus('expire'));
  const q = await pair(true);
  q.a.terminer('remplace');
  await assert.rejects(apparier(q.texte, nouvelleCle()), refus('expire'));
  const s = await pair(true);
  s.partir();
  assert.equal(await s.a.fini, 'annule');
  await assert.rejects(apparier(s.texte, nouvelleCle()), refus('expire'));
});

test('coupure avant « enregistre » : rien n’est ajouté ; le même téléphone peut réessayer', async () => {
  const avant = telephones().length;
  const certificat = await creerCertificat();
  const cle = nouvelleCle();
  const p = await pair(true, { ...DELAIS, enregistre: 2 });
  await assert.rejects(apparier(p.texte, cle, { certificat, couper: true }), refus('delai'));
  assert.equal(await p.a.fini, 'echec');
  assert.equal(telephones().length, avant);

  const q = await pair(true);
  const qr = lireQr(q.texte);
  const r = await connecterRdv(qr.rdv);
  mqtt.perdre(0, 2); // l'offre, puis la réponse à l'offre répétée
  const { canal, tunnel } = await new Appels(r, qr.secret).ouvrir('appairage', { certificat, attendu: qr.cert });
  canal.envoyer(JSON.stringify({ type: 'demande', nom: 'a', cle }));
  while (!q.questions()) await new Promise((ok) => setTimeout(ok, 50));
  tunnel.fermer();
  r.fermer();
  await apparier(q.texte, cle, { certificat });
  assert.equal(await q.a.fini, 'ajoute');
  assert.equal(q.questions(), 1);
  assert.equal(telephones().length, avant + 1);
});

test('une offre avec deux empreintes ne prend pas la place du téléphone', async () => {
  const p = await pair(null);
  const certificat = await creerCertificat();
  const vrai = apparier(p.texte, nouvelleCle(), { certificat });
  vrai.catch(() => {});
  while (!p.questions()) await new Promise((ok) => setTimeout(ok, 50));
  // Quelqu'un a photographié le QR code : il lit l'offre du vrai téléphone et recopie son empreinte.
  const autre = new Appels(rdv, lireQr(p.texte).secret);
  const ecoute = (autre as unknown as { ecoute: { envoyer(m: { sdp?: string }): void } }).ecoute;
  const envoyer = ecoute.envoyer;
  const copie = `a=fingerprint:sha-256 ${certificat.empreinte.toString('hex').match(/../g)!.join(':')}\r\n`;
  ecoute.envoyer = (m) =>
    envoyer(m.sdp ? { ...m, sdp: m.sdp.replace(/(a=fingerprint:.*\r\n)([^]*)(m=application[^]*?a=mid:.*\r\n)/, `${copie}$2$3$1`) } : m);
  await assert.rejects(autre.ouvrir('appairage', { delai: 4_000 }));
  p.partir();
  await assert.rejects(vrai, refus('non'));
});

test('mauvais certificat, mauvaise clé, canal « lien » avec un QR code : rien', async () => {
  const p = await pair(true);
  const faux = p.texte.replace(lireQr(p.texte).cert, randomBytes(32).toString('base64url'));
  await assert.rejects(apparier(faux, nouvelleCle(), { certificat: await creerCertificat() }), refus('mauvais_laptop'));
  const q = await pair(true);
  await assert.rejects(apparier(q.texte, 'ssh-rsa AAAA'), refus('non'));
  assert.equal(q.questions(), 0);
  q.partir();
  const s = await pair(true);
  const qr = lireQr(s.texte);
  let ferme = () => {};
  const fin = new Promise<void>((ok) => (ferme = ok));
  await new Appels(rdv, qr.secret).ouvrir('lien', { fin: () => ferme() });
  await fin;
  assert.equal(s.questions(), 0);
  p.partir();
  s.partir();
});

test('clés acceptées et noms nettoyés', () => {
  const cle = nouvelleCle();
  assert.equal(cleValide(cle), cle);
  for (const c of [`${cle} moi`, `${cle}\n`, `${cle}\nssh-ed25519 AAAA`, ` ${cle}`, cle.replace('AAAAC3', 'AAAAC4'), 'ssh-ed25519 AAAA', null, 3])
    assert.equal(cleValide(c), null);
  assert.equal(nomPropre('  a\u202eb\u0000 '), 'ab');
  assert.equal([...nomPropre('é'.repeat(99))].length, 40);
  assert.equal(nomPropre(''), 'Téléphone');
  assert.equal(nomPropre(4), 'Téléphone');
});

test('accès impossible à écrire : le téléphone est refusé, rien ne reste, le programme continue', async () => {
  process.env.HOME = mkdtempSync(join(tmpdir(), 'tc-'));
  writeFileSync(join(process.env.HOME, '.ssh'), ''); // un fichier à la place du dossier
  const p = await pair(true);
  await assert.rejects(apparier(p.texte, nouvelleCle(), { delai: 10_000 }), refus('non'));
  assert.equal(await p.a.fini, 'ecriture');
  assert.deepEqual(telephones(), []);
  process.env.HOME = maison;
});

test('authorized_keys : les autres lignes, les droits et un lien symbolique sont gardés', () => {
  const autre = join(mkdtempSync(join(tmpdir(), 'tc-')));
  process.env.HOME = autre;
  mkdirSync(join(autre, '.ssh'));
  const vrai = join(autre, 'cles');
  const avant = '# moi\nssh-rsa AAAA termconnect:x moi@pc\n\nssh-ed25519 BBBB sans-fin-de-ligne';
  writeFileSync(vrai, avant, { mode: 0o640 });
  symlinkSync('../cles', join(autre, '.ssh/authorized_keys'));
  ajouter({ id: 'un', nom: 'a', secret: 's' }, nouvelleCle());
  ajouter({ id: 'deux', nom: 'b', secret: 's' }, nouvelleCle());
  assert.ok(readFileSync(vrai, 'utf8').startsWith(`${avant}\nrestrict,pty,`));
  retirer('un');
  assert.match(readFileSync(vrai, 'utf8'), /termconnect:deux\n$/);
  retirer('deux');
  assert.equal(readFileSync(vrai, 'utf8'), `${avant}\n`);
  assert.equal(statSync(vrai).mode & 0o777, 0o640);
  assert.ok(lstatSync(join(autre, '.ssh/authorized_keys')).isSymbolicLink());
  assert.deepEqual(telephones().map((t) => Boolean(t.revoque)), [true, true]);
  process.env.HOME = maison;
});

test('authorized_keys : un lien symbolique cassé n’est pas remplacé', () => {
  process.env.HOME = mkdtempSync(join(tmpdir(), 'tc-'));
  mkdirSync(join(process.env.HOME, '.ssh'));
  const lien = join(process.env.HOME, '.ssh/authorized_keys');
  symlinkSync('../absent/cles', lien);
  assert.throws(() => ajouter({ id: 'un', nom: 'a', secret: 's' }, nouvelleCle()));
  assert.ok(lstatSync(lien).isSymbolicLink());
  assert.deepEqual(telephones(), []);
  retirer('un');
  process.env.HOME = maison;
});

test('authorized_keys : une ligne qui n’est pas en UTF-8 est gardée octet par octet', () => {
  process.env.HOME = mkdtempSync(join(tmpdir(), 'tc-'));
  mkdirSync(join(process.env.HOME, '.ssh'));
  const fichier = join(process.env.HOME, '.ssh/authorized_keys');
  const avant = Buffer.from('ssh-ed25519 BBBB moi@caf\xe9 \xc3\xa9\n', 'latin1');
  writeFileSync(fichier, avant);
  ajouter({ id: 'un', nom: 'a', secret: 's' }, nouvelleCle());
  assert.ok(readFileSync(fichier).subarray(0, avant.length).equals(avant));
  retirer('un');
  assert.deepEqual(readFileSync(fichier), avant);
  process.env.HOME = maison;
});
