import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appeler, servir, type Message } from '../src/programme/api.ts';
import { creerSuivi, donnerNom, lienPerdu, nomValide, temporaireValide } from '../src/programme/suivi.ts';

const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const ID2 = 'BBBBBBBBBBBBBBBBBBBBBB';
const PHOTO = { type: 'send', chemin: '/x/photo.jpg', nom: 'photo.jpg', taille: 9, date: 1 };
const dossier = () => mkdtempSync(join(tmpdir(), 'tc-'));
const partie = (d: string, id = ID, nom = 'photo.jpg') => join(d, `.${nom}.${id}.termconnect-part`);
const pause = (ms = 60) => new Promise((ok) => setTimeout(ok, ms));

process.env.XDG_STATE_HOME = dossier();
const LISTE = join(process.env.XDG_STATE_HOME, 'termconnect', 'temporaires.json');

async function programme(telephones?: { id: string; nom: string }[]) {
  const chemin = join(dossier(), 's');
  const serveur = await servir(chemin, creerSuivi(telephones && (() => telephones)));
  const ouvrir = async (m: Message) => {
    const e = (await appeler(m, chemin))!;
    const it = e.recus[Symbol.asyncIterator]();
    return Object.assign(e, { lire: async () => (await it.next()).value as Message | undefined });
  };
  const tel = (id = 'T') => ouvrir({ type: 'suivi', telephone: id });
  return { chemin, ouvrir, tel, fin: () => serveur.close() };
}
const rien = async (e: { lire(): Promise<Message | undefined> }) => assert.equal(await Promise.race([e.lire(), pause().then(() => 'rien')]), 'rien');

test('E06-REQ-16 et 17 : send attend le téléphone, montre la progression, puis finit', async () => {
  const p = await programme();
  const s = await p.ouvrir(PHOTO);
  assert.deepEqual(await s.lire(), { type: 'attente' });
  const t = await p.tel();
  const f = (await t.lire())!;
  assert.deepEqual({ ...f, id: 0 }, { ...PHOTO, type: 'fichier', id: 0 });
  assert.match(String(f.id), /^[\w-]{22}$/);
  t.envoyer({ type: 'progression', id: f.id, octets: 5 });
  assert.deepEqual(await s.lire(), { type: 'progression', octets: 5 });
  t.envoyer({ type: 'fini', id: f.id });
  assert.deepEqual(await s.lire(), { type: 'fini' });
  assert.equal(await s.lire(), undefined);
  t.fermer();
  p.fin();
});

test('E06-REQ-20 et 21 : canal perdu, le même envoi reprend ; lien perdu, il est interrompu', async () => {
  const p = await programme();
  const t1 = await p.tel('T2');
  const s = await p.ouvrir(PHOTO);
  const f = (await t1.lire())!;
  t1.fermer();
  assert.deepEqual(await s.lire(), { type: 'attente' });
  const t2 = await p.tel('T2');
  assert.deepEqual(await t2.lire(), f);
  lienPerdu('autre');
  await rien(s);
  lienPerdu('T2');
  assert.equal(await t2.lire(), undefined);
  p.fin();
});

test('lien perdu : la commande est prévenue, sauf si l’envoi n’a pas commencé', async () => {
  const p = await programme([{ id: 'T3', nom: 'Pixel' }]);
  const attend = await p.ouvrir(PHOTO);
  assert.deepEqual(await attend.lire(), { type: 'attente' });
  lienPerdu('T3');
  const t = await p.tel('T3');
  assert.equal((await t.lire())!.type, 'fichier'); // attendait toujours
  t.fermer();
  assert.deepEqual(await attend.lire(), { type: 'attente' });
  lienPerdu('T3'); // après la fermeture du canal aussi
  assert.deepEqual(await attend.lire(), { type: 'interrompu' });
  assert.equal(await attend.lire(), undefined);
  p.fin();
});

test('Ctrl-C : le téléphone reçoit annule, même s’il était coupé', async () => {
  const p = await programme([{ id: 'T4', nom: 'Pixel' }]);
  let t = await p.tel('T4');
  const s = await p.ouvrir(PHOTO);
  const { id } = (await t.lire())!;
  s.fermer();
  assert.deepEqual(await t.lire(), { type: 'annule', id });
  t.fermer();
  await pause();
  t = await p.tel('T4');
  assert.deepEqual(await t.lire(), { type: 'annule', id });
  await rien(t);
  t.fermer();
  p.fin();
});

test('une commande tuée sans avoir lu ses messages annule aussi l’envoi', async () => {
  const p = await programme([{ id: 'T5', nom: 'Pixel' }]);
  const t = await p.tel('T5');
  const brut = createConnection(p.chemin);
  brut.pause();
  brut.write(JSON.stringify(PHOTO) + '\n');
  const { id } = (await t.lire())!;
  for (let i = 0; i < 50; i++) t.envoyer({ type: 'progression', id, octets: i });
  await pause();
  brut.destroy();
  assert.deepEqual(await t.lire(), { type: 'annule', id });
  t.fermer();
  p.fin();
});

test('plusieurs téléphones : la commande choisit ; aucun : erreur ; inconnu : refusé', async () => {
  const attendus = [{ id: 'A', nom: 'Pixel' }, { id: 'B', nom: 'Galaxy' }];
  const liste = attendus.map((t) => ({ ...t, secret: 'x' }));
  const p = await programme(liste);
  const [a, b] = [await p.tel('A'), await p.tel('B')];
  const s = await p.ouvrir(PHOTO);
  assert.deepEqual(await s.lire(), { type: 'choix', telephones: attendus });
  s.envoyer({ type: 'telephone', telephone: 'B' });
  const f = (await b.lire())!;
  await rien(a);
  b.envoyer({ type: 'echec', id: f.id, raison: 'plus_de_place' });
  assert.deepEqual(await s.lire(), { type: 'echec', raison: 'plus_de_place' });
  const inconnu = await p.tel('C');
  assert.equal((await inconnu.lire())!.raison, 'acces_retire');
  liste.length = 0;
  assert.equal((await (await p.ouvrir(PHOTO)).lire())!.raison, 'aucun_telephone');
  a.fermer();
  b.fermer();
  p.fin();
});

test('E06-REQ-11 et 14 : le fichier reçu prend son nom, sans rien remplacer', async () => {
  const p = await programme();
  const d = dossier();
  writeFileSync(join(d, 'photo.jpg'), 'ancien');
  const t = await p.tel('T6');
  t.envoyer({ type: 'temporaire', id: ID, chemin: partie(d) });
  await pause();
  assert.equal(statSync(LISTE).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(LISTE, 'utf8')), [{ id: ID, telephone: 'T6', chemin: partie(d) }]);
  writeFileSync(partie(d), 'neuf');
  t.envoyer({ type: 'temporaire', id: ID, chemin: partie(d) }); // redit après une coupure
  t.envoyer({ type: 'nommer', id: ID, nom: 'photo.jpg' });
  assert.deepEqual(await t.lire(), { type: 'nomme', id: ID, nom: 'photo (1).jpg' });
  t.envoyer({ type: 'nommer', id: ID, nom: 'photo.jpg' }); // la réponse s'était perdue
  assert.deepEqual(await t.lire(), { type: 'nomme', id: ID, nom: 'photo (1).jpg' });
  assert.deepEqual(readdirSync(d).sort(), ['photo (1).jpg', 'photo.jpg']);
  assert.equal(readFileSync(join(d, 'photo.jpg'), 'utf8'), 'ancien');
  assert.equal(readFileSync(join(d, 'photo (1).jpg'), 'utf8'), 'neuf');
  assert.deepEqual(JSON.parse(readFileSync(LISTE, 'utf8')), []);
  t.fermer();
  p.fin();
});

test('la liste ne peut plus être écrite : le fichier arrivé est annoncé une fois, sans erreur', async () => {
  const p = await programme();
  const d = dossier();
  const t = await p.tel('T11');
  t.envoyer({ type: 'temporaire', id: ID, chemin: partie(d) });
  await pause();
  writeFileSync(partie(d), 'x');
  const etat = join(LISTE, '..');
  chmodSync(etat, 0o500);
  t.envoyer({ type: 'nommer', id: ID, nom: 'photo.jpg' });
  assert.deepEqual(await t.lire(), { type: 'nomme', id: ID, nom: 'photo.jpg' });
  t.envoyer({ type: 'temporaire', id: ID2, chemin: partie(d, ID2) });
  assert.deepEqual(await t.lire(), { type: 'erreur', id: ID2, raison: 'acces_refuse' });
  chmodSync(etat, 0o700);
  t.fermer();
  p.fin();
});

test('chemins et noms refusés, et un téléphone ne touche pas aux fichiers d’un autre', async () => {
  const d = dossier();
  assert.equal(temporaireValide({ id: ID, chemin: partie(d) }), true);
  for (const chemin of [`${d}/photo.jpg`, partie(d, ID2), partie(d).slice(1), `${d}/../x/.a.${ID}.termconnect-part`, `${partie(d)}/`, partie(d, ID, '..'), partie(d, ID, '')]) {
    assert.equal(temporaireValide({ id: ID, chemin }), false, chemin);
  }
  assert.equal(temporaireValide({ id: '../../../../../../aaa', chemin: partie(d, '../../../../../../aaa') }), false);
  for (const nom of ['', '.', '..', 'a/b', '../a', 'a..b', 'a\nb', 'a\0', 'é'.repeat(128)]) assert.equal(nomValide(nom), false, nom);
  for (const nom of ['.bashrc', 'été 1.tar.gz', 'é'.repeat(127)]) assert.equal(nomValide(nom), true, nom);

  const p = await programme();
  const [t, autre] = [await p.tel('T7'), await p.tel('T8')];
  writeFileSync(partie(d), 'à moi');
  t.envoyer({ type: 'temporaire', id: ID, chemin: partie(d) });
  assert.deepEqual(await t.lire(), { type: 'erreur', id: ID, raison: 'acces_refuse' }); // existait déjà
  t.envoyer({ type: 'temporaire', id: ID2, chemin: partie(d, ID2) });
  await pause();
  writeFileSync(partie(d, ID2), 'x');
  t.envoyer({ type: 'nommer', id: ID2, nom: '../vol' });
  assert.deepEqual(await t.lire(), { type: 'erreur', id: ID2, raison: 'acces_refuse' });
  autre.envoyer({ type: 'abandon', id: ID2 });
  autre.envoyer({ type: 'nommer', id: ID2, nom: 'a' });
  assert.deepEqual(await autre.lire(), { type: 'erreur', id: ID2, raison: 'introuvable' });
  assert.equal(readdirSync(d).length, 2);
  t.envoyer({ type: 'abandon', id: ID2 });
  await pause();
  assert.deepEqual(readdirSync(d), [`.photo.jpg.${ID}.termconnect-part`]);
  t.fermer();
  autre.fermer();
  p.fin();
});

test('E06-REQ-13 : lien perdu, seuls les fichiers incomplets de ce téléphone sont effacés', async () => {
  const p = await programme();
  const d = dossier();
  const [t, autre] = [await p.tel('T9'), await p.tel('T10')];
  t.envoyer({ type: 'temporaire', id: ID, chemin: partie(d) });
  autre.envoyer({ type: 'temporaire', id: ID2, chemin: partie(d, ID2) });
  await pause();
  writeFileSync(partie(d), 'x');
  writeFileSync(partie(d, ID2), 'x');
  t.fermer();
  await pause();
  assert.equal(existsSync(partie(d)), true); // coupure courte : gardé
  lienPerdu('T9');
  assert.deepEqual(readdirSync(d), [`.photo.jpg.${ID2}.termconnect-part`]);
  autre.fermer();
  p.fin();

  // Le programme redémarre : le ménage est fait, et seulement au bon motif.
  const garder = join(d, 'important.txt');
  writeFileSync(garder, 'x');
  mkdirSync(partie(d, ID, 'dossier'));
  symlinkSync(garder, partie(d, ID, 'lien'));
  const liste = JSON.parse(readFileSync(LISTE, 'utf8'));
  assert.equal(liste.length, 1);
  const pieges = [garder, partie(d, ID, 'dossier'), partie(d, ID, 'lien')].map((chemin) => ({ id: ID, telephone: 'T9', chemin }));
  writeFileSync(LISTE, JSON.stringify([...liste, ...pieges, null]));
  creerSuivi();
  assert.deepEqual(readdirSync(d).sort(), [`.dossier.${ID}.termconnect-part`, `.lien.${ID}.termconnect-part`, 'important.txt']);
  writeFileSync(LISTE, '{abîmé');
  creerSuivi();
});

test('donnerNom ne suit pas un lien symbolique', () => {
  const d = dossier();
  writeFileSync(join(d, 'secret'), 'x');
  symlinkSync(join(d, 'secret'), partie(d));
  assert.throws(() => donnerNom(partie(d), 'photo.jpg'));
});
