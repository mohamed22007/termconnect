import type { Outils } from './setup.ts';
import { actifs, retirer } from '../programme/telephones.ts';
import { demander, derniere } from './programme.ts';

/** Coupe l'accès d'un téléphone. Marche aussi programme arrêté ou téléphone éteint. */
export async function revoke(o: Pick<Outils, 'dire' | 'demander'>, prevenir = demander): Promise<number> {
  const liste = actifs();
  if (!liste.length) {
    o.dire('Aucun téléphone ajouté.');
    return 0;
  }
  o.dire(`Téléphones ajoutés :\n${liste.map((t, i) => `  ${i + 1}. ${t.nom}, ${derniere(t.derniere)}`).join('\n')}`);
  const lire = async (question: string) => (await o.demander(question))?.trim().toLowerCase();
  let choisi = liste[0]!;
  if (liste.length > 1) {
    const t = liste[Number(await lire('Numéro du téléphone à retirer : ')) - 1];
    if (!t) {
      o.dire("Ce numéro n'existe pas. Rien n'a été changé.");
      return 1;
    }
    choisi = t;
  }
  const r = await lire(`Retirer l'accès de ${choisi.nom} ? (oui/non) : `);
  if (r !== 'oui' && r !== 'o') {
    o.dire("Rien n'a été changé.");
    return 1;
  }
  // Un seul écrivain à la fois : le programme s'il tourne, sinon cette commande.
  const fait = await Promise.race([
    prevenir({ type: 'revoke', telephone: choisi.id }),
    new Promise<null>((ok) => setTimeout(ok, 5_000, null)),
  ]);
  if (fait?.type !== 'fait') retirer(choisi.id);
  o.dire(`L'accès de ${choisi.nom} est retiré. Pour l'ajouter de nouveau : termconnect pair`);
  return 0;
}
