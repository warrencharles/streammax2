// ==========================================================================
// Prince TV Channel Management & Rendering
// ==========================================================================

const princeMap = new Map();
let princeAllList = [];
let princeFiltered = [];
let princeRenderedCount = 0;
let princeChip = 'all'; // Featured is OFF by default
let countryNamesMap = new Map();
let princeBase = [];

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
  // Small preference for higher resolution (never outweighs reliability)
  if (s.quality) score += Math.min(s.quality, 1080) / 100;
  // Boost major reliable broadcast CDNs
  if (/akamaized\.net|amagi\.tv|fastly\.net|cloudfront\.net|bozztv\.com|nhkworld\.jp|skynewsarabia\.com|antik\.sk|jmp2\.uk/i.test(url)) {
    score += 20;
  }
  return score;
}

function sortStreamsHttpsFirst(streams) {
  return [...streams].sort((a, b) => scoreStream(b) - scoreStream(a));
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
            modeBadge.textContent = 'Prince TV API, DASH ready';
            modeBadge.className = 'mode';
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
        modeBadge.textContent = 'Direct upstream';
        modeBadge.className = 'mode';
      }
      await loadPrinceFromDirectWorker();
    } catch (err) {
      console.error('Prince TV load error:', err);
      showToast('Could not reach the channel source. Showing curated channels.', 'warning');
    }
  }

  // Add every channel/source from github.com/iptv-org/iptv (server-side aggregated)
  try {
    if (statusText) statusText.textContent = 'Loading iptv-org channels...';
    const r = await loadIptvOrgCatalog();
    if (r.added) showToast(`Added ${r.added.toLocaleString()} channels (${r.sources.toLocaleString()} sources) from iptv-org`, 'success');
  } catch (err) {
    console.warn('iptv-org catalog unavailable:', err.message);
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
  refreshWorkingToggle();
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
      title: '',
      quality: parseQuality(s.quality),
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
    el.innerHTML = '<option value="">All countries</option>';
    for (const [code, name] of sortedCountries) el.add(new Option(name, code));
  }

  for (const id of ['selectCategory', 'selectCategoryMobile']) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.innerHTML = '<option value="">All categories</option>';
    for (const cat of sortedCategories) {
      el.add(new Option(cat.charAt(0).toUpperCase() + cat.slice(1), cat));
    }
  }
}

function computePrinceLists() {
  const countryEl = document.getElementById('selectCountry');
  const categoryEl = document.getElementById('selectCategory');
  const sortEl = document.getElementById('selectSort');
  const country = countryEl ? countryEl.value : '';
  const category = categoryEl ? categoryEl.value : '';
  const sort = sortEl ? sortEl.value : 'default';
  const q = (searchQuery || '').toLowerCase();

  let list = princeAllList.filter((ch) => {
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

  princeBase = list;                       // filters applied, health not yet (verifier works off this)
  const visible = list.filter(isChannelVisibleByHealth);
  return { base: list, list: visible };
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

  const { list } = computePrinceLists();

  princeFiltered = list;
  princeRenderedCount = 0;

  updatePrinceStatus();

  const grid = document.getElementById('gridPrince');
  if (grid) grid.innerHTML = '';

  const emptyBox = document.getElementById('princeEmpty');
  if (emptyBox) emptyBox.classList.toggle('hidden', list.length > 0 || verifyPendingCount() > 0);

  if (list.length > 0) renderPrinceChunk(60);
  startVerifier();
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
    card.className = 'row';
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.setAttribute('data-channel-id', ch.id);
    card.setAttribute('aria-label', `Play ${ch.name}`);

    const q = bestQuality(ch);
    const cat = (ch.categories || []).find((c) => c && c !== 'general');
    const protoTag = isDash ? '<span class="tag dash">DASH</span>' : (!hasHttps ? '<span class="tag http">HTTP</span>' : '');

    card.innerHTML = `
      ${logoTile(ch, ch.health === 'ok')}
      <div class="row-main">
        <div class="row-name truncate">${escapeHtml(ch.name)}</div>
        <div class="row-meta"><span class="truncate">${escapeHtml(ch.countryName || ch.country || 'International')}</span>${cat ? `<span class="truncate">${escapeHtml(cat.charAt(0).toUpperCase() + cat.slice(1))}</span>` : ''}${protoTag}</div>
        ${guideCardLine(ch)}
      </div>
      <div class="row-side">
        ${q ? `<span class="q" title="Up to ${q}p">${qualityBars(q)}<span>${q}p</span></span>` : ''}
        <button type="button" data-fav-id="${escapeAttr(ch.id)}" class="fav${isFav ? ' on' : ''}" aria-pressed="${isFav}" aria-label="${isFav ? 'Remove from favourites' : 'Add to favourites'}">${icon('star')}</button>
      </div>
    `;
    frag.appendChild(card);
  }

  grid.appendChild(frag);
  princeRenderedCount += slice.length;
  startVerifier();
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
    showToast('Removed from favourites', 'info');
  } else {
    favorites.add(id);
    showToast('Added to favourites', 'success');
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
    btn.classList.toggle('on', Boolean(isFav));
    btn.setAttribute('aria-pressed', String(Boolean(isFav)));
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
