import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import type { Server } from 'node:http';

export interface ProbeServer {
  port: number;
  origins: { loopback: string; localhost: string };
  close: () => Promise<void>;
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

/**
 * Serves the independent probes from one port on two hostnames.
 * `127.0.0.1` and `localhost` are different origins, so an iframe pointed at the
 * other hostname is a cross-origin frame (and a site-isolation candidate).
 */
export async function startProbeServer(probesDirectory: string): Promise<ProbeServer> {
  const server: Server = createServer((request, response) => {
    const path = (request.url ?? '/').split('?')[0] ?? '/';
    const name = path === '/' ? '/surfaces.html' : path;
    if (name.includes('..')) { response.writeHead(400); response.end(); return; }
    const file = resolve(probesDirectory, '.' + name);
    void readFile(file).then(data => {
      response.writeHead(200, {
        'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'self' blob:; script-src 'self' 'unsafe-inline' blob:; worker-src 'self' blob:; frame-src http://127.0.0.1:* http://localhost:*; style-src 'self' 'unsafe-inline'"
      });
      response.end(data);
    }).catch(() => { response.writeHead(404); response.end(); });
  });
  await new Promise<void>(done => server.listen(0, '0.0.0.0', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no probe server port');
  return {
    port: address.port,
    origins: { loopback: `http://127.0.0.1:${address.port}`, localhost: `http://localhost:${address.port}` },
    close: () => new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()))
  };
}
