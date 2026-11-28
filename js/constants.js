// ==========================================================================
// Constants & Configuration
// ==========================================================================

const WORKER_BASE = 'https://hostifytv.tcroneb-script.workers.dev';

// CORS proxy cascade for Fawa Direct Browser Fallback
const CORS_PROXIES = [
  {
    name: 'allorigins',
    fetchHtml: async (targetUrl, signal) => {
      const res = await fetch(`https://api.allorigins.win/get?url=${encodeURIComponent(targetUrl)}`, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !data.contents) throw new Error('Empty response');
      return data.contents;
    }
  },
  {
    name: 'corsproxy',
    fetchHtml: async (targetUrl, signal) => {
      const res = await fetch(`https://corsproxy.io/?${encodeURIComponent(targetUrl)}`, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.text();
    }
  },
  {
    name: 'codetabs',
    fetchHtml: async (targetUrl, signal) => {
      const res = await fetch(`https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.text();
    }
  }
];

// Curated custom channels prepended to Prince TV (verified live streams)
const CURATED_CUSTOM_CHANNELS = [
  {
    id: 'custom-dw', name: 'DW English', country: 'DE', countryName: 'Germany',
    categories: ['news'], custom: true, featured: true,
    streams: [{ url: 'https://dwamdstream102.akamaized.net/hls/live/2015525/dwstream102/index.m3u8', title: 'HD', type: 'hls' }]
  },
  {
    id: 'custom-euronews', name: 'Euronews English', country: 'FR', countryName: 'France',
    categories: ['news'], custom: true, featured: true,
    streams: [{ url: 'https://dash4.antik.sk/live/test_euronews/playlist.m3u8', title: 'HD', type: 'hls' }]
  },
  {
    id: 'custom-bbc-news', name: 'BBC News', country: 'GB', countryName: 'United Kingdom',
    categories: ['news'], custom: true, featured: true, type: 'dash',
    streams: [{ url: 'https://vs-cmaf-push-ww-live.akamaized.net/x=4/i=urn:bbc:pips:service:bbc_news_channel_hd/iptv_hd_abr_v1.mpd', title: 'HD DASH', type: 'dash' }]
  },
  {
    id: 'custom-sky-news', name: 'Sky News', country: 'GB', countryName: 'United Kingdom',
    categories: ['news'], custom: true, featured: true,
    streams: [{ url: 'https://dash4.antik.sk/live/test_skynews/playlist.m3u8', title: 'HD', type: 'hls' }]
  },
  {
    id: 'custom-sky-news-arabia', name: 'Sky News Arabia', country: 'AE', countryName: 'United Arab Emirates',
    categories: ['news'], custom: true, featured: false,
    streams: [{ url: 'https://live-stream.skynewsarabia.com/c-horizontal-channel/horizontal-stream/index.m3u8', title: 'HD', type: 'hls' }]
  },
  {
    id: 'custom-cgtn', name: 'CGTN English', country: 'CN', countryName: 'China',
    categories: ['news'], custom: true, featured: false,
    streams: [{ url: 'https://amg00405-rakutentv-cgtn-rakuten-i9tar.amagi.tv/master.m3u8', title: 'HD', type: 'hls' }]
  }
];

// Persisted settings (defaults to built-in /api endpoint if on same origin)
const settings = {
  princeApiUrl: (localStorage.getItem('ptv_prince_api_url') || '').trim().replace(/\/+$/, ''),
  princeApiKey: (localStorage.getItem('ptv_prince_api_key') || '').trim(),
  princeSessionToken: (localStorage.getItem('princeTv:sessionToken') || localStorage.getItem('ptv_session_token') || '').trim(),
  fawaApiUrl: (localStorage.getItem('ptv_fawa_api_url') || '').trim().replace(/\/+$/, ''),
  fawaApiKey: (localStorage.getItem('ptv_fawa_api_key') || '').trim()
};

const favorites = new Set(JSON.parse(localStorage.getItem('ptv_favorites') || '[]'));
let recents = JSON.parse(localStorage.getItem('ptv_recents') || '[]');
