import type { Adresse } from './adresse.ts';

export type Famille = Adresse['version'];

export function famille(adresse: string): Famille | null {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(adresse)) return 'IPv4';
  return adresse.includes(':') ? 'IPv6' : null; // un nom « .local » n'a pas de famille
}

/** Adresses publiques (candidats STUN) contenues dans une description WebRTC. */
export function adressesPubliques(sdp: string): string[] {
  const trouvees = [...sdp.matchAll(/^a=candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ srflx/gm)];
  return [...new Set(trouvees.map((t) => t[1]!.toLowerCase().replace(/^\[|\]$/g, '')))];
}

function prefixe64(adresse: string): string {
  const [debut, fin] = adresse.split('%')[0]!.split('::');
  const a = debut ? debut.split(':') : [];
  const b = fin ? fin.split(':') : [];
  const zeros = fin === undefined ? 0 : 8 - a.length - b.length;
  return [...a, ...Array<string>(Math.max(0, zeros)).fill('0'), ...b]
    .slice(0, 4)
    .map((g) => parseInt(g || '0', 16).toString(16))
    .join(':');
}

/** Même IPv4 publique, ou même réseau IPv6 (/64) : les appareils sont derrière la même box. */
export function memeReseau(locales: string[], distantes: string[]): boolean {
  return locales.some((l) =>
    distantes.some((d) => {
      const f = famille(l);
      if (!f || f !== famille(d)) return false;
      return f === 'IPv4' ? l === d : prefixe64(l) === prefixe64(d);
    }),
  );
}

/**
 * Chrome cache l'adresse des candidats locaux, mais pas leur port. Un candidat public
 * avec le même port vient de la même prise réseau, donc de la même famille.
 */
export function famillePort(sdp: string, port: number | undefined): Famille | null {
  if (port === undefined) return null;
  const ligne = new RegExp(`^a=candidate:\\S+ \\d+ \\S+ \\d+ (\\S+) ${port} typ srflx`, 'm').exec(
    sdp,
  );
  return ligne ? famille(ligne[1]!) : null;
}

export function separerCandidats(sdp: string): { sansCandidats: string; candidats: string[] } {
  const lignes = sdp.split(/\r?\n/);
  const estCandidat = (l: string) => l.startsWith('a=candidate:') || l === 'a=end-of-candidates';
  return {
    sansCandidats: lignes.filter((l) => !estCandidat(l)).join('\r\n'),
    candidats: lignes.filter((l) => l.startsWith('a=candidate:')).map((l) => l.slice(2)),
  };
}
