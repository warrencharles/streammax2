// ==========================================================================
// "What's playing" — guide (EPG) now/next + live in-stream metadata (ID3 etc.)
// ==========================================================================
let nowPlayingTimer = null;
let nowPlayingSession = 0;
let liveMeta = '';

function fmtClock(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

function renderNowPlaying(data) {
  const box = document.getElementById('playerNowPlaying');
  if (!box) return;
  const parts = [];
  if (liveMeta) parts.push(`<div class="third-meta">Now playing: ${escapeHtml(liveMeta)}</div>`);
  if (data && data.available && data.now) {
    const n = data.now;
    const pct = n.progress != null ? Math.round(n.progress * 100) : null;
    parts.push(`<div class="third-item"><div><div class="t">${escapeHtml(n.title)}</div>` +
      `<div class="w">On now, ${fmtClock(n.start)}${n.stop ? ' to ' + fmtClock(n.stop) : ''}</div>` +
      (pct != null ? `<div class="third-bar"><i style="width:${pct}%"></i></div>` : '') +
      (n.description ? `<div class="d">${escapeHtml(n.description)}</div>` : '') + '</div></div>');
  }
  if (data && data.available && data.next) {
    parts.push(`<div class="third-item next"><div><div class="t">${escapeHtml(data.next.title)}</div><div class="w">Next, ${fmtClock(data.next.start)}</div></div></div>`);
  }
  box.innerHTML = parts.join('');
  box.classList.toggle('hidden', parts.length === 0);
}

async function refreshNowPlaying(ch, sid) {
  try {
    const res = await fetch(`/api/epg?id=${encodeURIComponent(ch.id)}&name=${encodeURIComponent(ch.name)}`, { signal: AbortSignal.timeout(20000) });
    if (!res.ok || sid !== nowPlayingSession) return;
    window.__lastEpg = await res.json();
    renderNowPlaying(window.__lastEpg);
  } catch { /* guide is optional; never disturb playback */ }
}

function startNowPlaying(ch) {
  stopNowPlaying();
  if (!ch || window.location.protocol === 'file:') return;
  const sid = nowPlayingSession;
  refreshNowPlaying(ch, sid);
  nowPlayingTimer = setInterval(() => refreshNowPlaying(ch, sid), 60000);
}

function stopNowPlaying() {
  nowPlayingSession++;
  if (nowPlayingTimer) { clearInterval(nowPlayingTimer); nowPlayingTimer = null; }
  liveMeta = '';
  window.__lastEpg = null;
  const box = document.getElementById('playerNowPlaying');
  if (box) { box.innerHTML = ''; box.classList.add('hidden'); }
}

// ---- In-stream metadata: ID3 text frames (TIT2/TPE1/TXXX/WXXX) and StreamTitle='...' ----
function parseId3Text(bytes) {
  const out = {};
  if (!bytes || bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return out;
  let pos = 10;
  const end = Math.min(bytes.length, 10 + (((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f)));
  const dec = (b, enc) => new TextDecoder(enc === 1 ? 'utf-16' : enc === 2 ? 'utf-16be' : enc === 0 ? 'iso-8859-1' : 'utf-8').decode(b).replace(/\0/g, '').trim();
  while (pos + 10 < end) {
    const id = String.fromCharCode(...bytes.subarray(pos, pos + 4));
    const size = (bytes[pos + 4] << 24) | (bytes[pos + 5] << 16) | (bytes[pos + 6] << 8) | bytes[pos + 7];
    if (!/^[A-Z0-9]{4}$/.test(id) || size <= 0 || pos + 10 + size > bytes.length) break;
    if (id[0] === 'T' && id !== 'TXXX') out[id] = dec(bytes.subarray(pos + 11, pos + 10 + size), bytes[pos + 10]);
    pos += 10 + size;
  }
  return out;
}

function onStreamMetadata(samples) {
  for (const s of samples || []) {
    const bytes = s.data;
    const f = parseId3Text(bytes);
    let text = [f.TPE1, f.TIT2].filter(Boolean).join(' – ');
    if (!text && bytes) {
      const m = /StreamTitle='([^']*)'/.exec(new TextDecoder('utf-8').decode(bytes));
      if (m) text = m[1].trim();
    }
    if (text && text !== liveMeta) { liveMeta = text.slice(0, 140); renderNowPlaying(window.__lastEpg || null); }
  }
}
