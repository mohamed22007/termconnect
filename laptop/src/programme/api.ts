import { chmodSync, rmSync } from 'node:fs';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

/** Échanges entre les commandes et le programme : une ligne = un JSON, sur une socket privée. */
export type Message = Record<string, unknown> & { type: string };

export interface Echange {
  envoyer(m: Message): void;
  /** Messages suivants de la commande. Se termine quand elle part. */
  recus: AsyncIterable<Message>;
  fermer(): void;
}

/** Un traitement par `type` de la première ligne : etat, stop, pair, revoke, send, suivi… */
export type Traitement = (demande: Message, echange: Echange) => Promise<void>;

export function cheminSocket(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}`, 'termconnect', 'programme.sock');
}

function echange(socket: Socket): Echange {
  async function* lire() {
    for await (const ligne of createInterface({ input: socket })) {
      const m = JSON.parse(ligne) as Message;
      if (typeof m?.type === 'string') yield m;
    }
  }
  return {
    envoyer: (m) => void (socket.writable && socket.write(JSON.stringify(m) + '\n')),
    recus: lire(),
    fermer: () => socket.end(),
  };
}

export function servir(chemin: string, traitements: Record<string, Traitement>): Promise<Server> {
  rmSync(chemin, { force: true });
  const serveur = createServer((socket) => {
    socket.on('error', () => socket.destroy());
    const e = echange(socket);
    void (async () => {
      const premier = await e.recus[Symbol.asyncIterator]().next();
      if (premier.done) return;
      const t = traitements[premier.value.type];
      if (t) await t(premier.value, e);
      else e.envoyer({ type: 'erreur', raison: 'inconnu' });
    })()
      .catch(() => e.envoyer({ type: 'erreur', raison: 'interne' }))
      .finally(() => e.fermer());
  });
  return new Promise((ok, non) => {
    serveur.once('error', non);
    serveur.listen(chemin, () => {
      chmodSync(chemin, 0o600);
      ok(serveur);
    });
  });
}

/** null si le programme n'est pas lancé. */
export function appeler(demande: Message, chemin = cheminSocket()): Promise<Echange | null> {
  return new Promise((ok) => {
    const socket = createConnection(chemin);
    socket.once('error', () => ok(null));
    socket.once('connect', () => {
      const e = echange(socket);
      e.envoyer(demande);
      ok(e);
    });
  });
}
