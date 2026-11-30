// ==========================================================================
// UI helpers: icon sprite references, signal-bar glyph, logo fallbacks
// ==========================================================================
function icon(name, cls = '') {
  return `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

// Signal bars encode real resolution: 4 = 1080p+, 3 = 720p, 2 = 480p, 1 = below. No data = no glyph.
function barsLevel(h) { return h >= 1080 ? 4 : h >= 720 ? 3 : h >= 480 ? 2 : h > 0 ? 1 : 0; }
function qualityBars(h) {
  const n = barsLevel(h);
  if (!n) return '';
  const hs = [4, 7, 10, 14];
  const rects = hs.map((bh, i) => `<rect x="${i * 4.4}" y="${14 - bh}" width="3" height="${bh}" rx="0.6"${i < n ? ' class="on"' : ''}/>`).join('');
  return `<svg class="bars" viewBox="0 0 16 14" aria-hidden="true">${rects}</svg>`;
}
function bestQuality(ch) {
  let best = 0;
  for (const s of ch.streams || []) if ((s.quality || 0) > best) best = s.quality;
  return best;
}

function channelInitials(name = '') {
  const words = String(name).replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return 'TV';
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return (words[0][0] + words[1][0] + (words[2] ? words[2][0] : '')).toUpperCase().slice(0, 3);
}
function channelTint(name = '') {
  let h = 0;
  for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 5;
}

// Logo tile: real logo when it loads, initials on a tint when it does not.
function logoTile(ch, verified) {
  const init = `<span class="init">${escapeHtml(channelInitials(ch.name))}</span>`;
  const img = ch.logo
    ? `<img src="${escapeAttr(ch.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">`
    : '';
  return `<div class="logo" data-tint="${channelTint(ch.name)}">${init}${img}${verified ? '<span class="verified" title="Checked and working"></span>' : ''}</div>`;
}
