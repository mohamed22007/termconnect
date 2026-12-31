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
