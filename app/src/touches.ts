/** Suites de caractères envoyées par les touches spéciales. */
export type Fleche = 'haut' | 'bas' | 'droite' | 'gauche';

const FLECHES: Record<Fleche, string> = { haut: 'A', bas: 'B', droite: 'C', gauche: 'D' };

/** `application` : mode demandé par des programmes comme vim ou less. */
export function fleche(sens: Fleche, application: boolean, ctrl: boolean): string {
  if (ctrl) return `\x1b[1;5${FLECHES[sens]}`;
  return `\x1b${application ? 'O' : '['}${FLECHES[sens]}`;
}

/** Ctrl s'applique au premier caractère : c donne Ctrl+C. Null si ce caractère n'a pas de Ctrl. */
export function avecCtrl(texte: string): string | null {
  const lettre = texte.charAt(0).toUpperCase();
  if (lettre === ' ') return '\0' + texte.slice(1);
  if (!/^[A-Z@[\\\]^_]$/.test(lettre)) return null;
  return String.fromCharCode(lettre.charCodeAt(0) & 0x1f) + texte.slice(1);
}

/** Texte collé : un caractère Échap caché pourrait lancer une commande sans l'utilisateur. */
export const collage = (texte: string): string => texte.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '');
