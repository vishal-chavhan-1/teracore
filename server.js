#!/usr/bin/env node
/**
 * TeraCore local server.
 *   npm start          -> http://localhost:3000
 *   PORT=8080 npm start
 *
 * Zero dependencies: node:http serves public/ and hands /api/* to the router.
 */

import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { handleNode } from './lib/adapters.js';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(here, 'public');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function serveStatic(req, res) {
  const url = new URL(req.url, 'http://localhost');
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';

  const target = normalize(join(PUBLIC, rel));
  if (!target.startsWith(PUBLIC + sep) && target !== join(PUBLIC, 'index.html')) {
    res.statusCode = 403;
    res.end('forbidden');
    return;
  }

  let file = target;
  if (!existsSync(file) || !statSync(file).isFile()) file = join(PUBLIC, 'index.html');
  if (!existsSync(file)) {
    res.statusCode = 404;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end('not found');
    return;
  }

  const stat = statSync(file);
  res.statusCode = 200;
  res.setHeader('content-type', MIME[extname(file).toLowerCase()] || 'application/octet-stream');
  res.setHeader('content-length', String(stat.size));
  res.setHeader('cache-control', file.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600');
  createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  const path = (req.url || '/').split('?')[0];
  if (path === '/api' || path.startsWith('/api/')) {
    handleNode(req, res).catch((err) => {
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ status: 500, success: false, error: { message: err.message } }));
    });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('allow', 'GET, HEAD');
    res.end('method not allowed');
    return;
  }
  serveStatic(req, res);
});

server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? 'localhost' : HOST;
  console.log('');
  console.log('  TeraCore is live');
  console.log(`  local    -> http://${shown}:${PORT}`);
  console.log(`  api      -> http://${shown}:${PORT}/api`);
  console.log(`  docs     -> http://${shown}:${PORT}/#api`);
  console.log('');
  console.log('  Ctrl+C to stop.');
  console.log('');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
  });
}
