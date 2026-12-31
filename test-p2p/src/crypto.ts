// Le code de test sert de secret partagé : il donne le sujet MQTT et la clé de chiffrement.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // sans 0/O ni 1/I/L
export const LONGUEUR_CODE = 10; // environ 49 bits, ralentis par PBKDF2
const ITERATIONS = 600_000;

export interface Secret {
  sujet: string;
  cle: CryptoKey;
}

export function creerCode(): string {
  let code = '';
  while (code.length < LONGUEUR_CODE) {
    const octet = crypto.getRandomValues(new Uint8Array(1))[0]!;
    // Rejet des valeurs qui favoriseraient certaines lettres.
    if (octet < 256 - (256 % ALPHABET.length)) code += ALPHABET[octet % ALPHABET.length];
  }
  return formaterCode(code);
}

export function normaliserCode(saisie: string): string {
  return saisie.toUpperCase().replace(/[\s-]/g, '');
}

export function formaterCode(code: string): string {
  const net = normaliserCode(code);
  return net.length > 5 ? `${net.slice(0, 5)}-${net.slice(5)}` : net;
}

export function codeValide(saisie: string): boolean {
  const net = normaliserCode(saisie);
  return net.length === LONGUEUR_CODE && [...net].every((c) => ALPHABET.includes(c));
}

export async function deriverSecret(code: string, iterations = ITERATIONS): Promise<Secret> {
  const base = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(normaliserCode(code)),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt: new TextEncoder().encode('termconnect/p2p-test/v1'),
        iterations,
      },
      base,
      384,
    ),
  );
  const sujet = [...bits.slice(0, 16)].map((o) => o.toString(16).padStart(2, '0')).join('');
  const cle = await crypto.subtle.importKey('raw', bits.slice(16), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
  return { sujet: `termconnect-test/${sujet}`, cle };
}

export async function chiffrer(cle: CryptoKey, message: unknown): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const clair = new TextEncoder().encode(JSON.stringify(message));
  const chiffre = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cle, clair));
  const sortie = new Uint8Array(iv.length + chiffre.length);
  sortie.set(iv);
  sortie.set(chiffre, iv.length);
  return sortie;
}

/** Rend `null` si le message est abîmé, modifié ou écrit avec un autre code. */
export async function dechiffrer(cle: CryptoKey, donnees: Uint8Array): Promise<unknown | null> {
  try {
    const copie = new Uint8Array(donnees);
    const clair = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: copie.slice(0, 12) },
      cle,
      copie.slice(12),
    );
    return JSON.parse(new TextDecoder().decode(clair));
  } catch {
    return null;
  }
}

export function enBase64(donnees: Uint8Array): string {
  return btoa(String.fromCharCode(...donnees));
}
