// ==========================================================================
// Batch health probe: POST /api/checkmany
// body: { items: [ { id, streams: [ { url, ref?, ua? }, ... up to 3 ] }, ... up to 25 ] }
// For every item the streams are probed in order until one works.
// Returns { results: [ { id, ok: true|false|null, idx, reason } ] }
// ok === null means "unknown" (deadline hit) and must never hide a channel.
// ==========================================================================
const { probe } = require('./check');

const MAX_ITEMS = 25;
const CONCURRENCY = 10;
const DEADLINE_MS = 24000;

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { return {}; } }
  return await new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 200000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

  const body = await readBody(req);
  const items = Array.isArray(body.items) ? body.items.slice(0, MAX_ITEMS) : [];
  if (!items.length) return res.status(400).json({ error: 'items required' });

  const started = Date.now();
  const results = new Array(items.length);
  let next = 0;

  async function worker() {
    while (next < items.length) {
      const i = next++;
      const it = items[i] || {};
      const streams = Array.isArray(it.streams) ? it.streams.slice(0, 3) : [];
      let verdict = { id: it.id, ok: false, idx: -1, reason: 'no_streams' };
      for (let k = 0; k < streams.length; k++) {
        if (Date.now() - started > DEADLINE_MS) { verdict = { id: it.id, ok: null, idx: -1, reason: 'deadline' }; break; }
        const s = streams[k] || {};
        const r = await probe(String(s.url || ''), s.ref, s.ua);
        if (r.ok) { verdict = { id: it.id, ok: true, idx: k, kind: r.kind }; break; }
        verdict = { id: it.id, ok: false, idx: -1, reason: r.reason };
      }
      results[i] = verdict;
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({ results });
};
