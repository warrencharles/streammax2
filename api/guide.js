// ==========================================================================
// Programme search: GET /api/guide?q=<text>&hours=<lookahead, default 6>
// Returns programmes matching the text that are on air now (or start soon),
// with the guide channel id + display name so the client can map them to
// the loaded catalog channels.
// ==========================================================================
const { ensureLoaded, getCache } = require('./_guide');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=300');
  const q = String((req.query && req.query.q) || '').trim().toLowerCase();
  const hours = Math.min(24, Math.max(0, Number((req.query && req.query.hours) || 6)));
  if (q.length < 2) return res.status(400).json({ error: 'q must be at least 2 characters' });
  if (!(await ensureLoaded())) return res.status(200).json({ available: false, reason: 'guide_unavailable', results: [] });

  const tokens = q.split(/\s+/).filter(Boolean);
  const cache = getCache();
  const now = Date.now();
  const horizon = now + hours * 3600e3;
  const results = [];

  for (const [id, list] of cache.programmes) {
    for (const p of list) {
      const live = p.start <= now && (!Number.isFinite(p.stop) || now < p.stop);
      const soon = p.start > now && p.start <= horizon;
      if (!live && !soon) continue;
      const hay = `${p.title} ${p.category || ''} ${p.description || ''}`.toLowerCase();
      if (!tokens.every((t) => hay.includes(t))) continue;
      const inTitle = tokens.every((t) => p.title.toLowerCase().includes(t));
      results.push({
        id, name: cache.names.get(id) || id, title: p.title, category: p.category || '',
        description: (p.description || '').slice(0, 200), start: p.start, stop: Number.isFinite(p.stop) ? p.stop : null,
        live, inTitle
      });
    }
  }
  // live first, title matches before description matches, then soonest
  results.sort((a, b) => (b.live - a.live) || (b.inTitle - a.inTitle) || (a.start - b.start));
  return res.status(200).json({ available: true, at: now, total: results.length, results: results.slice(0, 400) });
};
