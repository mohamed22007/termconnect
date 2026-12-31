/**
 * Lit les lignes de l'historique envoyées par le laptop. Seules les couleurs et les styles
 * sont gardés. Tout le reste (liens, titres, presse-papiers…) est jeté, et le texte
 * n'est jamais lu comme du HTML.
 */
export interface Style {
  texte?: string;
  fond?: string;
  gras?: boolean;
  pale?: boolean;
  italique?: boolean;
  souligne?: boolean;
  barre?: boolean;
  inverse?: boolean;
  cache?: boolean;
}
export interface Morceau {
  texte: string;
  style: Style;
}

/** Les 16 couleurs par défaut de xterm.js, pour être pareil que l'écran en direct. */
const COULEURS = [
  '#2e3436', '#cc0000', '#4e9a06', '#c4a000', '#3465a4', '#75507b', '#06989a', '#d3d7cf',
  '#555753', '#ef2929', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#eeeeec',
];
const octet = (n: number | undefined) => Math.min(255, Math.max(0, n || 0));

function couleur256(n: number): string {
  if (n < 16) return COULEURS[n]!;
  if (n >= 232) return `rgb(${Array(3).fill(8 + (n - 232) * 10).join(',')})`;
  const niveau = (v: number) => (v ? 55 + v * 40 : 0);
  const c = n - 16;
  return `rgb(${niveau(Math.floor(c / 36))},${niveau(Math.floor(c / 6) % 6)},${niveau(c % 6)})`;
}

function appliquer(avant: Style, parametres: string): Style {
  let s = { ...avant };
  const codes = parametres.split(';');
  for (let i = 0; i < codes.length; i++) {
    const [n, sous] = codes[i]!.split(':').map(Number) as [number, number | undefined];
    if (n === 0) s = {};
    else if (n === 1) s.gras = true;
    else if (n === 2) s.pale = true;
    else if (n === 3) s.italique = true;
    else if (n === 4) s.souligne = sous !== 0;
    else if (n === 7) s.inverse = true;
    else if (n === 8) s.cache = true;
    else if (n === 9) s.barre = true;
    else if (n === 22) s.gras = s.pale = false;
    else if (n === 23) s.italique = false;
    else if (n === 24) s.souligne = false;
    else if (n === 27) s.inverse = false;
    else if (n === 28) s.cache = false;
    else if (n === 29) s.barre = false;
    else if (n >= 30 && n <= 37) s.texte = COULEURS[n - 30];
    else if (n === 39) s.texte = undefined;
    else if (n >= 40 && n <= 47) s.fond = COULEURS[n - 40];
    else if (n === 49) s.fond = undefined;
    else if (n >= 90 && n <= 97) s.texte = COULEURS[n - 82];
    else if (n >= 100 && n <= 107) s.fond = COULEURS[n - 92];
    else if (n === 38 || n === 48 || n === 58) {
      let c: string | undefined;
      if (codes[i + 1] === '5') {
        c = couleur256(octet(Number(codes[i + 2])));
        i += 2;
      } else if (codes[i + 1] === '2') {
        c = `rgb(${codes.slice(i + 2, i + 5).map((v) => octet(Number(v))).join(',')})`;
        i += 4;
      }
      if (c && n === 38) s.texte = c;
      if (c && n === 48) s.fond = c;
    }
  }
  return s;
}

// OSC, DCS, APC, PM et SOS avec leur contenu ; puis CSI ; puis les autres séquences ; puis les contrôles seuls.
const SEQUENCES =
  /\x1b[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\|$)|\x1b\[([0-?]*)[ -/]*([@-~])|\x1b[ -/]*[0-~]?|[\x00-\x08\x0a-\x1f\x7f-\x9f]/g;

/** Le style passe d'une ligne à la suivante : rendre celui de la fin. */
export function lireLigne(ligne: string, style: Style): { morceaux: Morceau[]; style: Style } {
  const morceaux: Morceau[] = [];
  let debut = 0;
  const ajouter = (fin: number) => {
    if (fin > debut) morceaux.push({ texte: ligne.slice(debut, fin), style });
  };
  for (const m of ligne.matchAll(SEQUENCES)) {
    ajouter(m.index);
    debut = m.index + m[0].length;
    if (m[2] === 'm' && /^[\d;:]*$/.test(m[1]!)) style = appliquer(style, m[1]!);
  }
  ajouter(ligne.length);
  return { morceaux, style };
}

/**
 * Combien de lignes sont parties du haut, si `apres` est la suite de `avant`.
 * -1 : le contenu a changé autrement, il faut tout refaire.
 */
export function decalage(avant: string[], apres: string[]): number {
  for (let k = 0; k < avant.length; k++) {
    if (avant.length - k > apres.length) continue;
    let i = k;
    while (i < avant.length && avant[i] === apres[i - k]) i++;
    if (i === avant.length) return k;
  }
  return avant.length ? -1 : 0;
}

/** Le laptop compresse l'historique : gzip, puis base64. */
export async function decompresser(octets: Uint8Array): Promise<string[]> {
  if (!octets.length) return [];
  const flux = new Blob([octets as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
  const texte = await new Response(flux).text();
  return texte ? texte.replace(/\n$/, '').split('\n') : [];
}
