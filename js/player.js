// ==========================================================================
// Video & Media Player Engine (HLS.js, MPEG-TS & Shaka Player for DASH/ClearKey)
// ==========================================================================

let hlsInstance = null;
let mpegtsInstance = null;
let shakaInstance = null;
let activePlayerContext = null; // { type: 'prince'|'fawa', id, title, subtitle, streams: [{url, label, proxyUrl, type, drm, token}], index, isEmbed, slug }

// Install Shaka polyfills early
if (typeof window !== 'undefined' && window.shaka) {
  try { window.shaka.polyfill.installAll(); } catch { }
}

async function openPrincePlayer(ch) {
  addRecent(ch.id);

  activePlayerContext = {
    type: 'prince',
    id: ch.id,
    title: ch.name,
    subtitle: `${ch.countryName || ch.country || 'Global'} • ${(ch.categories || ['General']).join(', ')}`,
    streams: (ch.streams || []).map((s, i) => ({
      url: s.proxyUrl || s.url,
      rawUrl: s.url,
      label: s.title || `Stream ${i + 1}`,
      type: s.type || ch.type || 'hls',
      drm: s.drm || null,
      token: s.token || null,
      headers: s.headers || null,
      referrer: s.referrer || '',
      userAgent: s.userAgent || ''
    })),
    index: 0,
    isEmbed: false,
    channel: ch
  };

  setupPlayerModalChrome();
  startNowPlaying(ch);

  // If this channel needs dynamic stream resolution from /api/channels/:id/stream
  if (ch.resolveUrl || (!activePlayerContext.streams.length && ch.id)) {
    showPlayerLoading(`Resolving stream for ${ch.name}...`);
    try {
      const resolved = await resolveChannelStream(ch.id);
      activePlayerContext.streams = [{
        url: resolved.url || resolved.proxyUrl,
        rawUrl: resolved.source || resolved.url,
        label: resolved.type === 'dash' ? 'DASH (ClearKey)' : 'HD',
        type: resolved.type || 'hls',
        drm: resolved.drm || null,
        token: resolved.token || null,
        headers: resolved.headers || null
      }];
      renderPlayerStreamPills();
      playContextStream(0);
    } catch (err) {
      showPlayerError(
        'Stream Resolution Failed',
        err.message || 'Could not resolve channel stream. Check if session token is needed.'
      );
    }
    return;
  }

  playContextStream(0);
}

async function resolveChannelStream(channelId) {
  const base = settings.princeApiUrl || '';
  const token = settings.princeSessionToken || '';
  const headers = {};
  if (token) headers['x-ptv-token'] = token;
  if (settings.princeApiKey) headers['x-api-key'] = settings.princeApiKey;

  const res = await fetch(`${base}/api/channels/${encodeURIComponent(channelId)}/stream`, { headers });
  const data = await res.json();
  if (!res.ok) {
    const msg = (data.error || 'Stream unavailable') + (data.hint ? ` — ${data.hint}` : '');
    throw new Error(msg);
  }
  return data;
}

async function openFawaPlayer(match) {
  activePlayerContext = {
    type: 'fawa',
    slug: match.slug,
    title: match.title,
    subtitle: match.league || 'Fawa Sports',
    streams: [],
    index: 0,
    isEmbed: false
  };

  setupPlayerModalChrome();
  showPlayerLoading('Extracting match streams...');

  try {
    if (settings.fawaApiUrl) {
      const headers = settings.fawaApiKey ? { 'x-api-key': settings.fawaApiKey } : {};
      const res = await fetch(`${settings.fawaApiUrl}/api/v1/matches/${encodeURIComponent(match.slug)}/streams`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      activePlayerContext.streams = (data.streams || []).map((s, i) => ({
        url: s.proxyUrl || s.url,
        rawUrl: s.url,
        label: s.label || `CH ${i + 1}`,
        type: 'hls'
      }));
    } else {
      const html = await fetchHtmlViaCorsCascade(match.url);
      const urls = parseFawaStreams(html);
      activePlayerContext.streams = urls.map((u, i) => ({
        url: u,
        rawUrl: u,
        label: `CH ${i + 1}`,
        type: 'hls'
      }));
    }

    if (!activePlayerContext.streams.length) {
      throw new Error('No playable stream links were found on this match page yet.');
    }

    renderPlayerStreamPills();
    playContextStream(0);
  } catch (err) {
    showPlayerError(
      'Could Not Extract Streams',
      err.message || 'No streams available for this match yet.'
    );
  }
}

function setupPlayerModalChrome() {
  const ctx = activePlayerContext;
  document.getElementById('playerTitle').textContent = ctx.title;
  document.getElementById('playerSubtitle').textContent = ctx.subtitle;

  const icon = document.getElementById('playerHeaderIcon');
  icon.className = ctx.type === 'fawa'
    ? 'w-8 h-8 rounded-lg bg-fawa-500/20 text-fawa-400 flex items-center justify-center shrink-0'
    : 'w-8 h-8 rounded-lg bg-brand-500/20 text-brand-400 flex items-center justify-center shrink-0';
  icon.innerHTML = ctx.type === 'fawa'
    ? '<i class="fa-solid fa-futbol text-xs"></i>'
    : '<i class="fa-solid fa-tv text-xs"></i>';

  // Embed button only when Fawa API URL is configured
  const btnEmbed = document.getElementById('btnEmbedToggle');
  btnEmbed.classList.toggle('hidden', !(ctx.type === 'fawa' && settings.fawaApiUrl));
  btnEmbed.querySelector('span').textContent = 'Embed Player';

  // Favorite button only for Prince TV
  const btnFav = document.getElementById('btnModalFav');
  btnFav.classList.toggle('hidden', ctx.type !== 'prince');
  if (ctx.type === 'prince') updateModalFavIcon();

  renderPlayerStreamPills();
  document.getElementById('playerModal').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function renderPlayerStreamPills() {
  const ctx = activePlayerContext;
  const wrap = document.getElementById('streamPillsWrap');
  const container = document.getElementById('streamPills');
  container.innerHTML = '';

  if (!ctx || ctx.streams.length <= 1) {
    wrap.classList.add('hidden');
    return;
  }

  wrap.classList.remove('hidden');
  ctx.streams.forEach((s, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const active = i === ctx.index;
    btn.className = `px-3 py-1 rounded-lg text-xs font-semibold transition ${active ? 'bg-brand-500 text-white shadow' : 'bg-slate-800 text-slate-300 hover:text-white'
      }`;
    btn.textContent = s.label;
    btn.onclick = () => {
      ctx.tried = new Set();
      playContextStream(i);
    };
    container.appendChild(btn);
  });
}

// Every playback attempt gets a unique session id. Any callback that belongs to an
// older attempt (destroyed HLS/Shaka instance, stale <video> handlers, old timers)
// is ignored, which stops ghost errors from skipping healthy streams.
let playSession = 0;
let watchdogTimer = null;
let stallTimer = null;
let videoListeners = [];

const STARTUP_TIMEOUT_MS = 20000;   // no first frame within this -> failover
const MIDSTREAM_STALL_MS = 25000;   // frozen this long mid-stream -> failover

function clearTimers() {
  if (watchdogTimer) { clearTimeout(watchdogTimer); watchdogTimer = null; }
  if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
}

function removeVideoListeners() {
  const video = document.getElementById('videoEl');
  if (video) for (const [ev, fn] of videoListeners) video.removeEventListener(ev, fn);
  videoListeners = [];
  if (video) {
    video.onerror = null;
    video.onloadedmetadata = null;
    video.oncanplay = null;
  }
}

function teardownMedia() {
  playSession++; // invalidate every in-flight callback
  clearTimers();
  removeVideoListeners();
  resetQualitySwitcher();

  if (hlsInstance) { try { hlsInstance.destroy(); } catch { } hlsInstance = null; }
  if (mpegtsInstance) { try { mpegtsInstance.destroy(); } catch { } mpegtsInstance = null; }
  if (shakaInstance) { try { shakaInstance.destroy(); } catch { } shakaInstance = null; }

  const video = document.getElementById('videoEl');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  const iframe = document.getElementById('iframeEl');
  if (iframe) iframe.src = 'about:blank';
}

// ==================== REAL QUALITY SWITCHER (HLS & DASH) ====================
let qualityState = { mode: null, options: [], selected: 'auto', liveHeight: 0, liveBitrate: 0 };

function formatQualityTier(height, bitrate) {
  const h = Number(height) || 0;
  const b = Number(bitrate) || 0;
  if (h >= 2160) return { tier: '4K', label: `4K (${h}p)`, badge: `4K ${h}p`, order: h };
  if (h >= 1440) return { tier: '2K', label: `2K (${h}p)`, badge: `2K ${h}p`, order: h };
  if (h >= 1080) return { tier: 'FHD', label: `FHD (${h}p)`, badge: `FHD ${h}p`, order: h };
  if (h >= 720) return { tier: 'HD', label: `HD (${h}p)`, badge: `HD ${h}p`, order: h };
  if (h >= 360) return { tier: 'SD', label: `SD (${h}p)`, badge: `SD ${h}p`, order: h };
  if (h > 0) return { tier: 'SD', label: `SD (${h}p)`, badge: `${h}p`, order: h };
  if (b >= 4000000) return { tier: 'FHD', label: `FHD (${(b / 1e6).toFixed(1)}M)`, badge: 'FHD', order: 1080 };
  if (b >= 1800000) return { tier: 'HD', label: `HD (${(b / 1e6).toFixed(1)}M)`, badge: 'HD', order: 720 };
  if (b > 0) return { tier: 'SD', label: `SD (${Math.round(b / 1e3)}k)`, badge: 'SD', order: 480 };
  return null;
}

function resetQualitySwitcher() {
  qualityState = { mode: null, options: [], selected: 'auto', liveHeight: 0, liveBitrate: 0 };
  const wrap = document.getElementById('qualityPillsWrap');
  const pills = document.getElementById('qualityPills');
  const badge = document.getElementById('playerQualityBadge');
  const hint = document.getElementById('qualityActiveHint');
  if (wrap) wrap.classList.add('hidden');
  if (pills) pills.innerHTML = '';
  if (badge) { badge.classList.add('hidden'); badge.textContent = ''; }
  if (hint) hint.textContent = '';
}

function updateQualityBadge(height, bitrate) {
  const info = formatQualityTier(height, bitrate);
  const badge = document.getElementById('playerQualityBadge');
  if (badge && info) {
    badge.textContent = info.badge;
    badge.classList.remove('hidden');
  }
  const hint = document.getElementById('qualityActiveHint');
  if (hint && info) {
    hint.textContent = qualityState.selected === 'auto' ? `Auto • ${info.badge}` : info.badge;
  }
}

function renderQualityPills() {
  const wrap = document.getElementById('qualityPillsWrap');
  const container = document.getElementById('qualityPills');
  if (!wrap || !container) return;
  container.innerHTML = '';

  // Only show when stream genuinely provides 2 or more distinct quality levels
  if (qualityState.options.length < 2) {
    wrap.classList.add('hidden');
    return;
  }

  wrap.classList.remove('hidden');

  const makeBtn = (id, label) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const active = qualityState.selected === id;
    btn.className = `px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
      active
        ? 'bg-brand-500 text-white shadow'
        : 'bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700'
    }`;
    btn.textContent = label;
    btn.onclick = () => selectQuality(id);
    return btn;
  };

  container.appendChild(makeBtn('auto', 'Auto'));
  for (const opt of qualityState.options) {
    container.appendChild(makeBtn(opt.id, opt.label));
  }
  updateQualityBadge(qualityState.liveHeight, qualityState.liveBitrate);
}

function setupHlsQualities(hls) {
  const levels = hls.levels || [];
  const byKey = new Map();

  levels.forEach((lvl, idx) => {
    // Skip audio-only or broken/empty levels
    if (!lvl.height && !lvl.bitrate) return;
    if (!lvl.height && lvl.videoCodec === undefined && lvl.bitrate < 200000) return;

    const info = formatQualityTier(lvl.height, lvl.bitrate);
    if (!info) return;

    // Deduplicate identical resolutions, keeping highest bitrate variant
    const key = lvl.height ? `h:${lvl.height}` : `b:${Math.round(lvl.bitrate / 250000)}`;
    const prev = byKey.get(key);
    if (!prev || (lvl.bitrate || 0) > prev.bitrate) {
      byKey.set(key, {
        id: `hls:${idx}`,
        levelIndex: idx,
        height: lvl.height || 0,
        bitrate: lvl.bitrate || 0,
        label: info.label,
        order: info.order
      });
    }
  });

  qualityState.mode = 'hls';
  qualityState.selected = 'auto';
  qualityState.options = [...byKey.values()].sort((a, b) => a.order - b.order || a.bitrate - b.bitrate);
  renderQualityPills();
}

function setupShakaQualities(player) {
  const tracks = (player.getVariantTracks ? player.getVariantTracks() : []) || [];
  const byKey = new Map();

  tracks.forEach((t) => {
    if (!t.height && !t.bandwidth) return;
    if (!t.height && !t.videoCodec) return;

    const info = formatQualityTier(t.height, t.bandwidth);
    if (!info) return;

    const key = t.height ? `h:${t.height}` : `b:${Math.round(t.bandwidth / 250000)}`;
    const prev = byKey.get(key);
    if (!prev || (t.bandwidth || 0) > prev.bitrate) {
      byKey.set(key, {
        id: `shaka:${t.id}`,
        track: t,
        height: t.height || 0,
        bitrate: t.bandwidth || 0,
        label: info.label,
        order: info.order
      });
    }
  });

  qualityState.mode = 'shaka';
  qualityState.selected = 'auto';
  qualityState.options = [...byKey.values()].sort((a, b) => a.order - b.order || a.bitrate - b.bitrate);
  const active = tracks.find((t) => t.active);
  if (active) {
    qualityState.liveHeight = active.height || 0;
    qualityState.liveBitrate = active.bandwidth || 0;
  }
  renderQualityPills();
}

function selectQuality(id) {
  qualityState.selected = id;

  if (qualityState.mode === 'hls' && hlsInstance) {
    if (id === 'auto') {
      hlsInstance.currentLevel = -1;
      showToast('Quality set to Auto', 'info');
    } else {
      const opt = qualityState.options.find((o) => o.id === id);
      if (opt) {
        hlsInstance.currentLevel = opt.levelIndex;
        qualityState.liveHeight = opt.height;
        qualityState.liveBitrate = opt.bitrate;
        showToast(`Quality switched to ${opt.label}`, 'success');
      }
    }
  } else if (qualityState.mode === 'shaka' && shakaInstance) {
    if (id === 'auto') {
      shakaInstance.configure({ abr: { enabled: true } });
      showToast('Quality set to Auto', 'info');
    } else {
      const opt = qualityState.options.find((o) => o.id === id);
      if (opt && opt.track) {
        shakaInstance.configure({ abr: { enabled: false } });
        shakaInstance.selectVariantTrack(opt.track, true);
        qualityState.liveHeight = opt.height;
        qualityState.liveBitrate = opt.bitrate;
        showToast(`Quality switched to ${opt.label}`, 'success');
      }
    }
  }

  renderQualityPills();
}

function buildProxyUrl(targetUrl, referrer, userAgent) {
  let u = `/api/proxy?url=${encodeURIComponent(targetUrl)}`;
  if (referrer) u += `&ref=${encodeURIComponent(referrer)}`;
  if (userAgent) u += `&ua=${encodeURIComponent(userAgent)}`;
  return u;
}

function streamKind(stream) {
  const raw = stream.rawUrl || stream.url || '';
  if (stream.type === 'dash' || /\.mpd(\?|$)/i.test(raw)) return 'dash';
  if (/\.(ts|flv)(\?|$)/i.test(raw) && !/\.m3u8/i.test(raw)) return 'ts';
  return 'hls';
}

// Starts one attempt. `forceProxy` is only set by the failover logic.
async function playContextStream(index, forceProxy = false) {
  const ctx = activePlayerContext;
  if (!ctx || !ctx.streams[index]) return;
  ctx.index = index;
  renderPlayerStreamPills();

  if (ctx.isEmbed && ctx.type === 'fawa' && settings.fawaApiUrl) {
    loadFawaEmbed(ctx.slug, index);
    return;
  }

  const stream = ctx.streams[index];
  const sourceUrl = stream.url || stream.rawUrl || '';
  const isHttpsPage = window.location.protocol === 'https:';
  const isAlreadyProxied = sourceUrl.includes('/api/proxy') || sourceUrl.includes('/api/v1/stream/');
  const canProxy = window.location.protocol !== 'file:';
  const requiresHeaderProxy = Boolean(stream.referrer || stream.userAgent);
  const needsProxy = !isAlreadyProxied && canProxy && (
    forceProxy || requiresHeaderProxy || (isHttpsPage && /^http:\/\//i.test(sourceUrl))
  );

  const url = needsProxy ? buildProxyUrl(sourceUrl, stream.referrer, stream.userAgent) : sourceUrl;
  stream._proxied = Boolean(needsProxy || isAlreadyProxied);

  ctx.tried = ctx.tried || new Set();
  ctx.tried.add(`${index}:${stream._proxied ? 'p' : 'd'}`);

  teardownMedia();            // bumps playSession
  const sid = playSession;    // this attempt's id
  const alive = () => sid === playSession && activePlayerContext === ctx;
  const fail = (reason, detail) => { if (alive()) handleStreamFailure(reason, detail); };

  const video = document.getElementById('videoEl');
  const iframe = document.getElementById('iframeEl');
  video.classList.remove('hidden');
  iframe.classList.add('hidden');
  document.getElementById('playerError').classList.add('hidden');
  document.getElementById('tapToPlayOverlay').classList.add('hidden');
  showPlayerLoading(stream._proxied ? `Connecting via HTTPS proxy (${stream.label})...` : `Connecting to ${stream.label}...`);

  const kind = streamKind(stream);
  document.getElementById('playerStreamStatus').textContent =
    `Playing ${stream.label} (${index + 1}/${ctx.streams.length})${stream._proxied ? ' • HTTPS Proxy' : ''}`;
  document.getElementById('playerProtocolBadge').textContent = kind === 'dash'
    ? (stream._proxied ? 'DASH PROXY' : 'DASH')
    : (stream._proxied ? 'HTTPS PROXY' : (/^https:\/\//i.test(sourceUrl) ? 'HTTPS' : 'HTTP'));

  video.muted = true;
  video.playsInline = true;
  document.getElementById('btnUnmute').classList.remove('hidden');

  // ---- Real "is it playing?" detection (replaces trusting MANIFEST_PARSED) ----
  const on = (ev, fn) => { video.addEventListener(ev, fn); videoListeners.push([ev, fn]); };
  const markPlaying = () => {
    if (!alive()) return;
    clearTimers();
    hidePlayerLoading();
    document.getElementById('playerError').classList.add('hidden');
    if (ctx.channel) markChannelHealth(ctx.channel.id, true);
  };
  on('playing', markPlaying);
  const syncVideoDims = () => {
    if (!alive()) return;
    if (video.videoHeight > 0) {
      qualityState.liveHeight = video.videoHeight;
      updateQualityBadge(video.videoHeight, qualityState.liveBitrate);
    }
  };
  on('loadedmetadata', syncVideoDims);
  on('resize', syncVideoDims);
  on('timeupdate', () => { if (alive() && stallTimer) { clearTimeout(stallTimer); stallTimer = null; } });
  on('waiting', () => {
    if (!alive() || stallTimer || watchdogTimer) return;
    stallTimer = setTimeout(() => { stallTimer = null; fail('stalled', 'Stream froze and did not recover.'); }, MIDSTREAM_STALL_MS);
  });
  on('error', () => {
    const code = video.error && video.error.code;
    if (code === 3 && hlsInstance) return; // decode errors are handled by hls.js recovery
    if (!hlsInstance && !shakaInstance && !mpegtsInstance && video.getAttribute('src')) {
      fail('offline', 'Direct media playback failed.');
    }
  });
  watchdogTimer = setTimeout(() => {
    watchdogTimer = null;
    if (alive() && video.paused && video.readyState < 3) fail('timeout', 'Stream did not start in time.');
    else if (alive() && !video.paused && video.currentTime === 0 && video.readyState < 3) fail('timeout', 'Stream did not start in time.');
  }, STARTUP_TIMEOUT_MS);

  // ==================== DASH (Shaka) ====================
  if (kind === 'dash') {
    if (!(window.shaka && shaka.Player.isBrowserSupported())) {
      return fail('unsupported', 'This browser does not support MPEG-DASH / MediaSource.');
    }
    try {
      shaka.polyfill.installAll();
      const player = new shaka.Player();
      shakaInstance = player;
      await player.attach(video);
      if (!alive()) { try { player.destroy(); } catch { } return; }

      const cfg = {
        manifest: { dash: { ignoreMinBufferTime: true }, retryParameters: { maxAttempts: 3, baseDelay: 300, backoffFactor: 2, timeout: 15000 } },
        streaming: {
          bufferingGoal: 10, rebufferingGoal: 2, bufferBehind: 30, jumpLargeGaps: true, stallEnabled: true,
          retryParameters: { maxAttempts: 4, baseDelay: 300, backoffFactor: 2, timeout: 15000 }
        }
      };
      if (stream.drm) cfg.drm = { clearKeys: stream.drm };
      player.configure(cfg);

      if (stream.token) {
        player.getNetworkingEngine().registerRequestFilter((_type, req) => {
          try {
            const u = new URL(req.uris[0]);
            if (!u.searchParams.has('token')) { u.searchParams.set('token', stream.token); req.uris[0] = u.href; }
          } catch { }
        });
      }

      player.addEventListener('error', (event) => {
        const d = event.detail || {};
        console.error('Shaka error:', d);
        if (d.severity !== undefined && d.severity !== 2) return; // only CRITICAL errors end playback
        if (d.code === 6001 || d.code === 6002 || d.code === 6007) fail('drm_error', 'DRM ClearKey rejected. Check session token.');
        else fail('dash_error', d.message || `DASH playback error ${d.code || ''}`);
      });

      player.addEventListener('adaptation', () => {
        if (!alive()) return;
        const active = (player.getVariantTracks() || []).find((t) => t.active);
        if (active) {
          qualityState.liveHeight = active.height || 0;
          qualityState.liveBitrate = active.bandwidth || 0;
          updateQualityBadge(qualityState.liveHeight, qualityState.liveBitrate);
        }
      });

      await player.load(url);
      if (!alive()) return;
      setupShakaQualities(player);
      attemptPlay(video);
    } catch (err) {
      fail('dash_load_failed', (err && err.message) || 'Shaka failed to load DASH stream');
    }
    return;
  }

  // ==================== HLS (hls.js / native) ====================
  if (kind === 'hls') {
    if (window.Hls && Hls.isSupported()) {
      let mediaRecoveries = 0;
      const hls = new Hls({
        lowLatencyMode: false,
        enableWorker: true,
        liveSyncDurationCount: 3,
        manifestLoadingTimeOut: 10000,
        manifestLoadingMaxRetry: 2,
        levelLoadingTimeOut: 10000,
        levelLoadingMaxRetry: 3,
        fragLoadingTimeOut: 15000,
        fragLoadingMaxRetry: 3,
        xhrSetup: (xhr) => {
          if (stream.headers) {
            for (const [k, v] of Object.entries(stream.headers)) { try { xhr.setRequestHeader(k, v); } catch { } }
          }
        }
      });
      hlsInstance = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (!alive()) return;
        setupHlsQualities(hls);
        attemptPlay(video);
      });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_ev, data) => {
        if (!alive()) return;
        const lvl = hls.levels && hls.levels[data.level];
        if (lvl) {
          qualityState.liveHeight = lvl.height || 0;
          qualityState.liveBitrate = lvl.bitrate || 0;
          updateQualityBadge(qualityState.liveHeight, qualityState.liveBitrate);
        }
      });
      hls.on(Hls.Events.FRAG_PARSING_METADATA, (_e, d) => { if (alive()) onStreamMetadata(d.samples); });
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (!alive() || !data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          mediaRecoveries++;
          if (mediaRecoveries === 2) { try { hls.swapAudioCodec(); } catch { } }
          if (mediaRecoveries <= 3) { hls.recoverMediaError(); return; }
          return fail('media_error', 'Stream codec could not be decoded.');
        }
        const code = data.response ? data.response.code : 0;
        if (code === 403 || code === 401) fail('cors_403', 'Upstream CDN rejected the request (HTTP 403 / Referer required).');
        else if (code === 404 || code === 410) fail('offline', `Stream returned HTTP ${code} (offline).`);
        else fail('cors_or_network', 'Network or CORS error while loading HLS stream.');
      });
      hls.loadSource(url);
      hls.attachMedia(video);
      return;
    }
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url;
      video.onloadedmetadata = () => { if (alive()) attemptPlay(video); };
      video.onerror = () => fail('offline', 'Native HLS playback failed.');
      return;
    }
    return fail('unsupported', 'This browser cannot play HLS streams.');
  }

  // ==================== MPEG-TS / FLV ====================
  if (window.mpegts && mpegts.isSupported()) {
    const player = mpegts.createPlayer({ type: /\.flv/i.test(sourceUrl) ? 'flv' : 'mpegts', isLive: true, url });
    mpegtsInstance = player;
    player.attachMediaElement(video);
    player.on(mpegts.Events.ERROR, () => fail('cors_or_network', 'MPEG-TS stream failed to load.'));
    player.load();
    attemptPlay(video);
  } else {
    video.src = url;
    video.oncanplay = () => { if (alive()) attemptPlay(video); };
    video.onerror = () => fail('offline', 'Direct media playback failed.');
  }
}

function attemptPlay(video) {
  const p = video.play();
  if (p && typeof p.catch === 'function') {
    p.catch((e) => {
      // AbortError = we tore the element down on purpose; anything else = autoplay policy
      if (e && e.name === 'AbortError') return;
      document.getElementById('tapToPlayOverlay').classList.remove('hidden');
      hidePlayerLoading();
    });
  }
}

function manualPlayVideo() {
  const video = document.getElementById('videoEl');
  document.getElementById('tapToPlayOverlay').classList.add('hidden');
  video.play().catch(() => { });
}

function unmuteVideo() {
  const video = document.getElementById('videoEl');
  video.muted = false;
  video.volume = 1;
  document.getElementById('btnUnmute').classList.add('hidden');
}

// Failover order for each stream: direct -> HTTPS proxy -> next stream (wrapping).
// Every stream is tried in both modes before the user ever sees an error.
function handleStreamFailure(reason, detail) {
  const ctx = activePlayerContext;
  if (!ctx) return;
  const stream = ctx.streams[ctx.index];
  ctx.tried = ctx.tried || new Set();
  const canProxy = window.location.protocol !== 'file:';
  const failedKey = `${ctx.index}:${stream && stream._proxied ? 'p' : 'd'}`;
  ctx.tried.add(failedKey);
  if (ctx.channel) markChannelHealth(ctx.channel.id, false);
  console.warn(`[player] ${ctx.title} stream ${ctx.index + 1} failed (${failedKey}): ${reason} — ${detail}`);

  // 1) same stream through the proxy (skip when drm/token reason: proxy will not help)
  if (stream && !stream._proxied && canProxy && reason !== 'drm_error' && !ctx.tried.has(`${ctx.index}:p`)) {
    showToast('Direct stream blocked — retrying via HTTPS proxy...', 'info');
    playContextStream(ctx.index, true);
    return;
  }

  // 2) next untried stream, wrapping around
  for (let step = 1; step <= ctx.streams.length; step++) {
    const next = (ctx.index + step) % ctx.streams.length;
    if (next === ctx.index) break;
    if (!ctx.tried.has(`${next}:d`) && !ctx.tried.has(`${next}:p`)) {
      showToast(`Stream ${ctx.index + 1} failed — trying ${ctx.streams[next].label}...`, 'info');
      playContextStream(next);
      return;
    }
  }

  // 3) everything failed
  teardownMedia();
  let title = 'Stream Playback Failed';
  let msg = `${detail || 'All available sources for this channel failed.'} (tried ${ctx.streams.length} source${ctx.streams.length > 1 ? 's' : ''}, direct and via proxy)`;

  if (ctx.type === 'fawa' && !settings.fawaApiUrl) {
    title = 'Fawa CDN Requires Backend Proxy';
    msg = 'FawaNews stream servers block direct browser playback (Referer/Origin/Mixed Content). Connect your fawanews-api URL in Settings or copy the stream URL to play in VLC.';
  } else if (reason === 'drm_error' || /No usable credentials|sessionToken/i.test(detail || '')) {
    title = 'Session Token Required for Premium Stream';
    msg = 'This channel (such as Azam Sports) requires a Prince TV session token. Go to Settings and paste your session token from princetv.online.';
  }
  showPlayerError(title, msg);
}

function toggleFawaEmbedMode(forceEmbed) {
  const ctx = activePlayerContext;
  if (!ctx || ctx.type !== 'fawa' || !settings.fawaApiUrl) return;
  ctx.isEmbed = typeof forceEmbed === 'boolean' ? forceEmbed : !ctx.isEmbed;

  const btn = document.getElementById('btnEmbedToggle');
  btn.querySelector('span').textContent = ctx.isEmbed ? 'HLS Player' : 'Embed Player';

  if (ctx.isEmbed) loadFawaEmbed(ctx.slug, ctx.index);
  else playContextStream(ctx.index);
}

function loadFawaEmbed(slug, index) {
  teardownMedia();
  hidePlayerLoading();
  document.getElementById('playerError').classList.add('hidden');
  document.getElementById('btnUnmute').classList.add('hidden');
  document.getElementById('tapToPlayOverlay').classList.add('hidden');

  const video = document.getElementById('videoEl');
  const iframe = document.getElementById('iframeEl');
  video.classList.add('hidden');
  iframe.classList.remove('hidden');
  iframe.src = `${settings.fawaApiUrl}/embed/${encodeURIComponent(slug)}?i=${index}`;
  document.getElementById('playerStreamStatus').textContent = `Embed Player (CH ${index + 1})`;
  document.getElementById('playerProtocolBadge').textContent = 'EMBED';
}

function showPlayerLoading(msg) {
  document.getElementById('playerLoadingMsg').textContent = msg;
  document.getElementById('playerLoading').classList.remove('hidden');
}

function hidePlayerLoading() {
  document.getElementById('playerLoading').classList.add('hidden');
}

function showPlayerError(title, desc) {
  hidePlayerLoading();
  document.getElementById('btnUnmute').classList.add('hidden');
  document.getElementById('tapToPlayOverlay').classList.add('hidden');
  document.getElementById('playerErrorTitle').textContent = title;
  document.getElementById('playerErrorDesc').textContent = desc;

  const ctx = activePlayerContext;
  const hasNext = ctx && ctx.index + 1 < ctx.streams.length;
  document.getElementById('btnErrNextStream').classList.toggle('hidden', !hasNext);
  document.getElementById('btnErrEmbed').classList.toggle('hidden', !(ctx && ctx.type === 'fawa' && settings.fawaApiUrl));
  document.getElementById('btnErrSettings').classList.toggle('hidden', !(ctx && (ctx.type === 'fawa' && !settings.fawaApiUrl || desc.includes('session token'))));

  document.getElementById('playerError').classList.remove('hidden');
}

function retryCurrentStream() {
  if (!activePlayerContext) return;
  activePlayerContext.tried = new Set();
  const s = activePlayerContext.streams[activePlayerContext.index];
  if (s) s._proxied = false;
  playContextStream(activePlayerContext.index, false);
}

function tryNextStreamManual() {
  if (!activePlayerContext) return;
  activePlayerContext.tried = new Set();
  const next = (activePlayerContext.index + 1) % activePlayerContext.streams.length;
  playContextStream(next);
}

function closePlayerModal() {
  stopNowPlaying();
  teardownMedia();
  document.getElementById('playerModal').classList.add('hidden');
  document.body.style.overflow = '';
  activePlayerContext = null;
}

function copyCurrentStreamUrl() {
  if (!activePlayerContext || !activePlayerContext.streams.length) {
    showToast('No stream URL available', 'warning');
    return;
  }
  const s = activePlayerContext.streams[activePlayerContext.index];
  const text = s.url || s.rawUrl;
  copyText(text);
  showToast('Stream URL copied for VLC', 'success');
}
