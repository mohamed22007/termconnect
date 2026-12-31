import { createServer, type Server } from 'node:http';
import { createServer as createTls } from 'node:https';
import type { AddressInfo } from 'node:net';
import { Aedes } from 'aedes';
import { createWebSocketStream, WebSocketServer } from 'ws';

/** Petit serveur MQTT local pour les essais. Avec `compte`, il refuse les autres accès. */
export async function serveurMqtt(o: { hote?: string; port?: number; compte?: [string, string]; tls?: { key: string; cert: string } } = {}) {
  const aedes = await Aedes.createBroker({
    authenticate: (_c, u, p, ok) => ok(null, !o.compte || (u === o.compte[0] && p?.toString() === o.compte[1])),
    authorizeForward: (_c, p) => {
      if (p.topic.startsWith('$')) return p;
      const perdu = pertes.includes(0);
      pertes = pertes.map((n) => n - 1);
      return perdu ? null : p;
    },
  });
  /** Numéros des prochains messages à perdre, à partir de 0. */
  let pertes: number[] = [];
  const publies: { sujet: string; octets: Buffer; retain: boolean }[] = [];
  const clients: string[] = [];
  aedes.on('publish', (p, c) => c && publies.push({ sujet: p.topic, octets: p.payload as Buffer, retain: p.retain }));
  aedes.on('client', (c) => clients.push(c.id));
  const http: Server = o.tls ? createTls(o.tls) : createServer();
  const ws = new WebSocketServer({ server: http, path: '/mqtt' });
  ws.on('connection', (s, req) => aedes.handle(createWebSocketStream(s) as never, req as never));
  await new Promise<void>((ok) => http.listen(o.port ?? 0, o.hote ?? '127.0.0.1', ok));
  const port = (http.address() as AddressInfo).port;
  return {
    url: `${o.tls ? 'wss' : 'ws'}://127.0.0.1:${port}/mqtt`,
    port,
    publies,
    clients,
    perdre: (...numeros: number[]) => void (pertes = numeros),
    async fermer() {
      for (const s of ws.clients) s.terminate();
      ws.close();
      http.close();
      await new Promise<void>((ok) => aedes.close(ok));
    },
  };
}
