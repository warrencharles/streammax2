// ==========================================================================
// Vercel Serverless HTTPS Stream Proxy (zero dependencies)
// Fixes Mixed Content, CORS and Referer/UA blocking for HLS / DASH / TS.
// ==========================================================================

const PRIVATE_HOST_REGEX = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|::1|\[::1\]|\[?fe80|\[?fc|\[?fd|172\.(1[6-9]|2\d|3[01])\.)/i;
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function isAllowedUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (PRIVATE_HOST_REGEX.test(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Content-Type');
}

function proxify(abs, ref, ua) {
  return `/api/proxy?url=${encodeURIComponent(abs)}` +
    (ref ? `&ref=${encodeURIComponent(ref)}` : '') +
    (ua ? `&ua=${encodeURIComponent(ua)}` : '');
}

function rewriteHlsPlaylist(body, finalUrl, ref, ua) {
  const base = new URL(finalUrl);
  return body.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;

    if (trimmed.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (_, uri) => {
        if (/^data:/i.test(uri)) return `URI="${uri}"`;
        try { return `URI="${proxify(new URL(uri, base).href, ref, ua)}"`; }
        catch { return `URI="${uri}"`; }
      });
    }
    try { return proxify(new URL(trimmed, base).href, ref, ua); }
    catch { return line; }
  }).join('\n');
}

// Sniff the first bytes so playlists served with a wrong content-type
// (text/plain, application/octet-stream, binary/octet-stream) still get rewritten.
function sniffKind(buf, contentType, url) {
  const head = buf.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (head.startsWith('#EXTM3U')) return 'hls';
  if (/<MPD[\s>]/i.test(head) || (/^<\?xml/i.test(head) && /<MPD[\s>]/i.test(buf.subarray(0, 2048).toString('utf8')))) return 'dash';
  if (/mpegurl|m3u8/i.test(contentType) || /\.m3u8?(\?|$)/i.test(url)) return 'hls-maybe';
  if (/dash\+xml/i.test(contentType) || /\.mpd(\?|$)/i.test(url)) return 'dash-maybe';
  return 'binary';
}

function buildUpstreamHeaders(req, ref, ua) {
  const h = { 'User-Agent': ua || DEFAULT_UA, Accept: '*/*', 'Accept-Encoding': 'identity' };
  if (req.headers.range) h.Range = req.headers.range;
  if (ref && isAllowedUrl(ref)) {
    h.Referer = ref;
    try { h.Origin = new URL(ref).origin; } catch {}
  }
  return h;
}

async function fetchWithRetry(url, options, attempts = 2) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const r = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timer);
      if (r.status >= 500 && i < attempts - 1) continue;
      return r;
    } catch (e) {
      clearTimeout(timer);
      lastErr = e;
    }
  }
  throw lastErr;
}

module.exports = async function handler(req, res) {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  const q = req.query || {};
  const targetUrl = q.url || q.u || '';
  const ref = q.ref || '';
  const ua = q.ua || '';

  if (!targetUrl || !isAllowedUrl(targetUrl)) {
    return res.status(400).json({ error: 'Valid public http/https url parameter is required' });
  }

  try {
    const upstream = await fetchWithRetry(targetUrl, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: buildUpstreamHeaders(req, ref, ua),
      redirect: 'follow'
    });

    if (!upstream.ok && upstream.status !== 206) {
      return res.status(upstream.status).send(`Upstream returned HTTP ${upstream.status}`);
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const finalUrl = upstream.url || targetUrl;

    if (req.method === 'HEAD') {
      res.setHeader('Content-Type', contentType);
      return res.status(upstream.status).end();
    }

    const buffer = Buffer.from(await upstream.arrayBuffer());
    const kind = sniffKind(buffer, contentType, finalUrl);

    if (kind === 'hls' || kind === 'hls-maybe') {
      const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
      if (text.trimStart().startsWith('#EXTM3U')) {
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        return res.status(200).send(rewriteHlsPlaylist(text, finalUrl, ref, ua));
      }
      // Declared as HLS but it is not a playlist (HTML error page, login wall, ...)
      return res.status(502).send('Upstream did not return a valid HLS playlist');
    }

    if (kind === 'dash' || kind === 'dash-maybe') {
      let xml = buffer.toString('utf8');
      const basePath = finalUrl.substring(0, finalUrl.lastIndexOf('/') + 1);
      if (!/<BaseURL>/i.test(xml)) {
        xml = xml.replace(/(<MPD[^>]*>)/i, `$1\n  <BaseURL>${basePath}</BaseURL>`);
      }
      res.setHeader('Content-Type', 'application/dash+xml');
      res.setHeader('Cache-Control', 'no-cache');
      return res.status(200).send(xml);
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-cache');
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);
    return res.status(upstream.status).send(buffer);
  } catch (err) {
    const isAbort = err && err.name === 'AbortError';
    return res.status(isAbort ? 504 : 502).send(isAbort ? 'Upstream stream timeout' : `Proxy error: ${err.message}`);
  }
};

module.exports.isAllowedUrl = isAllowedUrl;
module.exports.rewriteHlsPlaylist = rewriteHlsPlaylist;
