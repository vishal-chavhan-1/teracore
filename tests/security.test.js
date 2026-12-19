/** Offline security + domain regression tests (no network). */
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseLink, KNOWN_DOMAINS } from '../lib/terabox.js';
import {
  encodeToken, decodeToken, isAllowedSegmentUrl, route, RATE_LIMIT_PER_MIN,
  encryptCookie, decryptCookie,
} from '../lib/app.js';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');

test('domains: verified mirrors parse (terasharefile regression)', () => {
  for (const host of [
    'terasharefile.com', 'terafileshare.com', 'nephobox.com',
    'teraboxapp.com', 'momerybox.com', 'tibibox.com',
  ]) {
    assert.ok(KNOWN_DOMAINS.has(host), host);
    assert.equal(parseLink(`https://${host}/s/1DEMOtoken0001`), '1DEMOtoken0001', host);
  }
});

test('token: signed roundtrip, tamper and forgery rejected', () => {
  const token = encodeToken({ s: 'DEMOtoken0001', f: '1', q: 480 });
  assert.equal(decodeToken(token).s, 'DEMOtoken0001');
  const [payload, sig] = token.split('.');
  const forged = `${b64(JSON.stringify({ s: 'evil', exp: 9999999999 }))}.${sig}`;
  assert.throws(() => decodeToken(forged), /invalid/);
  assert.throws(() => decodeToken(payload), /invalid/); // unsigned old-style
  assert.throws(() => decodeToken(`${payload}.${sig}x`), /invalid/);
});

test('segment: SSRF targets blocked, TeraBox CDN allowed', () => {
  for (const bad of [
    'https://169.254.169.254/latest/meta-data/',
    'https://localhost:3000/api/health',
    'https://127.0.0.1/admin',
    'http://www.terabox.com/seg.ts', // plain http
    'https://evil.example.com/seg.ts',
    'https://terabox.com.evil.example.com/seg.ts',
    'not a url',
  ]) {
    assert.equal(isAllowedSegmentUrl(bad), false, bad);
  }
  for (const good of [
    'https://www.terabox.com/share/streaming?x=1',
    'https://d.terabox.app/seg.ts',
    'https://data.1024terabox.com/seg.ts',
  ]) {
    assert.equal(isAllowedSegmentUrl(good), true, good);
  }
});

test('route: /api/segment refuses non-allowlisted host without fetching', async () => {
  const out = await route({
    method: 'GET', path: '/api/segment',
    query: { u: b64('https://169.254.169.254/latest/meta-data/') },
    headers: {}, origin: 'http://localhost:3000',
  });
  assert.equal(out.status, 403);
});

test('route: resolve rate limit returns 429 + Retry-After', async () => {
  const ctx = () => ({
    method: 'POST', path: '/api/resolve', query: {},
    headers: { 'x-forwarded-for': '203.0.113.99' },
    body: '{}', origin: 'http://localhost:3000',
  });
  let last;
  for (let i = 0; i <= RATE_LIMIT_PER_MIN; i += 1) last = await route(ctx());
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers['retry-after']) >= 1);
});

test('route: /api/thumbnail refuses non-allowlisted host without fetching', async () => {
  const out = await route({
    method: 'GET', path: '/api/thumbnail',
    query: { u: b64('https://evil.example.com/x.jpg') },
    headers: {}, origin: 'http://localhost:3000',
  });
  assert.equal(out.status, 403);
  assert.equal(isAllowedSegmentUrl('https://data.terabox.com/thumbnail/abc'), true);
});

test('cookie: encrypted in token, roundtrip, tamper rejected', () => {
  const blob = encryptCookie('demo-ndus-value');
  assert.ok(blob && !blob.includes('demo-ndus-value'));
  assert.equal(decryptCookie(blob), 'demo-ndus-value');
  assert.equal(decryptCookie(`${blob}x`), null);
  assert.equal(encryptCookie(null), undefined);
  assert.equal(decryptCookie(undefined), null);
});

import { normalizeNdus, TeraboxClient } from '../lib/terabox.js';
import { totalSegmentBytes, assembleSegmentStream } from '../lib/app.js';

test('cookie: paste formats normalize to bare ndus value', () => {
  assert.equal(normalizeNdus('abc123'), 'abc123');
  assert.equal(normalizeNdus('ndus=abc123'), 'abc123');
  assert.equal(normalizeNdus('browserid=x; ndus=abc123; lang=en'), 'abc123');
  assert.equal(normalizeNdus('Cookie: ndus=abc123;'), 'abc123');
  assert.equal(normalizeNdus('  "abc123" '), 'abc123');
  assert.equal(normalizeNdus(''), null);
  assert.equal(normalizeNdus(null), null);
});

test('cookie: session ndus forwarded and never overwritten by upstream', async () => {
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    seen.push(opts.headers.Cookie || '');
    return new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json', 'set-cookie': 'ndus=ANON; Path=/' },
    });
  };
  try {
    const client = new TeraboxClient({ delay: 0, retries: 1 });
    client.setNdus('ndus=MYSESSION');
    await client.request('GET', 'https://www.terabox.com/share/mediameta');
    await client.request('GET', 'https://www.terabox.com/share/streaming');
    assert.ok(seen[0].includes('ndus=MYSESSION'), seen[0]);
    assert.ok(seen[1].includes('ndus=MYSESSION'), seen[1]);
    assert.ok(!seen[1].includes('ANON'), seen[1]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('download: 300-segment playlist assembled fully, failed segment retried', async () => {
  const segments = Array.from({ length: 300 }, (_, i) =>
    `https://d.terabox.app/seg${i}.ts?len=1000`);
  assert.equal(totalSegmentBytes(segments), 300000);
  assert.equal(totalSegmentBytes([...segments, 'https://d.terabox.app/x.ts']), null);
  let flaked = false;
  const fetchOne = async (seg) => {
    if (seg.includes('seg7.ts') && !flaked) { flaked = true; return { ok: false, body: [] }; }
    return { ok: true, body: [Buffer.alloc(1000, 1)] };
  };
  let total = 0;
  for await (const chunk of assembleSegmentStream(segments, fetchOne)) total += chunk.length;
  assert.equal(total, 300000);
});
