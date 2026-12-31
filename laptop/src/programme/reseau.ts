import { createSocket } from 'node:dgram';
import { connect } from 'node:net';

const REPERES = [
  { famille: 'udp4', hote: '1.1.1.1' },
  { famille: 'udp6', hote: '2606:4700:4700::1111' },
] as const;

/**
 * Adresses de ce laptop pour sortir vers Internet, « » sans réseau. Rien n'est envoyé.
 * Les réseaux de Docker ou des machines virtuelles ne comptent pas. Ne jamais l'écrire dans un journal.
 */
export async function adresseDeSortie(): Promise<string> {
  const lues = REPERES.map(
    ({ famille, hote }) =>
      new Promise<string>((ok) => {
        const s = createSocket(famille);
        const fin = (a: string) => {
          s.close();
          ok(a);
        };
        s.once('error', () => fin(''));
        s.connect(443, hote, () => fin(s.address().address));
      }),
  );
  return (await Promise.all(lues)).filter(Boolean).join('|');
}

/** Un serveur très connu répond-il ? Sert à distinguer « pas d'Internet » d'un rendez-vous en panne. */
export function internetRepond(delai = 3_000): Promise<boolean> {
  const essais = ['1.1.1.1', '8.8.8.8', '2606:4700:4700::1111'].map(
    (host) =>
      new Promise<void>((ok, non) => {
        const s = connect({ host, port: 443, timeout: delai }, () => {
          s.destroy();
          ok();
        });
        s.once('timeout', () => s.destroy(new Error('délai')));
        s.once('error', non);
      }),
  );
  return Promise.any(essais).then(
    () => true,
    () => false,
  );
}
