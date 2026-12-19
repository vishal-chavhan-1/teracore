/**
 * Cloudflare Workers entry point.
 *
 * Static files in ./public are served by Workers Static Assets (the ASSETS
 * binding). Everything under /api goes to the same router the Node, Vercel
 * and Netlify adapters use — see lib/adapters.js.
 *
 * Secrets (TOKEN_SECRET, optional NDUS) are Worker secrets:
 *   npx wrangler secret put TOKEN_SECRET
 * With nodejs_compat they also appear in process.env, which is what lib/
 * reads, so no host-specific config code is needed.
 */

import { handleWeb } from './lib/adapters.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return handleWeb(request, { mount: '' });
    }

    if (env?.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('static assets binding (ASSETS) is not configured', {
      status: 500,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  },
};
