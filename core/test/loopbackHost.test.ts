import { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { Duplex } from 'node:stream';
import type { Express, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { openDb } from '../src/db/index.js';
import { createServer } from '../src/server.js';

async function request(app: Express, host: string | undefined, method = 'GET', path = '/api/health', body = '') {
  let output = '';
  const socket = new Duplex({ read() {}, write(chunk, _encoding, callback) { output += chunk.toString(); callback(); } });
  const req = new IncomingMessage(socket as Socket);
  req.method = method;
  req.url = path;
  req.headers = { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) };
  if (host !== undefined) req.headers.host = host;
  const res = new ServerResponse(req);
  res.assignSocket(socket as Socket);
  const finished = new Promise<void>((resolve) => res.on('finish', resolve));
  req.complete = true;
  req.push(body);
  req.push(null);
  app(req as Request, res as Response, () => { res.statusCode = 404; res.end(); });
  await finished;
  return { status: res.statusCode, body: output.slice(output.indexOf('\r\n\r\n') + 4) };
}

describe('loopback Host enforcement', () => {
  it('rejects foreign hosts before parsing, routing or database access without echoing them', async () => {
    const db = openDb(':memory:');
    try {
      const app = createServer(db);
      const before = db.prepare('SELECT * FROM app_settings ORDER BY key').all();
      const prepare = vi.spyOn(db, 'prepare');
      for (const [method, path, body] of [
        ['GET', '/api/settings', ''],
        ['PATCH', '/api/settings', '{ malformed'],
        ['PATCH', '/api/settings', '{"appearance":"dark"}'],
      ]) {
        const result = await request(app, 'foreign.example', method, path, body);
        expect(result.status).toBe(403);
        expect(JSON.parse(result.body)).toEqual({ error: 'forbidden_origin', message: 'Browser origin is not trusted for this local service.' });
        expect(result.body).not.toContain('foreign.example');
      }
      expect(prepare).not.toHaveBeenCalled();
      prepare.mockRestore();
      expect(db.prepare('SELECT * FROM app_settings ORDER BY key').all()).toEqual(before);
    } finally { db.close(); }
  });

  it('accepts each loopback host with and without a valid port', async () => {
    const db = openDb(':memory:');
    try {
      const app = createServer(db);
      for (const host of ['localhost', 'LOCALHOST', '127.0.0.1', '[::1]']) {
        for (const suffix of ['', ':1', ':4317', ':65535']) {
          expect((await request(app, host + suffix)).status, host + suffix).toBe(200);
        }
      }
    } finally { db.close(); }
  });

  it('rejects missing, deceptive and malformed hosts', async () => {
    const db = openDb(':memory:');
    try {
      const app = createServer(db);
      for (const host of [undefined, '', 'localhost.evil.test', '127.0.0.1.evil.test', 'localhost@evil.test', 'evil.test@localhost', '[::1].evil.test', 'localhost.', 'localhost:0', 'localhost:65536', 'localhost:-1', 'localhost:123junk', 'localhost:', 'localhost:1:2', ' localhost', 'localhost\n', '::1']) {
        const result = await request(app, host);
        expect(result.status, String(host)).toBe(403);
      }
    } finally { db.close(); }
  });
});
