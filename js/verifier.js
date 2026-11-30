// ==========================================================================
// Channel verification ("working only"). Channels are checked in batches by
// /api/checkmany (valid playlist + first segment really downloads). With
// "Working only" ON (default) a channel is shown only after it passed.
// Results are cached in localStorage (30 min working / 15 min offline).
// ==========================================================================
const HEALTH_KEY = 'ptv_health_v2';
const HEALTH_TTL_OK = 30 * 60 * 1000;
const HEALTH_TTL_DEAD = 15 * 60 * 1000;
const VERIFY_BATCH = 12;
const VERIFY_PARALLEL = 3;

let healthCache = {};
try { healthCache = JSON.parse(localStorage.getItem(HEALTH_KEY) || '{}'); } catch { healthCache = {}; }
let workingOnly = (() => { try { return localStorage.getItem('ptv_working_only') !== '0'; } catch { return true; } })();
let verifierDisabled = false;      // set when /api/checkmany is not reachable (e.g. static hosting)
let verifierWorkers = 0;
let verifierFailures = 0;
let healthPersistTimer = null;
let verifyRenderTimer = null;
const verifyInflight = new Set();
const verifyUnknown = new Map();

function persistHealth() {
  if (healthPersistTimer) return;
  healthPersistTimer = setTimeout(() => {
    healthPersistTimer = null;
    const now = Date.now();
    for (const id of Object.keys(healthCache)) if (now - healthCache[id].ts > HEALTH_TTL_OK * 4) delete healthCache[id];
    try { localStorage.setItem(HEALTH_KEY, JSON.stringify(healthCache)); } catch { }
  }, 1000);
}

function cachedHealth(id) {
  const h = healthCache[id];
  if (!h) return null;
  return Date.now() - h.ts < (h.ok ? HEALTH_TTL_OK : HEALTH_TTL_DEAD) ? h : null;
}

// Real playback success keeps the catalog honest (a failure alone never hides a channel).
function markChannelHealth(id, ok) {
  const ch = princeMap.get(id);
  if (!ch || ok === false) return;
  ch.health = 'ok';
  healthCache[id] = { ok: true, ts: Date.now() };
  persistHealth();
}

function isChannelVisibleByHealth(ch) {
  if (princeChip === 'dead') return ch.health === 'dead';
  if (ch.health === 'dead') return false;
  if (workingOnly && !verifierDisabled && !ch.resolveUrl) return ch.health === 'ok';
  return true;
}

function toggleWorkingOnly() {
  workingOnly = !workingOnly;
  try { localStorage.setItem('ptv_working_only', workingOnly ? '1' : '0'); } catch { }
  refreshWorkingToggle();
  if (activeTab === 'prince') applyPrinceFilters();
}

function refreshWorkingToggle() {
  const b = document.getElementById('btnWorkingOnly');
  if (!b) return;
  b.setAttribute('aria-checked', String(workingOnly && !verifierDisabled));
}

function nextVerifyBatch() {
  const out = [];
  for (const ch of princeBase) {
    if (out.length >= VERIFY_BATCH) break;
    if (ch.resolveUrl || ch.health || verifyInflight.has(ch.id)) continue;
    if ((verifyUnknown.get(ch.id) || 0) >= 2) continue;
    const cached = cachedHealth(ch.id);
    if (cached) { ch.health = cached.ok ? 'ok' : 'dead'; continue; }
    if (!ch.streams.some((s) => /^https?:\/\//i.test(s.url || ''))) continue;
    out.push(ch);
  }
  return out;
}

function verifyPendingCount() {
  let n = 0;
  for (const ch of princeBase) if (!ch.resolveUrl && !ch.health && (verifyUnknown.get(ch.id) || 0) < 2) n++;
  return n;
}

function applyVerifyResult(ch, r) {
  if (!r || r.ok === null || r.ok === undefined) {
    verifyUnknown.set(ch.id, (verifyUnknown.get(ch.id) || 0) + 1);
    return;
  }
  ch.health = r.ok ? 'ok' : 'dead';
  healthCache[ch.id] = { ok: Boolean(r.ok), ts: Date.now() };
  if (r.ok && r.idx > 0 && ch.streams[r.idx]) {
    const first = ch.streams.filter((s) => /^https?:\/\//i.test(s.url || ''))[r.idx];
    if (first) ch.streams = [first, ...ch.streams.filter((s) => s !== first)]; // verified source plays first
  }
  persistHealth();
}

async function verifyBatch(batch) {
  const items = batch.map((ch) => ({
    id: ch.id,
    streams: ch.streams.filter((s) => /^https?:\/\//i.test(s.url || '')).slice(0, 3)
      .map((s) => ({ url: s.url, ref: s.referrer || '', ua: s.userAgent || '' }))
  }));
  const res = await fetch('/api/checkmany', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }), signal: AbortSignal.timeout(40000)
  });
  if (!res.ok) throw new Error(`checkmany HTTP ${res.status}`);
  const data = await res.json();
  const byId = new Map((data.results || []).map((r) => [r.id, r]));
  for (const ch of batch) applyVerifyResult(ch, byId.get(ch.id));
}

async function verifierWorker() {
  verifierWorkers++;
  try {
    while (!verifierDisabled) {
      const batch = nextVerifyBatch();
      if (!batch.length) break;
      batch.forEach((c) => verifyInflight.add(c.id));
      try {
        await verifyBatch(batch);
        verifierFailures = 0;
      } catch (e) {
        batch.forEach((c) => verifyUnknown.set(c.id, (verifyUnknown.get(c.id) || 0) + 1));
        if (++verifierFailures >= 3) {
          verifierDisabled = true; // checker unreachable: never leave the user with an empty list
          showToast('Channel checker unavailable — showing all channels', 'warning');
          refreshWorkingToggle();
          applyPrinceFilters();
        }
      } finally {
        batch.forEach((c) => verifyInflight.delete(c.id));
      }
      scheduleVerifyRender();
    }
  } finally {
    verifierWorkers--;
    if (!verifierWorkers) { updatePrinceStatus(); }
  }
}

function startVerifier() {
  if (verifierDisabled || window.location.protocol === 'file:' || activeTab !== 'prince') return;
  while (verifierWorkers < VERIFY_PARALLEL && nextVerifyBatch().length) verifierWorker();
}

// Update the grid without re-sorting or jumping: drop channels that died, append newly verified ones.
function scheduleVerifyRender() {
  if (verifyRenderTimer) return;
  verifyRenderTimer = setTimeout(() => { verifyRenderTimer = null; incrementalPrinceRefresh(); }, 1200);
}

function incrementalPrinceRefresh() {
  if (activeTab !== 'prince') return;
  const { list } = computePrinceLists();
  const shown = princeFiltered.slice(0, princeRenderedCount);
  const stillValid = new Set(list.map((c) => c.id));
  const keep = shown.filter((c) => stillValid.has(c.id));
  for (const gone of shown) {
    if (!stillValid.has(gone.id)) {
      const card = document.querySelector(`[data-channel-id="${CSS.escape(gone.id)}"]`);
      if (card) card.remove();
    }
  }
  const keepIds = new Set(keep.map((c) => c.id));
  const pending = list.filter((c) => !keepIds.has(c.id));
  princeFiltered = [...keep, ...pending];
  princeRenderedCount = keep.length;
  const emptyBox = document.getElementById('princeEmpty');
  if (emptyBox) emptyBox.classList.toggle('hidden', princeFiltered.length > 0 || verifyPendingCount() > 0);
  if (princeRenderedCount < 60 && pending.length) renderPrinceChunk(60 - princeRenderedCount);
  updatePrinceStatus();
  startVerifier();
}

function updatePrinceStatus() {
  const statusText = document.getElementById('princeStatusText');
  if (!statusText) return;
  const dead = princeAllList.filter((c) => c.health === 'dead').length;
  const n = princeFiltered.length.toLocaleString();
  const meter = document.getElementById('verifyMeter');
  const offlineView = document.querySelector('#chipsBar [data-view="dead"]');
  if (offlineView) offlineView.textContent = dead ? `Offline ${dead.toLocaleString()}` : 'Offline';

  if (workingOnly && !verifierDisabled && princeChip !== 'dead') {
    const pending = verifyPendingCount();
    const checkable = princeAllList.filter((c) => !c.resolveUrl).length || 1;
    let html = `<b>${n}</b> working`;
    if (pending) html += ` <span class="muted">Checking ${pending.toLocaleString()} more</span>`;
    statusText.innerHTML = html;
    if (meter) {
      meter.style.setProperty('--p', String(Math.min(1, (checkable - pending) / checkable)));
      meter.classList.toggle('done', pending === 0);
    }
  } else {
    statusText.innerHTML = `<b>${n}</b> of ${princeAllList.length.toLocaleString()} channels`;
    if (meter) meter.classList.add('done');
  }
}
