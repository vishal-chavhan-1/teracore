import { handleNode } from '../lib/adapters.js';

// Catch-all so /api/<anything> lands in the same router on Vercel.
export default handleNode;
