// ==========================================================================
// iptv-org catalog merge + stream labels
// ==========================================================================
function parseQuality(v) {
  if (typeof v === 'number') return v > 0 ? v : 0;
  const m = /(\d{3,4})\s*[pi]/i.exec(String(v || ''));
  return m ? parseInt(m[1], 10) : 0;
}

const PLACEHOLDER_TITLE = /^(SD|HD|FHD|UHD|QHD|4K|HTTPS?|HLS|DASH|\d{3,4}[pi]?)$/i;

// "Source 2 · 1080p · Europe" - real data only, no SD/HD/FHD placeholders
function streamName(s, i) {
  const title = (s.title || '').trim();
  return title && !PLACEHOLDER_TITLE.test(title) ? title : `Source ${i + 1}`;
}

function streamLabel(s, i) {
  const base = streamName(s, i);
  const parts = [base];
  const q = s.quality || parseQuality(s.title || '');
  if (q) parts.push(`${q}p`);
  if (s.feed && !/^(sd|hd|fhd|uhd)$/i.test(s.feed) && !base.includes(s.feed)) parts.push(s.feed);
  return parts.join(' · ');
}

const urlKey = (u) => String(u || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();

function toClientStream(s) {
  return {
    url: s.u, title: '', type: s.d ? 'dash' : 'hls',
    referrer: s.r || '', userAgent: s.a || '', labels: s.l || [],
    quality: s.q || 0, feed: s.f || ''
  };
}

// Adds every iptv-org channel; for channels we already have it only adds new sources.
async function loadIptvOrgCatalog() {
  if (window.location.protocol === 'file:') return { added: 0, sources: 0 };
  const res = await fetch('/api/catalog', { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`catalog HTTP ${res.status}`);
  const data = await res.json();

  for (const [code, name] of Object.entries(data.countries || {})) {
    if (!countryNamesMap.has(code)) countryNamesMap.set(code, name);
  }

  let added = 0, sources = 0;
  for (const c of data.channels || []) {
    const incoming = (c.streams || []).filter((s) => s.u).map(toClientStream);
    if (!incoming.length) continue;
    const existing = princeMap.get(c.id);

    if (existing) {
      if (existing.resolveUrl) continue;
      const have = new Set(existing.streams.map((s) => urlKey(s.url)));
      for (const s of incoming) {
        if (!have.has(urlKey(s.url))) { existing.streams.push(s); have.add(urlKey(s.url)); sources++; }
      }
      for (const s of existing.streams) if (!s.quality) s.quality = parseQuality(s.title);
      existing.streams = sortStreamsHttpsFirst(existing.streams);
      if (!existing.logo && c.logo) existing.logo = c.logo;
      continue;
    }

    const sorted = sortStreamsHttpsFirst(incoming);
    const code = (c.country || '').toUpperCase();
    princeMap.set(c.id, {
      id: c.id, name: c.name || c.id, country: code,
      countryName: countryNamesMap.get(code) || code || 'International',
      categories: c.categories && c.categories.length ? c.categories : ['general'],
      logo: c.logo || '', custom: false, featured: false, resolveUrl: false,
      reliabilityScore: scoreStream(sorted[0]), streams: sorted
    });
    added++;
    sources += sorted.length;
  }
  return { added, sources };
}
