// Shared XMLTV loader/cache for /api/epg and /api/guide (underscore = not a route)
const zlib = require('zlib');
const { isAllowedUrl } = require('./proxy');

// Free per-country XMLTV guides (epgshare01). Override with env EPG_URL (comma separated).
const DEFAULT_GUIDES = [
  'https://epgshare01.online/epgshare01/epg_ripper_US2.xml.gz',
  'https://epgshare01.online/epgshare01/epg_ripper_US_SPORTS1.xml.gz',
  'https://epgshare01.online/epgshare01/epg_ripper_UK1.xml.gz',
  'https://epgshare01.online/epgshare01/epg_ripper_ZA1.xml.gz',
  'https://epgshare01.online/epgshare01/epg_ripper_KE1.xml.gz',
  'https://epgshare01.online/epgshare01/epg_ripper_NG1.xml.gz',
  'https://epgshare01.online/epgshare01/epg_ripper_ALJAZEERA1.xml.gz',
  'https://epgshare01.online/epgshare01/epg_ripper_IN1.xml.gz'
];

const CACHE_MS = 30 * 60 * 1000;
const MAX_BYTES = 40 * 1024 * 1024;
let cache = { at: 0, channels: new Map(), names: new Map(), byName: new Map(), programmes: new Map(), loaded: [] };
let loading = null;

const decode = (s = '') => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&apos;|&#0?39;/g, "'").trim();

const norm = (s = '') => s.toLowerCase().replace(/\b(hd|sd|tv|channel|live)\b/g, '').replace(/[^a-z0-9]+/g, '');

// XMLTV time: 20261128170000 +0300
function parseTime(t = '') {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?/.exec(t.trim());
  if (!m) return NaN;
  const off = m[7] || '+0000';
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}${off.slice(0, 3)}:${off.slice(3)}`;
  return Date.parse(iso);
}

function parseXmltv(xml, into) {
  for (const m of xml.matchAll(/<channel\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/channel>/g)) {
    const id = decode(m[1]);
    into.channels.set(id, true);
    let first = true;
    for (const n of m[2].matchAll(/<display-name[^>]*>([\s\S]*?)<\/display-name>/g)) {
      const dn = decode(n[1]);
      if (first) { into.names.set(id, dn); first = false; }
      into.byName.set(norm(dn), id);
    }
  }
  const now = Date.now();
  for (const m of xml.matchAll(/<programme\s+([^>]*)>([\s\S]*?)<\/programme>/g)) {
    const a = m[1];
    const ch = /channel="([^"]+)"/.exec(a);
    const st = /start="([^"]+)"/.exec(a);
    const sp = /stop="([^"]+)"/.exec(a);
    if (!ch || !st) continue;
    const start = parseTime(st[1]);
    const stop = sp ? parseTime(sp[1]) : NaN;
    if (Number.isFinite(stop) && stop < now - 3600e3) continue;      // drop old programmes
    if (start > now + 36 * 3600e3) continue;                          // and far-future ones
    const title = /<title[^>]*>([\s\S]*?)<\/title>/.exec(m[2]);
    const desc = /<desc[^>]*>([\s\S]*?)<\/desc>/.exec(m[2]);
    const cat = /<category[^>]*>([\s\S]*?)<\/category>/.exec(m[2]);
    const id = decode(ch[1]);
    if (!into.programmes.has(id)) into.programmes.set(id, []);
    into.programmes.get(id).push({
      title: title ? decode(title[1]) : 'Unknown', description: desc ? decode(desc[1]) : '',
      category: cat ? decode(cat[1]) : '', start, stop
    });
  }
}

async function download(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const r = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    let buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('guide too large');
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf, { maxOutputLength: 200 * 1024 * 1024 });
    return buf.toString('utf8');
  } finally { clearTimeout(timer); }
}

async function loadGuides() {
  const custom = (process.env.EPG_URL || '').split(',').map((s) => s.trim()).filter(Boolean);
  const urls = (custom.length ? custom : DEFAULT_GUIDES).filter(isAllowedUrl);
  const next = { at: Date.now(), channels: new Map(), names: new Map(), byName: new Map(), programmes: new Map(), loaded: [] };
  // download in parallel, parse one at a time to keep peak memory low
  const jobs = urls.map((u) => download(u).then((xml) => ({ u, xml })).catch((e) => { console.warn('EPG load failed', u, e.message); return null; }));
  for (const job of jobs) {
    const r = await job;
    if (!r) continue;
    parseXmltv(r.xml, next);
    next.loaded.push(r.u);
  }
  for (const list of next.programmes.values()) list.sort((a, b) => a.start - b.start);
  if (next.loaded.length) cache = next;
  return next.loaded.length > 0;
}


async function ensureLoaded() {
  if (Date.now() - cache.at > CACHE_MS || !cache.loaded.length) {
    loading = loading || loadGuides().finally(() => { loading = null; });
    await loading;
  }
  return cache.loaded.length > 0;
}

function getCache() { return cache; }

module.exports = { ensureLoaded, getCache, norm, parseXmltv, parseTime, DEFAULT_GUIDES, _setCache: (c) => { cache = c; } };
