import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { creerCertificat, empreinteSdp, nettoyer, Tunnel, type Canal } from '../src/programme/tunnel.ts';

after(nettoyer);

test('tunnel avec un certificat choisi : messages dans les deux sens, fermeture vue par l’autre', async () => {
  const cert = await creerCertificat();
  let finTel = () => {};
  const telFerme = new Promise<void>((ok) => (finTel = ok));
  let a: Tunnel, b: Tunnel;
  const canaux = Promise.all([
    new Promise<Canal>((ok) => (a = new Tunnel({ canal: ok, fin: finTel, candidat: (c, m) => b.ajouter(c, m) }, undefined, []))),
    new Promise<Canal>((ok) => (b = new Tunnel({ canal: ok, fin() {}, candidat: (c, m) => a.ajouter(c, m) }, cert, []))),
  ]);
  const reponse = await b!.repondre(await a!.offrir('lien'));
  assert.equal(empreinteSdp(reponse)!.replaceAll(':', ''), cert.empreinte.toString('hex'));
  a!.accepter(reponse);
  const [ca, cb] = await canaux;
  assert.equal(cb.nom, 'lien');
  const recu = new Promise((ok) => (cb.surMessage = ok));
  ca.envoyer(Buffer.from([1, 2, 3]));
  assert.deepEqual(await recu, Buffer.from([1, 2, 3]));
  const texte = new Promise((ok) => (ca.surMessage = ok));
  cb.envoyer('dernier');
  b!.fermerDoucement();
  assert.equal(await texte, 'dernier');
  await telFerme;
  ca.envoyer('après'); // ne plante pas
});

test('empreinte : une seule, même répétée', () => {
  const ligne = (o: string, algo = 'sha-256') => `a=fingerprint:${algo} ${Array(32).fill(o).join(':')}\r\n`;
  assert.equal(empreinteSdp(`v=0\r\n${ligne('AB')}m=application\r\n${ligne('AB')}`), Array(32).fill('ab').join(':'));
  assert.equal(empreinteSdp(`v=0\r\n${ligne('AB')}m=application\r\n${ligne('CD')}`), null);
  assert.equal(empreinteSdp(`${ligne('AB')}${ligne('AB', 'sha-384')}`), null);
  assert.equal(empreinteSdp('v=0\r\n'), null);
});

test('un tunnel fermé ne donne plus les messages déjà en attente', async () => {
  let a: Tunnel, b: Tunnel;
  const canaux = Promise.all([
    new Promise<Canal>((ok) => (a = new Tunnel({ canal: ok, fin() {}, candidat: (c, m) => b.ajouter(c, m) }, undefined, []))),
    new Promise<Canal>((ok) => (b = new Tunnel({ canal: ok, fin() {}, candidat: (c, m) => a.ajouter(c, m) }, undefined, []))),
  ]);
  a!.accepter(await b!.repondre(await a!.offrir('lien')));
  const [ca, cb] = await canaux;
  let recus = 0;
  let apres = 0;
  cb.surMessage = () => {
    if (recus === 20) return void apres++;
    if (++recus < 20) return;
    const fin = performance.now() + 100; // les suivants arrivent pendant ce temps
    while (performance.now() < fin);
    b.fermer();
  };
  for (let i = 0; i < 400; i++) ca.envoyer(Buffer.alloc(1000));
  await new Promise((ok) => setTimeout(ok, 300));
  assert.equal(recus, 20);
  assert.equal(apres, 0);
  a!.fermer();
});
