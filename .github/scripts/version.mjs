// Vérifie le tag et calcule le numéro de version Android.
// Usage : node version.mjs v0.2.0 tags-publies.txt   (un tag par ligne)
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const FORMAT = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const CODE_MAX = 2_100_000_000; // limite d'Android

export function versionCode(tag) {
  const morceaux = FORMAT.exec(tag);
  if (!morceaux) {
    throw new Error(`Le tag « ${tag} » n'est pas un numéro de version. Exemple attendu : v0.1.0`);
  }
  const [majeur, mineur, correctif] = morceaux.slice(1).map(Number);
  const code = majeur * 1_000_000 + mineur * 1_000 + correctif;
  if (mineur > 999 || correctif > 999 || code > CODE_MAX) {
    throw new Error(`Le numéro ${tag} est trop grand : 999 au maximum pour les deux derniers nombres.`);
  }
  if (code === 0) throw new Error('Le numéro v0.0.0 est réservé au développement.');
  return code;
}

export function verifierVersion(tag, tagsPublies) {
  const code = versionCode(tag);
  const [derniere] = tagsPublies
    .filter((t) => FORMAT.test(t))
    .sort((a, b) => versionCode(b) - versionCode(a));
  if (derniere && code <= versionCode(derniere)) {
    throw new Error(
      `Le numéro de version n'a pas augmenté : ${tag} n'est pas plus grand que ${derniere}, déjà publié. ` +
        `Créer un tag plus grand que ${derniere}.`,
    );
  }
  return { version: tag.slice(1), code, precedente: derniere ?? '' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [tag, fichier] = process.argv.slice(2);
    const publies = readFileSync(fichier, 'utf8').split('\n').filter(Boolean);
    const resultat = verifierVersion(tag, publies);
    for (const [nom, valeur] of Object.entries(resultat)) console.log(`${nom}=${valeur}`);
  } catch (erreur) {
    console.error(`::error::${erreur.message}`);
    process.exitCode = 1;
  }
}
