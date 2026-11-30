// ==========================================================================
// iptv-org catalog aggregator: GET /api/catalog
// Pulls every stream playlist from github.com/iptv-org/iptv (one tarball) and
// joins it with the iptv-org database (names, countries, categories, logos).
// Feeds like "BBCNews.uk@SD" / "@HD" are merged into ONE channel with several
// sources. NSFW and closed channels, and protocols browsers cannot play, are dropped.
// ==========================================================================
const zlib = require('zlib');

const TARBALL = 'https://codeload.github.com/iptv-org/iptv/tar.gz/refs/heads/master';
const DB = 'https://raw.githubusercontent.com/iptv-org/database/master/data';
const CACHE_MS = 6 * 60 * 60 * 1000;
let cached = null;
let inflight = null;

async function getBuf(url, timeoutMs = 45000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    return Buffer.from(await r.arrayBuffer());
  } finally { clearTimeout(timer); }
}

// ---- minimal tar reader (ustar + pax) ----
function* tarEntries(buf) {
  let pos = 0;
  let paxName = null;
  while (pos + 512 <= buf.length) {
    const header = buf.subarray(pos, pos + 512);
    if (header[0] === 0) break;
    let name = header.toString('utf8', 0, 100).replace(/\0.*$/, '');
    const prefix = header.toString('utf8', 345, 500).replace(/\0.*$/, '');
    if (prefix) name = `${prefix}/${name}`;
    const size = parseInt(header.toString('ascii', 124, 136).replace(/\0.*$/, '').trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 48);
    const data = buf.subarray(pos + 512, pos + 512 + size);
    pos += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      const m = /\d+ path=([^\n]+)\n/.exec(data.toString('utf8'));
      paxName = m ? m[1] : null;
      continue;
    }
    if (type === 'g') continue;
    if (paxName) { name = paxName; paxName = null; }
    if (type === '0' || type === '\0') yield { name, data };
  }
}

// ---- small CSV parser (quotes, CRLF) ----
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] || ''])));
}

function parseM3u(text, fileCountry) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let cur = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const id = /tvg-id="([^"]*)"/.exec(line);
      const comma = line.lastIndexOf(',');
      let title = comma >= 0 ? line.slice(comma + 1).trim() : '';
      let quality = 0;
      const q = /\((\d{3,4})[pi]\)/.exec(title);
      if (q) quality = parseInt(q[1], 10);
      const labels = [];
      for (const lm of title.matchAll(/\[([^\]]+)\]/g)) labels.push(...lm[1].split(';').map((s) => s.trim()).filter(Boolean));
      title = title.replace(/\s*\(\d{3,4}[pi]\)/g, '').replace(/\s*\[[^\]]*\]/g, '').trim();
      cur = { tvg: id ? id[1].trim() : '', title, quality, labels, ref: '', ua: '' };
    } else if (line.startsWith('#EXTVLCOPT') && cur) {
      const m = /^#EXTVLCOPT:([^=]+)=(.*)$/.exec(line);
      if (m) {
        const k = m[1].trim().toLowerCase();
        if (k === 'http-referrer' || k === 'http-referer') cur.ref = m[2].trim();
        else if (k === 'http-user-agent') cur.ua = m[2].trim();
      }
    } else if (!line.startsWith('#') && cur) {
      if (/^https?:\/\/[^\s{}]+$/i.test(line)) out.push({ ...cur, url: line, fileCountry });
      cur = null;
    }
  }
  return out;
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function build() {
  const [tgz, chCsv, logoCsv, coCsv] = await Promise.all([
    getBuf(TARBALL), getBuf(`${DB}/channels.csv`), getBuf(`${DB}/logos.csv`).catch(() => Buffer.alloc(0)),
    getBuf(`${DB}/countries.csv`).catch(() => Buffer.alloc(0))
  ]);

  const meta = new Map();
  for (const c of parseCsv(chCsv.toString('utf8'))) meta.set(c.id, c);
  const logos = new Map();
  for (const l of parseCsv(logoCsv.toString('utf8'))) {
    if (l.in_use === 'FALSE' || !l.url) continue;
    const prev = logos.get(l.channel);
    const area = (Number(l.width) || 0) * (Number(l.height) || 0);
    if (!prev || (!l.feed && prev.feed) || (!!l.feed === !!prev.feed && area > prev.area)) logos.set(l.channel, { url: l.url, area, feed: l.feed });
  }
  const countries = {};
  for (const c of parseCsv(coCsv.toString('utf8'))) if (c.code) countries[c.code.toUpperCase()] = c.name;

  const channels = new Map();
  let rawStreams = 0, skippedNsfw = 0, skippedClosed = 0;
  const seenUrl = new Set();

  for (const { name, data } of tarEntries(zlib.gunzipSync(tgz))) {
    const m = /(?:^|\/)streams\/([a-z0-9_]+)\.m3u$/i.exec(name);
    if (!m) continue;
    const fileCountry = m[1].split('_')[0].toUpperCase();
    for (const s of parseM3u(data.toString('utf8'), fileCountry)) {
      rawStreams++;
      const key = s.url.replace(/^http:/i, 'https:');
      if (seenUrl.has(key)) continue;
      seenUrl.add(key);

      const [chId, feed = ''] = s.tvg.split('@');
      const info = chId ? meta.get(chId) : null;
      if (info && info.is_nsfw === 'TRUE') { skippedNsfw++; continue; }
      if (info && info.closed) { skippedClosed++; continue; }
      const country = (info && info.country) || (chId.split('.').pop().length === 2 ? chId.split('.').pop().toUpperCase() : s.fileCountry);
      const id = chId || `x-${country.toLowerCase()}-${slug(s.title)}`;
      if (!id) continue;

      let ch = channels.get(id);
      if (!ch) {
        const lg = logos.get(chId);
        ch = {
          id, name: (info && info.name) || s.title || id, country,
          categories: info && info.categories ? info.categories.split(';').filter(Boolean) : [],
          logo: lg ? lg.url : '', streams: []
        };
        channels.set(id, ch);
      }
      if (ch.categories.includes('xxx')) continue;
      const st = { u: s.url };            // compact keys, falsy fields omitted (keeps the payload small)
      if (s.quality) st.q = s.quality;
      if (s.labels.length) st.l = s.labels;
      if (feed) st.f = feed;
      if (s.ref) st.r = s.ref;
      if (s.ua) st.a = s.ua;
      if (/\.mpd(\?|$)/i.test(s.url)) st.d = 1;
      ch.streams.push(st);
    }
  }

  const list = [...channels.values()].filter((c) => c.streams.length && !c.categories.includes('xxx'));
  const names = {};
  for (const c of list) if (countries[c.country]) names[c.country] = countries[c.country];
  return {
    generatedAt: new Date().toISOString(),
    stats: { rawStreams, channels: list.length, streams: list.reduce((n, c) => n + c.streams.length, 0), skippedNsfw, skippedClosed },
    countries: names,
    channels: list
  };
}

async function getCatalog() {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.data;
  inflight = inflight || build().then((d) => {
    const json = Buffer.from(JSON.stringify(d));
    cached = { at: Date.now(), data: { json, gz: zlib.gzipSync(json, { level: 9 }) } };
    return cached.data;
  }).finally(() => { inflight = null; });
  try { return await inflight; }
  catch (e) { if (cached) return cached.data; throw e; } // serve stale on upstream failure
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  try {
    const data = await getCatalog();
    res.setHeader('Cache-Control', 's-maxage=21600, stale-while-revalidate=86400');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Vary', 'Accept-Encoding');
    // Send pre-gzipped bytes (~0.6 MB) so we stay far below Vercel's 4.5 MB response limit.
    if (/\bgzip\b/.test(String((req.headers && req.headers['accept-encoding']) || ''))) {
      res.setHeader('Content-Encoding', 'gzip');
      return res.status(200).send(data.gz);
    }
    return res.status(200).send(data.json);
  } catch (e) {
    return res.status(502).json({ error: `catalog_unavailable: ${e.message}` });
  }
};

module.exports._test = { parseM3u, parseCsv, tarEntries, build };
