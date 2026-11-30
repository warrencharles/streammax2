// ==========================================================================
// Real quality switcher. Options come from the stream's own levels:
//   HLS  -> hls.js levels   DASH -> Shaka variant tracks
// Only resolutions that actually exist are offered (no SD/HD/FHD placeholders).
// Single-level, MPEG-TS and native streams get no switcher, only a resolution readout.
// ==========================================================================
const QUALITY_PREF_KEY = 'ptv_quality_pref'; // 'auto' or a height such as 720
let qualityState = { kind: null, options: [], selected: 'auto', api: null, activeHeight: 0 };

function getQualityPref() {
  try {
    const v = localStorage.getItem(QUALITY_PREF_KEY);
    return v && v !== 'auto' && Number(v) > 0 ? Number(v) : 'auto';
  } catch { return 'auto'; }
}
function setQualityPref(v) { try { localStorage.setItem(QUALITY_PREF_KEY, String(v)); } catch { } }

// items: [{ height, bitrate, ref }] -> one option per resolution (highest bitrate wins), best first
function buildQualityOptions(items) {
  const byKey = new Map();
  for (const it of items) {
    const height = Number(it.height) || 0;
    const bitrate = Number(it.bitrate) || 0;
    const key = height ? `h${height}` : (bitrate ? `b${Math.round(bitrate / 100000)}` : null);
    if (!key) continue;
    const prev = byKey.get(key);
    if (!prev || bitrate > prev.bitrate) {
      byKey.set(key, { key, height, bitrate, ref: it.ref, label: height ? `${height}p` : `${Math.round(bitrate / 1000)} kbps` });
    }
  }
  return [...byKey.values()].sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));
}

// Best option not above the preferred height; if all are higher, the lowest one.
function pickClosestOption(options, prefHeight) {
  const withH = options.filter((o) => o.height);
  if (!withH.length) return null;
  const le = withH.filter((o) => o.height <= prefHeight);
  return le.length ? le[0] : withH[withH.length - 1];
}

function renderQualityUi() {
  const wrap = document.getElementById('qualityWrap');
  const box = document.getElementById('qualityPills');
  if (!wrap || !box) return;
  box.innerHTML = '';
  if (qualityState.options.length < 2) { wrap.classList.add('hidden'); return; }
  wrap.classList.remove('hidden');

  const mk = (label, active, onClick, height) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(active));
    b.innerHTML = `${height ? qualityBars(height) : ''}<span>${label}</span>`;
    b.onclick = onClick;
    box.appendChild(b);
  };
  const autoLabel = qualityState.selected === 'auto' && qualityState.activeHeight ? `Auto ${qualityState.activeHeight}p` : 'Auto';
  mk(autoLabel, qualityState.selected === 'auto', () => selectQuality('auto'), 0);
  for (const o of qualityState.options) mk(o.label, qualityState.selected === o.key, () => selectQuality(o.key), o.height);
}

function selectQuality(key, { remember = true } = {}) {
  const st = qualityState;
  if (!st.api) return;
  try {
    if (key === 'auto') {
      st.api.setAuto();
      st.selected = 'auto';
      if (remember) setQualityPref('auto');
    } else {
      const opt = st.options.find((o) => o.key === key);
      if (!opt) return;
      st.api.setOption(opt);
      st.selected = opt.key;
      if (remember && opt.height) setQualityPref(opt.height);
    }
  } catch (e) { console.warn('quality switch failed', e); }
  renderQualityUi();
}

function applyPreferredQuality() {
  const pref = getQualityPref();
  if (pref === 'auto') return;
  const opt = pickClosestOption(qualityState.options, pref);
  if (opt) selectQuality(opt.key, { remember: false });
}

function clearQualityUi() {
  qualityState = { kind: null, options: [], selected: 'auto', api: null, activeHeight: 0 };
  const wrap = document.getElementById('qualityWrap');
  if (wrap) wrap.classList.add('hidden');
  const box = document.getElementById('qualityPills');
  if (box) box.innerHTML = '';
  const res = document.getElementById('playerResolution');
  if (res) { res.textContent = ''; res.classList.add('hidden'); }
}

// ---- hls.js ----
function initQualityHls(hls) {
  const options = buildQualityOptions((hls.levels || []).map((l, i) => ({ height: l.height, bitrate: l.bitrate, ref: i })));
  qualityState = {
    kind: 'hls', options, selected: 'auto', activeHeight: 0,
    api: {
      setAuto: () => { hls.currentLevel = -1; },
      setOption: (o) => { hls.currentLevel = o.ref; }
    }
  };
  hls.on(Hls.Events.LEVEL_SWITCHED, (_e, d) => {
    if (qualityState.kind !== 'hls') return;
    const lvl = hls.levels && hls.levels[d.level];
    qualityState.activeHeight = lvl ? lvl.height || 0 : 0;
    if (qualityState.selected === 'auto') renderQualityUi();
  });
  renderQualityUi();
  applyPreferredQuality();
}

// ---- Shaka (DASH) ----
function initQualityShaka(player) {
  const readTracks = () => player.getVariantTracks();
  const build = () => {
    const tracks = readTracks();
    return buildQualityOptions(tracks.map((t) => ({ height: t.height, bitrate: t.bandwidth, ref: t })));
  };
  qualityState = {
    kind: 'dash', options: build(), selected: 'auto', activeHeight: 0,
    api: {
      setAuto: () => player.configure('abr.enabled', true),
      setOption: (o) => {
        const tracks = readTracks();
        const active = tracks.find((t) => t.active);
        const same = tracks.filter((t) => t.height === o.height);
        const pick = (active && same.filter((t) => t.language === active.language).sort((a, b) => b.bandwidth - a.bandwidth)[0])
          || same.sort((a, b) => b.bandwidth - a.bandwidth)[0] || o.ref;
        player.configure('abr.enabled', false);
        player.selectVariantTrack(pick, true);
      }
    }
  };
  const onChange = () => {
    if (qualityState.kind !== 'dash') return;
    const a = readTracks().find((t) => t.active);
    qualityState.activeHeight = a ? a.height || 0 : 0;
    if (qualityState.selected === 'auto') renderQualityUi();
  };
  player.addEventListener('adaptation', onChange);
  player.addEventListener('variantchanged', onChange);
  renderQualityUi();
  applyPreferredQuality();
}

// Readout of the resolution that is actually on screen (works for every stream type).
function updateResolutionReadout(video) {
  const el = document.getElementById('playerResolution');
  if (!el || !video) return;
  const h = video.videoHeight || 0;
  if (!h) { el.classList.add('hidden'); return; }
  el.textContent = `${video.videoWidth}×${h}`;
  el.classList.remove('hidden');
}
