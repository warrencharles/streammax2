// ==========================================================================
// Fawa Sports Management & Rendering
// ==========================================================================

const fawaMap = new Map();
let fawaMatches = [];
let fawaNews = [];
let fawaLeagues = [];
let fawaSubTab = 'matches';
let fawaActiveLeague = '';
let fawaLoaded = false;
let workingFawaProxyIndex = 0;

async function fetchHtmlViaCorsCascade(targetUrl) {
  const urlsToTry = [targetUrl];
  if (targetUrl.startsWith('http://www.fawanews.sc')) {
    urlsToTry.push(targetUrl.replace('http://', 'https://'));
  }

  let lastErr = null;
  // Start with the last working proxy
  const orderedProxies = [
    ...CORS_PROXIES.slice(workingFawaProxyIndex),
    ...CORS_PROXIES.slice(0, workingFawaProxyIndex)
  ];

  for (const url of urlsToTry) {
    for (let i = 0; i < orderedProxies.length; i++) {
      const proxy = orderedProxies[i];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const html = await proxy.fetchHtml(url, controller.signal);
        clearTimeout(timer);
        if (html && html.length > 200) {
          workingFawaProxyIndex = CORS_PROXIES.indexOf(proxy);
          return html;
        }
      } catch (e) {
        clearTimeout(timer);
        lastErr = e;
      }
    }
  }
  throw lastErr || new Error('All CORS proxies failed');
}

function parseFawaHomepage(html) {
  const chunks = html.split(/<div class="user-item/).slice(1);
  const matches = [];
  const news = [];
  const seen = new Set();

  for (const chunk of chunks) {
    const name = decodeEntities((/<div class="user-item__name">([\s\S]*?)<\/div>/.exec(chunk) || [])[1]);
    const playing = decodeEntities((/<div class="user-item__playing">([\s\S]*?)<\/div>/.exec(chunk) || [])[1]);
    const img = (/<img[^>]+src="([^"]+)"/.exec(chunk) || [])[1] || null;
    const href = (/<a[^>]+href="([^"]+\.html)"/.exec(chunk) || [])[1] || null;
    if (!name || !href) continue;

    const slug = slugOf(href);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);

    const url = `http://www.fawanews.sc/${encodeURIComponent(slug)}.html`;

    if (!playing) {
      news.push({ slug, title: name, image: img, url });
      continue;
    }

    const tm = /^(.*?)\s+(\d{1,2}:\d{2})$/.exec(playing);
    matches.push({
      slug,
      title: name,
      league: tm ? tm[1].trim() : playing,
      time: tm ? tm[2] : null,
      kickoff: kickoffIso(tm ? tm[2] : null),
      image: img,
      url
    });
  }

  matches.sort((a, b) => (a.kickoff || 'z').localeCompare(b.kickoff || 'z'));
  return { matches, news };
}

function parseFawaStreams(html) {
  const vars = {};
  for (const m of html.matchAll(/(?:var|let|const)\s+(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)/g)) {
    vars[m[1]] = m[2] ?? m[3] ?? m[4] ?? '';
  }

  const TERM = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|[A-Za-z_$][\w$]*/g;
  const unquote = (p) => (/^["'`]/.test(p) ? p.slice(1, -1) : p);
  const out = new Set();

  for (const arr of html.matchAll(/(?:VVVV|var\s+VVVV)\s*=\s*\[([\s\S]*?)\]/g)) {
    for (const term of arr[1].split(',')) {
      const parts = term.trim().match(TERM) || [];
      const url = parts.map((p) => (/^["'`]/.test(p) ? unquote(p) : vars[p] ?? '')).join('');
      if (/^https?:\/\//i.test(url)) out.add(url);
    }
  }

  for (const m of html.matchAll(/https?:\/\/[^\s"'`<>\\]+\.(?:m3u8|mp4)(?:\?[^\s"'`<>\\]*)?/gi)) {
    out.add(m[0]);
  }

  return [...out];
}

function renderFawaBanner() {
  const banner = document.getElementById('fawaModeBanner');
  if (!banner) return;

  if (settings.fawaApiUrl) {
    banner.className = 'note ok';
    banner.innerHTML = `
      <span class="grow"><b>Server connected.</b> <span class="truncate">${escapeHtml(settings.fawaApiUrl)}</span></span>
      <a href="${escapeAttr(settings.fawaApiUrl)}/api/v1/playlist.m3u" target="_blank" rel="noopener">M3U playlist</a>
    `;
  } else {
    banner.className = 'note warn';
    banner.innerHTML = `
      <span class="grow"><b>Browser mode.</b> The schedule loads through public relays and matches may not play. Connect your own server in Settings for reliable playback.</span>
      <button type="button" class="btn small" onclick="openSettingsModal()">Open settings</button>
    `;
  }
}

async function loadFawaSports(forceRefresh = false) {
  renderFawaBanner();
  const loader = document.getElementById('fawaLoader');
  const errorBox = document.getElementById('fawaErrorBox');
  const gridM = document.getElementById('gridFawaMatches');
  const gridN = document.getElementById('gridFawaNews');

  if (loader) loader.classList.remove('hidden');
  if (errorBox) errorBox.classList.add('hidden');
  if (gridM) gridM.innerHTML = '';
  if (gridN) gridN.innerHTML = '';

  try {
    if (settings.fawaApiUrl) {
      // Mode A: Connected to fawanews-api
      const headers = settings.fawaApiKey ? { 'x-api-key': settings.fawaApiKey } : {};
      const q = forceRefresh ? '&refresh=true' : '';
      const [mRes, nRes] = await Promise.all([
        fetch(`${settings.fawaApiUrl}/api/v1/matches?limit=200${q}`, { headers }),
        fetch(`${settings.fawaApiUrl}/api/v1/news`, { headers }).catch(() => null)
      ]);
      if (!mRes.ok) throw new Error(`Fawa API responded HTTP ${mRes.status}`);
      const mData = await mRes.json();
      const nData = nRes && nRes.ok ? await nRes.json() : { items: [] };
      fawaMatches = mData.items || [];
      fawaNews = nData.items || [];
    } else {
      // Mode B: Direct Browser Fallback via CORS Proxy Cascade
      const loaderText = document.getElementById('fawaLoaderText');
      if (loaderText) loaderText.textContent = 'Fetching fawanews.sc via CORS proxy...';
      const html = await fetchHtmlViaCorsCascade('http://www.fawanews.sc/');
      const parsed = parseFawaHomepage(html);
      fawaMatches = parsed.matches;
      fawaNews = parsed.news;
    }

    fawaMap.clear();
    const leagueCounts = new Map();
    for (const m of fawaMatches) {
      fawaMap.set(m.slug, m);
      if (m.league) leagueCounts.set(m.league, (leagueCounts.get(m.league) || 0) + 1);
    }
    fawaLeagues = [...leagueCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);

    fawaLoaded = true;
    const badge = document.getElementById('badgeFawaCount');
    if (badge) badge.textContent = fawaMatches.length;
    renderChipsBar();
    renderFawaContent();
  } catch (err) {
    console.error('Fawa load error:', err);
    const errMsg = document.getElementById('fawaErrorMsg');
    if (errMsg) {
      errMsg.textContent = settings.fawaApiUrl
        ? `Could not reach ${settings.fawaApiUrl} (${err.message}). Check if the server is running and uses HTTPS if this page is on HTTPS.`
        : `Direct browser fetch failed (${err.message}). Public CORS proxies may be rate-limited — try retrying or connect your own fawanews-api in Settings.`;
    }
    if (errorBox) errorBox.classList.remove('hidden');
  } finally {
    if (loader) loader.classList.add('hidden');
  }
}

function setFawaSubTab(sub) {
  fawaSubTab = sub;
  const btnM = document.getElementById('btnFawaMatches');
  const btnN = document.getElementById('btnFawaNews');

  if (btnM) btnM.setAttribute('aria-pressed', String(sub === 'matches'));
  if (btnN) btnN.setAttribute('aria-pressed', String(sub === 'news'));
  renderFawaContent();
}

function renderFawaContent() {
  const gridM = document.getElementById('gridFawaMatches');
  const gridN = document.getElementById('gridFawaNews');
  if (!gridM || !gridN) return;
  const q = (searchQuery || '').toLowerCase();

  if (fawaSubTab === 'matches') {
    gridM.classList.remove('hidden');
    gridN.classList.add('hidden');

    const list = fawaMatches.filter((m) => {
      if (fawaActiveLeague && m.league !== fawaActiveLeague) return false;
      if (q && !`${m.title} ${m.league}`.toLowerCase().includes(q)) return false;
      return true;
    });

    if (!list.length) {
      gridM.innerHTML = `<div class="empty" style="grid-column:1/-1"><h3>No matches found</h3><p>Try another league or clear the search.</p></div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    for (const m of list) {
      const ko = formatKickoff(m.kickoff, m.time);
      const card = document.createElement('div');
      card.className = 'fixture';
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.setAttribute('data-match-slug', m.slug);

      card.innerHTML = `
        <div class="kick${ko.isLive ? ' is-live' : ''}">${ko.isLive ? '<span class="live">LIVE</span>' : escapeHtml(ko.label)}</div>
        <div>
          <h3>${escapeHtml(m.title)}</h3>
          <div class="league">${escapeHtml(m.league || 'Sports')}</div>
        </div>
        <span class="go">${icon('chevron')}</span>
      `;
      frag.appendChild(card);
    }
    gridM.innerHTML = '';
    gridM.appendChild(frag);
  } else {
    gridM.classList.add('hidden');
    gridN.classList.remove('hidden');

    const list = fawaNews.filter((n) => !q || n.title.toLowerCase().includes(q));
    if (!list.length) {
      gridN.innerHTML = `<div class="empty" style="grid-column:1/-1"><h3>No headlines found</h3></div>`;
      return;
    }
    gridN.innerHTML = list.map((n) => `
      <a href="${escapeAttr(n.url)}" target="_blank" rel="noopener">
        <h3>${escapeHtml(n.title)}</h3>
        <span>Open article ${icon('external', 'sm')}</span>
      </a>
    `).join('');
  }
}
