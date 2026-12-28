import type { Server } from 'node:http';
import type { Express } from 'express';

// Tests call 127.0.0.1, so bind exactly there. A wildcard ('::') listener lets another
// socket claim the same port on 127.0.0.1, which then silently receives the test's requests.
export function listenOnLoopback(app: Express): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1');
    server.once('error', reject);
    server.once('listening', () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}
