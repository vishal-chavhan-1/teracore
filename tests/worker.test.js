import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

const env = {
  ASSETS: {
    async fetch(request) {
      const { pathname } = new URL(request.url);
      return new Response(`asset:${pathname}`, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    },
  },
};

test('worker: /api/health reaches the router, not the assets', async () => {
  const res = await worker.fetch(new Request('https://teracore.example/api/health'), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
});

test('worker: /api index names TeraCore', async () => {
  const res = await worker.fetch(new Request('https://teracore.example/api'), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.name, 'TeraCore API');
});

test('worker: non-API paths are served from static assets', async () => {
  const res = await worker.fetch(new Request('https://teracore.example/'), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'asset:/');
});

test('worker: bad resolve link is a JSON error, not a crash', async () => {
  const res = await worker.fetch(
    new Request('https://teracore.example/api/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'not a link' }),
    }),
    env,
  );
  assert.ok(res.status >= 400);
  const data = await res.json();
  assert.equal(data.success, false);
});

test('worker: OPTIONS preflight answers 204 with no body', async () => {
  const res = await worker.fetch(
    new Request('https://teracore.example/api/resolve', { method: 'OPTIONS' }),
    env,
  );
  assert.equal(res.status, 204);
  assert.equal(await res.text(), '');
});
