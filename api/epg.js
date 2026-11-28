// ==========================================================================
// Now/Next programme lookup: GET /api/epg?id=<channelId>&name=<channelName>
// ==========================================================================
const { ensureLoaded, getCache, norm } = require('./_guide');

function resolveChannelId(cache, id, name) {
  if (cache.programmes.has(id)) return id;
  const stripped = (id || '').replace(/^custom-/, '');
  for (const cand of [stripped, `${stripped}.us`]) if (cache.programmes.has(cand)) return cand;
  const byName = cache.byName.get(norm(name || ''));
  if (byName && cache.programmes.has(byName)) return byName;
  const byId = [...cache.programmes.keys()].find((k) => norm(k) === norm(stripped));
  return byId || null;
}

function nowNext(list, at = Date.now()) {
  const cur = list.findIndex((p) => p.start <= at && (!Number.isFinite(p.stop) || at < p.stop));
  if (cur === -1) return { now: null, next: list.find((p) => p.start > at) || null };
  const p = list[cur];
  const progress = Number.isFinite(p.stop) ? Math.min(1, Math.max(0, (at - p.start) / (p.stop - p.start))) : null;
  return { now: { ...p, progress }, next: list[cur + 1] || null };
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=300');
  const { id = '', name = '' } = req.query || {};
  if (!id && !name) return res.status(400).json({ error: 'id or name required' });
  if (!(await ensureLoaded())) return res.status(200).json({ available: false, reason: 'guide_unavailable' });
  const cache = getCache();
  const key = resolveChannelId(cache, id, name);
  if (!key) return res.status(200).json({ available: false, reason: 'channel_not_in_guide' });
  return res.status(200).json({ available: true, channel: key, ...nowNext(cache.programmes.get(key)) });
};

module.exports._test = { nowNext, resolveChannelId };
