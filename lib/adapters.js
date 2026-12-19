/**
 * Platform adapters. The router speaks a neutral shape; each host gets a thin
 * translation.
 */

import { route } from './app.js';

function originOf(headers, fallbackProto = 'http', fallbackHost = 'localhost') {
  const proto = headers['x-forwarded-proto'] || fallbackProto;
  const host = headers['x-forwarded-host'] || headers.host || fallbackHost;
  return `${String(proto).split(',')[0]}://${String(host).split(',')[0]}`;
}

export const MAX_BODY_BYTES = Number(process.env.MAX_BODY_KB || 64) * 1024;

export class BodyTooLargeError extends Error {
  constructor() {
    super('request body too large');
    this.status = 413;
  }
}

async function readBody(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return '';
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw new BodyTooLargeError();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function applyHeaders(res, headers) {
  for (const [k, v] of Object.entries(headers || {})) {
    if (v !== undefined && v !== null) res.setHeader(k, String(v));
  }
}

/** node:http / Vercel Node functions. */
export async function handleNode(req, res) {
  const url = new URL(req.url, originOf(req.headers));
  const path = url.pathname;
  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    res.statusCode = err.status || 413;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ status: 413, success: false, error: { message: err.message } }));
    return;
  }
  const ctx = {
    method: req.method,
    path,
    query: Object.fromEntries(url.searchParams),
    headers: req.headers,
    body,
    ip: req.socket?.remoteAddress,
    origin: originOf(req.headers),
  };

  let out;
  try {
    out = await route(ctx);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ status: 500, success: false, error: { message: err.message } }));
    return;
  }

  res.statusCode = out.status;
  applyHeaders(res, out.headers);

  const outBody = out.body;
  if (outBody === undefined || outBody === null) {
    res.end();
    return;
  }
  if (typeof outBody === 'string' || Buffer.isBuffer(outBody)) {
    res.end(outBody);
    return;
  }
  if (typeof outBody[Symbol.asyncIterator] === 'function') {
    try {
      for await (const chunk of outBody) res.write(chunk);
    } catch {
      /* client hung up or upstream died mid-stream: nothing left to say */
    }
    res.end();
    return;
  }
  res.end(String(outBody));
}

/** Web Request -> web Response: Netlify Functions v2 and Cloudflare Workers. */
export async function handleWeb(request, { mount = '/.netlify/functions/api' } = {}) {
  const url = new URL(request.url);
  let path = url.pathname;
  if (mount && path.startsWith(mount)) path = `/api${path.slice(mount.length)}`;

  const jsonError = (status, message) => new Response(
    JSON.stringify({ status, success: false, error: { message } }),
    { status, headers: { 'content-type': 'application/json; charset=utf-8' } },
  );

  let body = '';
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    body = await request.text();
    // TextEncoder, not Buffer: this path also runs on Cloudflare Workers.
    if (new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES) {
      return jsonError(413, 'request body too large');
    }
  }

  let out;
  try {
    out = await route({
      method: request.method,
      path,
      query: Object.fromEntries(url.searchParams),
      headers: Object.fromEntries(request.headers),
      body,
      ip: request.headers.get('cf-connecting-ip') || undefined,
      origin: url.origin,
    });
  } catch (err) {
    return jsonError(500, err.message);
  }

  const headers = new Headers();
  for (const [k, v] of Object.entries(out.headers || {})) {
    if (v !== undefined && v !== null) headers.set(k, String(v));
  }

  // 204/304 must carry a null body or the fetch spec throws (Workers included).
  if (out.status === 204 || out.status === 304 || request.method === 'HEAD') {
    return new Response(null, { status: out.status, headers });
  }

  let payload = out.body ?? '';
  if (payload && typeof payload === 'object' && typeof payload[Symbol.asyncIterator] === 'function') {
    // Hand-rolled pull stream: ReadableStream.from is Node-only, this is not.
    const iterator = payload[Symbol.asyncIterator]();
    payload = new ReadableStream({
      async pull(controller) {
        try {
          const { done, value } = await iterator.next();
          if (done) controller.close();
          else controller.enqueue(value instanceof Uint8Array ? value : new Uint8Array(value));
        } catch (err) {
          controller.error(err);
        }
      },
      async cancel() {
        try { await iterator.return?.(); } catch { /* already gone */ }
      },
    });
  }
  return new Response(payload, { status: out.status, headers });
}

/** Cloudflare Workers fetch handler for the API (see worker.js). */
export async function handleFetch(request) {
  return handleWeb(request, { mount: '' });
}
