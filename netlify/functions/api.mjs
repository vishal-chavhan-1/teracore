import { handleWeb } from '../../lib/adapters.js';

// Netlify Functions v2: web Request in, web Response out.
export default async function handler(request) {
  return handleWeb(request, { mount: '/.netlify/functions/api' });
}

export const config = {
  path: '/.netlify/functions/api/*',
};
