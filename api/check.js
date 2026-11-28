// ==========================================================================
// Stream health probe: GET /api/check?url=...&ref=...&ua=...
// Verifies that a stream is genuinely playable: manifest is valid and the
// first media segment is reachable and non-empty. Returns { ok, reason }.
// ==========================================================================
const { isAllowedUrl } = require('./proxy');

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

async function get(url, headers, maxBytes, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers, redirect: 'follow', signal: controller.signal });
    if (!r.ok && r.status !== 206) return { ok: false, status: r.status };
    const chunks = [];
    let size = 0;
    const reader = r.body.getReader();
    while (size < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      size += value.length;
    }
    try { await reader.cancel(); } catch {}
    return { ok: true, status: r.status, url: r.url || url, buf: Buffer.concat(chunks), type: r.headers.get('content-type') || '' };
  } finally {
    clearTimeout(timer);
  }
}

function firstMediaLine(text, base) {
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t && !t.startsWith('#')) {
      try { return new URL(t, base).href; } catch {}
    }
  }
  return null;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=900');
  const { url, ref, ua } = req.query || {};
  if (!url || !isAllowedUrl(url)) return res.status(400).json({ ok: false, reason: 'bad_url' });

  const headers = { 'User-Agent': ua || DEFAULT_UA, Accept: '*/*', 'Accept-Encoding': 'identity' };
  if (ref && isAllowedUrl(ref)) {
    headers.Referer = ref;
    try { headers.Origin = new URL(ref).origin; } catch {}
  }

  try {
    const m = await get(url, headers, 262144);
    if (!m.ok) return res.status(200).json({ ok: false, reason: `manifest_http_${m.status}` });
    const text = m.buf.toString('utf8').replace(/^\uFEFF/, '');

    if (/<MPD[\s>]/i.test(text)) return res.status(200).json({ ok: true, kind: 'dash' });

    if (!text.trimStart().startsWith('#EXTM3U')) {
      // Raw TS / FLV style endpoint: any bytes at all means it is alive
      const isTs = m.buf.length > 188 && m.buf[0] === 0x47;
      return res.status(200).json(isTs ? { ok: true, kind: 'ts' } : { ok: false, reason: 'not_a_stream' });
    }

    // Master playlist -> descend into first variant
    let playlistText = text;
    let playlistUrl = m.url;
    for (let depth = 0; depth < 2 && /#EXT-X-STREAM-INF/.test(playlistText); depth++) {
      const variant = firstMediaLine(playlistText, playlistUrl);
      if (!variant) return res.status(200).json({ ok: false, reason: 'empty_master' });
      const v = await get(variant, headers, 262144);
      if (!v.ok) return res.status(200).json({ ok: false, reason: `variant_http_${v.status}` });
      playlistText = v.buf.toString('utf8');
      playlistUrl = v.url;
      if (!playlistText.trimStart().startsWith('#EXTM3U')) return res.status(200).json({ ok: false, reason: 'bad_variant' });
    }

    const seg = firstMediaLine(playlistText, playlistUrl);
    if (!seg) return res.status(200).json({ ok: false, reason: 'no_segments' });
    const s = await get(seg, headers, 4096);
    if (!s.ok) return res.status(200).json({ ok: false, reason: `segment_http_${s.status}` });
    if (s.buf.length < 188) return res.status(200).json({ ok: false, reason: 'empty_segment' });
    if (/text\/html/i.test(s.type)) return res.status(200).json({ ok: false, reason: 'segment_is_html' });
    return res.status(200).json({ ok: true, kind: 'hls' });
  } catch (e) {
    return res.status(200).json({ ok: false, reason: e && e.name === 'AbortError' ? 'timeout' : 'network' });
  }
};
