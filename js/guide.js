// ==========================================================================
// "What's on now" search: type a programme / event / team and see which of
// the loaded channels are airing it (or about to). Backed by /api/guide.
// ==========================================================================
const guideMatches = new Map();   // catalog channel id -> { title, start, stop, live, guideName }
let guideQuery = '';
let guideTimer = null;
let guideRequestId = 0;
let guideInfo = { total: 0, mapped: 0, state: 'idle' }; // idle | loading | ok | unavailable | error

function guideNormName(s = '') {
  return s.toLowerCase().replace(/\b(hd|sd|tv|channel|live)\b/g, '').replace(/[^a-z0-9]+/g, '');
}
function guideIdKey(s = '') {
  return String(s).split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
}
function guideCountryOf(id = '') {
  const m = /\.([a-z]{2})(?:@|$)/i.exec(id);
  if (!m) return '';
  const c = m[1].toLowerCase();
  return c === 'uk' ? 'gb' : c;
}

let guideIndexKey = -1;
let guideIndex = { byId: new Map(), byName: new Map() };
function buildGuideIndex() {
  if (guideIndexKey === princeAllList.length && guideIndex.byId.size) return guideIndex;
  const byId = new Map();
  const byName = new Map();
  const add = (m, k, id) => { if (!k) return; if (!m.has(k)) m.set(k, []); m.get(k).push(id); };
  for (const ch of princeAllList) {
    add(byId, guideIdKey(ch.id), ch.id);
    add(byName, guideNormName(ch.name), ch.id);
  }
  guideIndex = { byId, byName };
  guideIndexKey = princeAllList.length;
  return guideIndex;
}

function mapGuideResultsToCatalog(results) {
  const { byId, byName } = buildGuideIndex();
  const out = new Map();
  for (const r of results) {
    const gCountry = guideCountryOf(r.id);
    const ids = new Set([...(byId.get(guideIdKey(r.id)) || []), ...(byName.get(guideNormName(r.name)) || [])]);
    for (const cid of ids) {
      const ch = princeMap.get(cid);
      if (!ch) continue;
      const chCountry = (ch.country || '').toLowerCase();
      if (gCountry && chCountry && gCountry !== chCountry) continue; // same name, different country
      const prev = out.get(cid);
      // keep the best entry per channel: live beats upcoming, then earliest start
      if (!prev || (r.live && !prev.live) || (r.live === prev.live && r.start < prev.start)) {
        out.set(cid, { title: r.title, start: r.start, stop: r.stop, live: r.live, guideName: r.name });
      }
    }
  }
  return out;
}

function scheduleGuideSearch(q) {
  clearTimeout(guideTimer);
  guideQuery = q;
  if (!q || q.length < 3) {
    guideRequestId++;
    guideMatches.clear();
    guideInfo = { total: 0, mapped: 0, state: 'idle' };
    updateGuideBanner();
    return;
  }
  guideTimer = setTimeout(() => runGuideSearch(q), 450);
}

async function runGuideSearch(q) {
  if (window.location.protocol === 'file:') return;
  const rid = ++guideRequestId;
  guideInfo = { ...guideInfo, state: 'loading' };
  updateGuideBanner();
  try {
    const res = await fetch(`/api/guide?q=${encodeURIComponent(q)}&hours=6`, { signal: AbortSignal.timeout(45000) });
    if (rid !== guideRequestId) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (rid !== guideRequestId) return;
    if (!data.available) {
      guideMatches.clear();
      guideInfo = { total: 0, mapped: 0, state: 'unavailable' };
    } else {
      guideMatches.clear();
      for (const [k, v] of mapGuideResultsToCatalog(data.results || [])) guideMatches.set(k, v);
      guideInfo = { total: data.total || 0, mapped: guideMatches.size, state: 'ok' };
    }
  } catch (err) {
    if (rid !== guideRequestId) return;
    guideMatches.clear();
    guideInfo = { total: 0, mapped: 0, state: 'error' };
  }
  applyPrinceFilters();
  updateGuideBanner();
}

function guideClock(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// Small line shown on each channel card that matches the search.
function guideCardLine(ch) {
  const m = guideMatches.get(ch.id);
  if (!m) return '';
  const badge = m.live
    ? '<span class="px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 text-[9px] font-bold shrink-0">LIVE</span>'
    : `<span class="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[9px] font-bold shrink-0">${guideClock(m.start)}</span>`;
  return `<div class="flex items-center gap-1.5 text-[10px] text-slate-300 min-w-0">${badge}<span class="truncate">${escapeHtml(m.title)}</span></div>`;
}

function updateGuideBanner() {
  const el = document.getElementById('guideBanner');
  if (!el) return;
  const q = escapeHtml(guideQuery);
  let html = '';
  if (guideInfo.state === 'loading') html = `<i class="fa-solid fa-spinner fa-spin mr-1.5"></i>Looking up what's on for “${q}”…`;
  else if (guideInfo.state === 'ok' && guideInfo.mapped > 0) {
    const live = [...guideMatches.values()].filter((m) => m.live).length;
    html = `<i class="fa-solid fa-tower-broadcast mr-1.5 text-red-400"></i><b>${guideInfo.mapped}</b> of your channels ${live ? `(<b>${live}</b> live now) ` : ''}show “${q}” now or within 6 hours.`;
  } else if (guideInfo.state === 'ok') {
    html = `Nothing matching “${q}” is on right now in the guide for your loaded channels${guideInfo.total ? ` (${guideInfo.total} programme${guideInfo.total > 1 ? 's' : ''} found on channels you don't have)` : ''}.`;
  } else if (guideInfo.state === 'unavailable') html = 'Programme guide is unavailable right now, searching channel names only.';
  else if (guideInfo.state === 'error') html = 'Could not reach the programme guide, searching channel names only.';
  el.innerHTML = html;
  el.classList.toggle('hidden', !html);
}
