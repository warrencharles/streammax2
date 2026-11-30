// ==========================================================================
// Main Application Controller & Event Wiring
// ==========================================================================

let activeTab = 'prince'; // 'prince' | 'fawa'
let searchQuery = '';
let clearDataConfirmPending = false;

// ==================== BOOTSTRAP ====================
document.addEventListener('DOMContentLoaded', () => {
  syncSettingsInputs();
  setupDelegatedClicks();
  setupInfiniteScroll();
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if ((e.key === 'Enter' || e.key === ' ') && t && t.matches && t.matches('.row, .fixture')) { e.preventDefault(); t.click(); }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closePlayerModal();
      closeSettingsModal();
    }
  });

  const video = document.getElementById('videoEl');
  if (video) {
    video.addEventListener('volumechange', () => {
      const btn = document.getElementById('btnUnmute');
      if (btn && !video.muted && video.volume > 0) {
        btn.classList.add('hidden');
      }
    });
  }

  // Auto-sync session token only if a custom Prince TV API URL is configured
  if (settings.princeApiUrl && settings.princeSessionToken) {
    fetch(`${settings.princeApiUrl}/api/session/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: settings.princeSessionToken })
    }).catch(() => {});
  }

  renderChipsBar();
  loadPrinceTV();
});

function syncSettingsInputs() {
  const pUrl = document.getElementById('inputPrinceApiUrl');
  const pKey = document.getElementById('inputPrinceApiKey');
  const pToken = document.getElementById('inputPrinceSessionToken');
  const fUrl = document.getElementById('inputFawaApiUrl');
  const fKey = document.getElementById('inputFawaApiKey');

  if (pUrl) pUrl.value = settings.princeApiUrl;
  if (pKey) pKey.value = settings.princeApiKey;
  if (pToken) pToken.value = settings.princeSessionToken;
  if (fUrl) fUrl.value = settings.fawaApiUrl;
  if (fKey) fKey.value = settings.fawaApiKey;
}

// ==================== DELEGATED GRID CLICKS ====================
function setupDelegatedClicks() {
  const gridPrince = document.getElementById('gridPrince');
  if (gridPrince) {
    gridPrince.addEventListener('click', (e) => {
      const favBtn = e.target.closest('[data-fav-id]');
      if (favBtn) {
        e.stopPropagation();
        toggleFavorite(favBtn.getAttribute('data-fav-id'));
        return;
      }
      const card = e.target.closest('[data-channel-id]');
      if (card) {
        const ch = princeMap.get(card.getAttribute('data-channel-id'));
        if (ch) openPrincePlayer(ch);
      }
    });
  }

  const gridFawa = document.getElementById('gridFawaMatches');
  if (gridFawa) {
    gridFawa.addEventListener('click', (e) => {
      const card = e.target.closest('[data-match-slug]');
      if (card) {
        const match = fawaMap.get(card.getAttribute('data-match-slug'));
        if (match) openFawaPlayer(match);
      }
    });
  }
}

// ==================== TAB SWITCHING ====================
function switchTab(tab) {
  activeTab = tab;
  const isPrince = tab === 'prince';

  const tabPrince = document.getElementById('tabBtnPrince');
  const tabFawa = document.getElementById('tabBtnFawa');
  if (tabPrince) tabPrince.setAttribute('aria-selected', String(isPrince));
  if (tabFawa) tabFawa.setAttribute('aria-selected', String(!isPrince));

  const secPrince = document.getElementById('sectionPrince');
  const secFawa = document.getElementById('sectionFawa');
  if (secPrince) secPrince.classList.toggle('hidden', !isPrince);
  if (secFawa) secFawa.classList.toggle('hidden', isPrince);

  const desktopFilters = document.getElementById('princeDesktopFilters');
  if (desktopFilters) desktopFilters.classList.toggle('hidden', !isPrince);

  const fawaSub = document.getElementById('fawaSubTabs');
  if (fawaSub) fawaSub.classList.toggle('hidden', isPrince);

  const btnMobileFilters = document.getElementById('btnMobileFilters');
  if (btnMobileFilters) btnMobileFilters.classList.toggle('hidden', !isPrince);

  const mobileDrawer = document.getElementById('mobileDrawer');
  if (!isPrince && mobileDrawer) mobileDrawer.classList.add('hidden');

  const searchEl = document.getElementById('searchInput');
  if (searchEl) searchEl.placeholder = isPrince ? 'Search channels or programmes' : 'Search matches or leagues';
  renderChipsBar();

  if (!isPrince && !fawaLoaded) {
    loadFawaSports(false);
  }
}

function refreshActiveTab(force) {
  const btn = document.getElementById('btnRefresh');
  if (btn) btn.classList.add('spin');
  const done = () => {
    if (btn) setTimeout(() => btn.classList.remove('spin'), 400);
  };
  if (activeTab === 'prince') loadPrinceTV().finally(done);
  else loadFawaSports(force).finally(done);
}

// ==================== CHIPS BAR ====================
function renderChipsBar() {
  const bar = document.getElementById('chipsBar');
  if (!bar) return;
  bar.innerHTML = '';

  const add = (label, pressed, onClick, viewId) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'view';
    if (viewId) btn.dataset.view = viewId;
    btn.setAttribute('aria-pressed', String(pressed));
    btn.textContent = label;
    btn.onclick = onClick;
    bar.appendChild(btn);
  };

  if (activeTab === 'prince') {
    const chips = [
      { id: 'all', label: 'All' },
      { id: 'https', label: 'HTTPS' },
      { id: 'custom', label: 'Curated' },
      { id: 'featured', label: 'Featured' },
      { id: 'favorites', label: `Favourites ${favorites.size}` },
      { id: 'recent', label: 'Recent' },
      { id: 'dead', label: 'Offline' }
    ];
    for (const c of chips) {
      add(c.label, princeChip === c.id, () => { princeChip = c.id; renderChipsBar(); applyPrinceFilters(); }, c.id);
    }
  } else {
    add(`All leagues ${fawaMatches.length}`, !fawaActiveLeague, () => { fawaActiveLeague = ''; renderChipsBar(); renderFawaContent(); });
    for (const l of fawaLeagues) {
      add(`${l.name} ${l.count}`, fawaActiveLeague === l.name, () => { fawaActiveLeague = l.name; renderChipsBar(); renderFawaContent(); });
    }
  }
}

// ==================== SEARCH, FILTERS & SETTINGS ====================
function onSearchInput(val) {
  searchQuery = val.trim();
  const clearBtn = document.getElementById('btnClearSearch');
  if (clearBtn) clearBtn.classList.toggle('hidden', !searchQuery);

  if (activeTab === 'prince') { applyPrinceFilters(); scheduleGuideSearch(searchQuery); }
  else renderFawaContent();
}

function clearSearch() {
  const input = document.getElementById('searchInput');
  if (input) input.value = '';
  onSearchInput('');
}

function toggleMobileDrawer() {
  const drawer = document.getElementById('mobileDrawer');
  if (drawer) drawer.classList.toggle('hidden');
}

function openSettingsModal() {
  syncSettingsInputs();
  clearDataConfirmPending = false;
  const btnClear = document.getElementById('btnClearData');
  if (btnClear) btnClear.textContent = 'Clear data';
  const modal = document.getElementById('settingsModal');
  if (modal) modal.classList.remove('hidden');
}

function closeSettingsModal() {
  const modal = document.getElementById('settingsModal');
  if (modal) modal.classList.add('hidden');
}

function saveSettings() {
  const pUrl = document.getElementById('inputPrinceApiUrl');
  const pKey = document.getElementById('inputPrinceApiKey');
  const pToken = document.getElementById('inputPrinceSessionToken');
  const fUrl = document.getElementById('inputFawaApiUrl');
  const fKey = document.getElementById('inputFawaApiKey');

  settings.princeApiUrl = pUrl ? pUrl.value.trim().replace(/\/+$/, '') : '';
  settings.princeApiKey = pKey ? pKey.value.trim() : '';
  settings.princeSessionToken = pToken ? pToken.value.trim() : '';
  settings.fawaApiUrl = fUrl ? fUrl.value.trim().replace(/\/+$/, '') : '';
  settings.fawaApiKey = fKey ? fKey.value.trim() : '';

  localStorage.setItem('ptv_prince_api_url', settings.princeApiUrl);
  localStorage.setItem('ptv_prince_api_key', settings.princeApiKey);
  localStorage.setItem('princeTv:sessionToken', settings.princeSessionToken);
  localStorage.setItem('ptv_session_token', settings.princeSessionToken);
  localStorage.setItem('ptv_fawa_api_url', settings.fawaApiUrl);
  localStorage.setItem('ptv_fawa_api_key', settings.fawaApiKey);

  // If token and custom API URL were set, post to server session endpoint
  if (settings.princeApiUrl && settings.princeSessionToken) {
    fetch(`${settings.princeApiUrl}/api/session/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: settings.princeSessionToken })
    }).catch(() => {});
  }

  closeSettingsModal();
  showToast('Settings saved', 'success');

  fawaLoaded = false;
  loadPrinceTV();
  if (activeTab === 'fawa') loadFawaSports(true);
}

async function testFawaConnection() {
  const fUrl = document.getElementById('inputFawaApiUrl');
  const fKey = document.getElementById('inputFawaApiKey');
  const url = fUrl ? fUrl.value.trim().replace(/\/+$/, '') : '';
  const key = fKey ? fKey.value.trim() : '';

  if (!url) {
    showToast('Enter a FawaNews API URL first', 'warning');
    return;
  }
  try {
    const res = await fetch(`${url}/api/v1/health`, { headers: key ? { 'x-api-key': key } : {} });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    showToast(`Fawa API Connected (uptime ${data.uptimeSec ?? 0}s)`, 'success');
  } catch (err) {
    showToast(`Connection failed: ${err.message}`, 'error');
  }
}

function handleClearData() {
  const btn = document.getElementById('btnClearData');
  if (!clearDataConfirmPending) {
    clearDataConfirmPending = true;
    if (btn) btn.textContent = 'Press again to confirm';
    return;
  }
  localStorage.clear();
  favorites.clear();
  recents = [];
  settings.princeApiUrl = '';
  settings.princeApiKey = '';
  settings.princeSessionToken = '';
  settings.fawaApiUrl = '';
  settings.fawaApiKey = '';
  closeSettingsModal();
  showToast('Local data cleared', 'info');
  fawaLoaded = false;
  loadPrinceTV();
  if (activeTab === 'fawa') loadFawaSports(true);
}
