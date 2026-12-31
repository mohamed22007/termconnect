/** Octets et texte, vers et depuis le base64 du pont avec le moteur. */
export function versBase64(octets: Uint8Array): string {
  let binaire = '';
  // Par morceaux : trop d'arguments à la fois ferait échouer un long texte collé.
  for (let i = 0; i < octets.length; i += 8192) binaire += String.fromCharCode(...octets.subarray(i, i + 8192));
  return btoa(binaire);
}

export const texteVersBase64 = (texte: string): string => versBase64(new TextEncoder().encode(texte));

export const depuisBase64 = (base64: string): Uint8Array =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
