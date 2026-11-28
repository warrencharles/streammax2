// ==========================================================================
// Prince TV Channel Management & Rendering
// ==========================================================================

const princeMap = new Map();
let princeAllList = [];
let princeFiltered = [];
let princeRenderedCount = 0;
let princeChip = 'all'; // Featured is OFF by default
let countryNamesMap = new Map();

function scoreStream(s) {
  const url = s.url || '';
  let score = 0;
  if (/^https:\/\//i.test(url)) score += 30;
  // Penalize raw IP addresses (often unstable/dead home servers)
  if (/^https?:\/\/\d{1,3}(\.\d{1,3}){3}/i.test(url)) score -= 25;
  // Penalize rate-limited third-party proxies
  if (/workers\.dev|vavoo\.to/i.test(url)) score -= 40;
  // Penalize geo-blocked or non-24/7 streams
  const labels = Array.isArray(s.labels) ? s.labels : [];
  if (labels.some((l) => /geo-blocked/i.test(l))) score -= 20;
  if (labels.some((l) => /not 24\/7/i.test(l))) score -= 10;
  // Boost major reliable broadcast CDNs
  if (/akamaized\.net|amagi\.tv|fastly\.net|cloudfront\.net|bozztv\.com|nhkworld\.jp|skynewsarabia\.com|antik\.sk|jmp2\.uk/i.test(url)) {
    score += 20;
  }
  return score;
}

function sortStreamsHttpsFirst(streams) {
  return [...streams].sort((a, b) => scoreStream(b) - scoreStream(a));
}


// ==================== CHANNEL HEALTH (verified playability) ====================
// Catalog entries (iptv-org style) are frequently dead. Every channel shown is probed
// server-side (/api/check: manifest valid + first segment downloadable) and channels
// where no stream works are hidden, instead of letting users click into errors.
const HEALTH_KEY = 'ptv_health_v1';
const HEALTH_TTL_OK = 30 * 60 * 1000;
const HEALTH_TTL_DEAD = 15 * 60 * 1000;
const PROBE_CONCURRENCY = 6;
let healthCache = {};
try { healthCache = JSON.parse(localStorage.getItem(HEALTH_KEY) || '{}'); } catch { healthCache = {}; }
const probeQueue = [];
const probeQueued = new Set();
let probeActive = 0;
let healthPersistTimer = null;

function persistHealth() {
  if (healthPersistTimer) return;
  healthPersistTimer = setTimeout(() => {
    healthPersistTimer = null;
    const now = Date.now();
    for (const id of Object.keys(healthCache)) {
      if (now - healthCache[id].ts > HEALTH_TTL_OK * 4) delete healthCache[id];
    }
    try { localStorage.setItem(HEALTH_KEY, JSON.stringify(healthCache)); } catch { }
  }, 1000);
}

function cachedHealth(id) {
  const h = healthCache[id];
  if (!h) return null;
  const ttl = h.ok ? HEALTH_TTL_OK : HEALTH_TTL_DEAD;
  return Date.now() - h.ts < ttl ? h : null;
}

// Called by the player too, so real playback results keep the catalog honest.
function markChannelHealth(id, ok) {
  const ch = princeMap.get(id);
  if (!ch || ok === false) return; // one failed attempt is not proof; only the full probe hides channels
  healthCache[id] = { ok: true, ts: Date.now(), streamIdx: healthCache[id] ? healthCache[id].streamIdx : 0 };
  ch.health = 'ok';
  persistHealth();
}

async function probeStream(s) {
  const raw = s.rawUrl || s.url;
  if (!raw) return false;
  const q = `url=${encodeURIComponent(raw)}` +
    (s.referrer ? `&ref=${encodeURIComponent(s.referrer)}` : '') +
    (s.userAgent ? `&ua=${encodeURIComponent(s.userAgent)}` : '');
  try {
    const res = await fetch(`/api/check?${q}`, { signal: AbortSignal.timeout(25000) });
    if (!res.ok) return null;            // checker unavailable -> unknown, never hide
    const data = await res.json();
    return Boolean(data.ok);
  } catch {
    return null;
  }
}

async function probeChannel(ch) {
  const streams = ch.streams.filter((s) => s.url);
  if (!streams.length) return null;
  let unknown = false;
  for (let i = 0; i < Math.min(streams.length, 4); i++) {
    const r = await probeStream(streams[i]);
    if (r === true) {
      // verified stream goes first so the player starts with a known-good source
      streams[i].verified = true;
      ch.streams = [streams[i], ...ch.streams.filter((x) => x !== streams[i])];
      return true;
    }
    if (r === null) unknown = true;
  }
  return unknown ? null : false;
}

function applyHealthToUi(ch) {
  const card = document.querySelector(`[data-channel-id="${CSS.escape(ch.id)}"]`);
  if (ch.health === 'dead' && princeChip !== 'dead') {
    if (card) card.remove();
    updatePrinceStatus();
  } else if (card) {
    const dot = card.querySelector('[data-health-dot]');
    if (dot) dot.className = `w-1.5 h-1.5 rounded-full ${ch.health === 'ok' ? 'bg-emerald-400' : 'bg-slate-600'}`;
  }
}

function pumpProbeQueue() {
  while (probeActive < PROBE_CONCURRENCY && probeQueue.length) {
    const ch = probeQueue.shift();
    probeActive++;
    probeChannel(ch).then((ok) => {
      if (ok === null) return;
      ch.health = ok ? 'ok' : 'dead';
      healthCache[ch.id] = { ok, ts: Date.now() };
      persistHealth();
      applyHealthToUi(ch);
    }).catch(() => { }).finally(() => {
      probeActive--;
      probeQueued.delete(ch.id);
      pumpProbeQueue();
    });
  }
}

function enqueueProbe(ch, priority = false) {
  if (ch.resolveUrl || window.location.protocol === 'file:') return;
  const cached = cachedHealth(ch.id);
  if (cached) { ch.health = cached.ok ? 'ok' : 'dead'; return; }
  if (probeQueued.has(ch.id)) return;
  probeQueued.add(ch.id);
  if (priority) probeQueue.unshift(ch); else probeQueue.push(ch);
  pumpProbeQueue();
}

function updatePrinceStatus() {
  const statusText = document.getElementById('princeStatusText');
  if (!statusText) return;
  const dead = princeAllList.filter((c) => c.health === 'dead').length;
  const shown = princeChip === 'dead' ? princeFiltered.length : princeFiltered.filter((c) => c.health !== 'dead').length;
  statusText.textContent = `Showing ${shown.toLocaleString()} of ${princeAllList.length.toLocaleString()} channels` +
    (dead && princeChip !== 'dead' ? ` • ${dead.toLocaleString()} offline hidden` : '');
}

async function loadPrinceTV() {
  const loader = document.getElementById('princeLoader');
  const statusText = document.getElementById('princeStatusText');
  const modeBadge = document.getElementById('princeModeBadge');
  if (loader) loader.classList.remove('hidden');

  princeMap.clear();
  princeAllList = [];

  // Always prepend curated custom channels
  for (const c of CURATED_CUSTOM_CHANNELS) {
    const normalized = { ...c, streams: sortStreamsHttpsFirst(c.streams) };
    princeMap.set(normalized.id, normalized);
  }

  let loadedViaApi = false;

  // Try API only if a custom Prince TV API URL is configured in Settings
  if (settings.princeApiUrl) {
    try {
      const base = settings.princeApiUrl;
      const res = await fetch(`${base}/api/channels`, { signal: AbortSignal.timeout(6000) });
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.channels) && data.channels.length) {
          ingestApiChannels(data.channels);
          loadedViaApi = true;
          if (modeBadge) {
            modeBadge.textContent = 'Prince TV API (DASH Ready)';
            modeBadge.className = 'px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[11px] font-medium text-emerald-400';
          }
        }
      }
    } catch (err) {
      console.warn('API channels catalog not available, falling back to direct worker:', err.message);
    }
  }

  // Fallback to direct worker if API is not active
  if (!loadedViaApi) {
    try {
      if (modeBadge) {
        modeBadge.textContent = 'Direct Upstream';
        modeBadge.className = 'px-2.5 py-0.5 rounded-full bg-slate-900 border border-slate-800 text-[11px] font-medium text-brand-400';
      }
      await loadPrinceFromDirectWorker();
    } catch (err) {
      console.error('Prince TV load error:', err);
      showToast('Upstream fetch failed — showing curated channels', 'warning');
    }
  }

  princeAllList = Array.from(princeMap.values()).sort((a, b) => {
    if (a.custom !== b.custom) return a.custom ? -1 : 1;
    const scoreA = a.reliabilityScore ?? 0;
    const scoreB = b.reliabilityScore ?? 0;
    if (scoreB !== scoreA) return scoreB - scoreA;
    return 0;
  });
  for (const ch of princeAllList) {
    const cached = cachedHealth(ch.id);
    if (cached) ch.health = cached.ok ? 'ok' : 'dead';
  }
  const countBadge = document.getElementById('badgePrinceCount');
  if (countBadge) countBadge.textContent = princeAllList.length;
  populatePrinceSelects();
  if (loader) loader.classList.add('hidden');
  applyPrinceFilters();
}

function ingestApiChannels(channels) {
  for (const ch of channels) {
    if (!ch.id) continue;
    // Don't overwrite curated channels unless desired
    if (princeMap.has(ch.id)) continue;

    const isDash = ch.type === 'dash';
    princeMap.set(ch.id, {
      id: ch.id,
      name: ch.name || ch.id,
      country: 'TZ',
      countryName: ch.category === 'sports' ? 'Sports' : (ch.category || 'Global'),
      categories: [ch.category || 'general'],
      logo: ch.logo || '',
      custom: false,
      featured: ch.name.toLowerCase().includes('azam'),
      type: ch.type || 'hls',
      free: ch.free,
      resolveUrl: true,
      streams: [{
        url: '',
        title: isDash ? 'DASH' : 'HLS',
        type: ch.type || 'hls'
      }]
    });
  }
}

async function loadPrinceFromDirectWorker() {
  const [chRes, stRes, coRes] = await Promise.all([
    fetch(`${WORKER_BASE}/channels.json`),
    fetch(`${WORKER_BASE}/streams.json`),
    fetch(`${WORKER_BASE}/countries.json`).catch(() => null)
  ]);

  if (!chRes.ok || !stRes.ok) throw new Error('Worker fetch failed');

  const [channels, streams, countries] = await Promise.all([
    chRes.json(),
    stRes.json(),
    coRes && coRes.ok ? coRes.json() : []
  ]);

  countryNamesMap.clear();
  if (Array.isArray(countries)) {
    for (const co of countries) {
      if (co.code && co.name) countryNamesMap.set(co.code.toUpperCase(), co.name);
    }
  }

  const streamsByChannel = new Map();
  for (const s of streams) {
    if (!s.channel || !s.url) continue;
    if (!streamsByChannel.has(s.channel)) streamsByChannel.set(s.channel, []);
    streamsByChannel.get(s.channel).push({
      url: s.url,
      title: s.quality || (s.url.startsWith('https://') ? 'HTTPS' : 'HTTP'),
      type: s.url.includes('.mpd') ? 'dash' : 'hls',
      referrer: s.referrer || s.http_referrer || '',
      userAgent: s.user_agent || '',
      labels: Array.isArray(s.labels) ? s.labels : []
    });
  }

  for (const ch of channels) {
    const chStreams = streamsByChannel.get(ch.id);
    if (!chStreams || !chStreams.length) continue;
    if (princeMap.has(ch.id)) continue;

    const sortedStreams = sortStreamsHttpsFirst(chStreams);
    const bestScore = scoreStream(sortedStreams[0]);
    const code = (ch.country || '').toUpperCase();
    princeMap.set(ch.id, {
      id: ch.id,
      name: ch.name || ch.id,
      country: code,
      countryName: countryNamesMap.get(code) || code || 'International',
      categories: Array.isArray(ch.categories) && ch.categories.length ? ch.categories : ['general'],
      logo: ch.logo || '',
      custom: false,
      featured: false,
      resolveUrl: false,
      reliabilityScore: bestScore,
      streams: sortedStreams
    });
  }
}

function populatePrinceSelects() {
  const countries = new Map();
  const categories = new Set();

  for (const ch of princeAllList) {
    if (ch.country) countries.set(ch.country, ch.countryName || ch.country);
    for (const cat of ch.categories || []) categories.add(cat.toLowerCase());
  }

  const sortedCountries = [...countries.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const sortedCategories = [...categories].sort();

  for (const id of ['selectCountry', 'selectCountryMobile']) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.innerHTML = '<option value="">All Countries</option>';
    for (const [code, name] of sortedCountries) el.add(new Option(name, code));
  }

  for (const id of ['selectCategory', 'selectCategoryMobile']) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.innerHTML = '<option value="">All Categories</option>';
    for (const cat of sortedCategories) {
      el.add(new Option(cat.charAt(0).toUpperCase() + cat.slice(1), cat));
    }
  }
}

function applyPrinceFilters() {
  const countryEl = document.getElementById('selectCountry');
  const categoryEl = document.getElementById('selectCategory');
  const sortEl = document.getElementById('selectSort');
  if (!countryEl || !categoryEl || !sortEl) return;

  const country = countryEl.value;
  const category = categoryEl.value;
  const sort = sortEl.value;
  const q = (searchQuery || '').toLowerCase();

  const filterDot = document.getElementById('mobileFilterDot');
  if (filterDot) {
    filterDot.classList.toggle('hidden', !country && !category && sort === 'default');
  }

  let list = princeAllList.filter((ch) => {
    if (princeChip === 'dead') { if (ch.health !== 'dead') return false; }
    else if (ch.health === 'dead') return false;
    if (country && ch.country !== country) return false;
    if (category && !(ch.categories || []).some((c) => c.toLowerCase() === category)) return false;

    if (princeChip === 'https' && !ch.streams.some((s) => !s.url || /^https:\/\//i.test(s.proxyUrl || s.url))) return false;
    if (princeChip === 'custom' && !ch.custom) return false;
    if (princeChip === 'featured' && !ch.featured) return false;
    if (princeChip === 'favorites' && !favorites.has(ch.id)) return false;
    if (princeChip === 'recent' && !recents.includes(ch.id)) return false;

    if (q) {
      const hay = `${ch.name} ${ch.countryName || ''} ${(ch.categories || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q) && !guideMatches.has(ch.id)) return false;
    }
    return true;
  });

  // channels airing the searched programme go first (live before upcoming)
  if (q && guideMatches.size) {
    const rank = (c) => { const m = guideMatches.get(c.id); return m ? (m.live ? 0 : 1) : 2; };
    list.sort((a, b) => rank(a) - rank(b) || (guideMatches.get(a.id)?.start || 0) - (guideMatches.get(b.id)?.start || 0));
  }

  const guideRanked = Boolean(q && guideMatches.size);
  if (guideRanked) {
    // keep guide ranking
  } else if (princeChip === 'recent') {
    list.sort((a, b) => recents.indexOf(a.id) - recents.indexOf(b.id));
  } else if (sort === 'name_asc') {
    list.sort((a, b) => a.name.localeCompare(b.name));
  } else if (sort === 'name_desc') {
    list.sort((a, b) => b.name.localeCompare(a.name));
  } else if (sort === 'country') {
    list.sort((a, b) => (a.countryName || '').localeCompare(b.countryName || '') || a.name.localeCompare(b.name));
  }

  princeFiltered = list;
  princeRenderedCount = 0;

  updatePrinceStatus();

  const grid = document.getElementById('gridPrince');
  if (grid) grid.innerHTML = '';

  const emptyBox = document.getElementById('princeEmpty');
  if (emptyBox) emptyBox.classList.toggle('hidden', list.length > 0);

  if (list.length > 0) renderPrinceChunk(60);
}

function renderPrinceChunk(size) {
  const grid = document.getElementById('gridPrince');
  if (!grid) return;
  const slice = princeFiltered.slice(princeRenderedCount, princeRenderedCount + size);
  if (!slice.length) return;

  const frag = document.createDocumentFragment();
  for (const ch of slice) {
    const isFav = favorites.has(ch.id);
    const isDash = ch.type === 'dash';
    const hasHttps = ch.streams.some((s) => !s.url || /^https:\/\//i.test(s.proxyUrl || s.url));
    const card = document.createElement('div');
    card.setAttribute('data-channel-id', ch.id);
    card.className = 'group bg-[#111827] hover:bg-slate-800/90 border border-slate-800/80 hover:border-brand-500/50 rounded-xl p-3 flex flex-col justify-between gap-2.5 cursor-pointer transition active:scale-[0.98] relative overflow-hidden';

    card.innerHTML = `
      <div class="flex items-start justify-between gap-2">
        <div class="w-9 h-9 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center overflow-hidden shrink-0">
          ${ch.logo
            ? `<img src="${escapeAttr(ch.logo)}" alt="" loading="lazy" class="w-full h-full object-contain p-1" onerror="this.style.display='none';this.nextElementSibling.style.display='block';"><i class="fa-solid fa-tv text-brand-400 text-xs hidden"></i>`
            : `<i class="fa-solid fa-tv text-brand-400 text-xs"></i>`}
        </div>
        <button type="button" data-fav-id="${escapeAttr(ch.id)}" class="p-1.5 -m-1 text-slate-500 hover:text-amber-400 transition" title="Favorite">
          <i class="${isFav ? 'fa-solid text-amber-400' : 'fa-regular'} fa-star text-xs"></i>
        </button>
      </div>
      <div class="space-y-1 min-w-0">
        <h3 class="text-xs font-bold text-slate-100 group-hover:text-brand-400 truncate">${escapeHtml(ch.name)}</h3>
        <div class="flex items-center justify-between gap-1 text-[10px] text-slate-400">
          <span class="truncate flex items-center gap-1.5"><span data-health-dot class="w-1.5 h-1.5 rounded-full ${ch.health === 'ok' ? 'bg-emerald-400' : 'bg-slate-600'}"></span>${escapeHtml(ch.countryName || ch.country || 'Global')}</span>
          <span class="px-1.5 py-0.5 rounded font-mono text-[9px] shrink-0 ${isDash ? 'bg-purple-500/20 text-purple-300 font-bold' : hasHttps ? 'bg-emerald-500/10 text-emerald-400' : 'bg-amber-500/10 text-amber-400'}">
            ${isDash ? 'DASH' : hasHttps ? 'HTTPS' : 'HTTP'}
          </span>
        </div>
        ${guideCardLine(ch)}
      </div>
    `;
    frag.appendChild(card);
  }

  grid.appendChild(frag);
  princeRenderedCount += slice.length;
  for (const ch of slice) enqueueProbe(ch);
}

function setupInfiniteScroll() {
  const sentinel = document.getElementById('scrollSentinel');
  if (!sentinel) return;

  const observer = new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting && activeTab === 'prince' && princeRenderedCount < princeFiltered.length) {
      const spinner = document.getElementById('sentinelSpinner');
      if (spinner) spinner.classList.remove('hidden');
      requestAnimationFrame(() => {
        renderPrinceChunk(40);
        if (spinner) spinner.classList.add('hidden');
      });
    }
  }, { rootMargin: '250px' });
  observer.observe(sentinel);
}

// ==================== FAVORITES & RECENTS ====================
function toggleFavorite(id) {
  if (favorites.has(id)) {
    favorites.delete(id);
    showToast('Removed from favorites', 'info');
  } else {
    favorites.add(id);
    showToast('Added to favorites', 'success');
  }
  localStorage.setItem('ptv_favorites', JSON.stringify([...favorites]));
  renderChipsBar();
  if (activeTab === 'prince') applyPrinceFilters();
  if (activePlayerContext && activePlayerContext.id === id) updateModalFavIcon();
}

function toggleCurrentFavorite() {
  if (activePlayerContext && activePlayerContext.type === 'prince') {
    toggleFavorite(activePlayerContext.id);
  }
}

function updateModalFavIcon() {
  const isFav = activePlayerContext && favorites.has(activePlayerContext.id);
  const btn = document.getElementById('btnModalFav');
  if (btn) {
    btn.innerHTML = `<i class="${isFav ? 'fa-solid text-amber-400' : 'fa-regular'} fa-star text-xs"></i>`;
  }
}

function addRecent(id) {
  recents = [id, ...recents.filter((x) => x !== id)].slice(0, 40);
  localStorage.setItem('ptv_recents', JSON.stringify(recents));
}

function resetPrinceFilters() {
  clearSearch();
  princeChip = 'all';
  const sc = document.getElementById('selectCountry');
  const scat = document.getElementById('selectCategory');
  const ss = document.getElementById('selectSort');
  const scm = document.getElementById('selectCountryMobile');
  const scat_m = document.getElementById('selectCategoryMobile');
  const ssm = document.getElementById('selectSortMobile');

  if (sc) sc.value = '';
  if (scat) scat.value = '';
  if (ss) ss.value = 'default';
  if (scm) scm.value = '';
  if (scat_m) scat_m.value = '';
  if (ssm) ssm.value = 'default';

  renderChipsBar();
  applyPrinceFilters();
}

function syncMobileFilter(type, val) {
  if (type === 'country') {
    const el = document.getElementById('selectCountry');
    if (el) el.value = val;
  }
  if (type === 'category') {
    const el = document.getElementById('selectCategory');
    if (el) el.value = val;
  }
  if (type === 'sort') {
    const el = document.getElementById('selectSort');
    if (el) el.value = val;
  }
  applyPrinceFilters();
}
