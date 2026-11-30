# Prince TV & Fawa Sports (StreamMax)

A full-stack, responsive streaming web application for **Prince TV** (live global television, sports channels including Azam Sports with MPEG-DASH & ClearKey DRM) and **Fawa Sports** (live matches, fixtures, and news), built with Tailwind CSS, HLS.js, MPEG-TS, and Shaka Player.

---

## 🚀 Key Features & Fixes for Azam Sports

1. **MPEG-DASH & ClearKey DRM Support**:
   - Channels like **Azam Sports 1, 2, 3, 4**, Azam One, Azam Two, and other sports channels on Prince TV use MPEG-DASH (`.mpd`) with ClearKey DRM encryption.
   - The app now integrates **Google Shaka Player 4.16.4**, dynamically configured with ClearKey DRM decrypter and manifest BaseURL rewriting.
2. **Built-in Vercel Serverless API**:
   - The Express backend (`server.js` / `api/index.js`) connects directly to the Prince TV Supabase catalog and resolves live stream credentials on demand.
   - Deploys as a unified full-stack project on Vercel without requiring separate servers.
3. **Stream Proxy & CORS / Referer Bypass**:
   - Upstream Prince TV streams require specific Referer headers (`https://princetv.online/`). The `/api/proxy` endpoint injects required headers and handles HLS manifest and DASH BaseURL rewrites, preventing CORS and 403 Forbidden errors.
4. **Session Token Management**:
   - Premium / sports streams require a Prince TV session token. You can configure it either:
     - In **Settings** via the web UI (`princeTv:sessionToken`).
     - Via environment variables on Vercel: `PTV_SESSION_TOKEN` or `PTV_EMAIL` / `PTV_PASSWORD`.

---

## 🛠 Playback Reliability (v4)

Why many channels used to fail, and what fixed it:

| Root cause | Fix |
|---|---|
| Catalog contains many dead streams and nothing verified them | New `/api/check` probe (valid manifest + first segment downloads). Channels with no working stream are hidden (see the **Offline** chip). Results are cached for 15–30 min. Verified streams are moved to the front. |
| Failover stopped after 3 streams and never wrapped | Every stream is now tried **direct, then via proxy**, then the next stream, until all are exhausted. |
| Stale callbacks from a destroyed player (`video.onerror`, old HLS/Shaka events) skipped healthy streams | Each attempt has a session id; events from older attempts are ignored. |
| "Manifest parsed" was treated as success, so frozen or black streams hung forever | Startup watchdog (20 s) and mid-stream stall watchdog (25 s) trigger failover. |
| Proxy skipped playlists served with `text/plain` / `octet-stream` / no extension, so segments never got proxied | Proxy sniffs the body (`#EXTM3U`, `<MPD`) instead of trusting the content-type; HTML error pages return 502 so failover kicks in. |
| hls.js media errors looped forever | Bounded recovery (3 tries, codec swap) then failover. |
| Shaka fired non-critical errors as failures | Only CRITICAL errors fail a stream. |

> `/api/proxy` and `/api/check` need to be deployed on Vercel. When running from `file://` the probe and proxy are skipped.

## 📺 What's On Now (programme search + now/next)

- **Search by programme or event:** type e.g. `arsenal`, `news` or `champions league` in the search box. Channels airing it *now* are listed first with a red **LIVE** tag and the programme title; ones starting within 6 hours show their start time. Channel-name matches still work as before.
- **Now / Next in the player:** the player header shows the current and next programme with a progress bar, plus live track info (ID3) on streams that send it.
- **Data source:** free XMLTV guides from epgshare01 (US, US sports, UK, South Africa, Kenya, Nigeria, Al Jazeera, India). Override with a Vercel env var `EPG_URL` (comma-separated `.xml` / `.xml.gz` URLs) to use your own guides.
- **Matching:** guide channels are mapped to your loaded channels by id, then by name (HD/SD/TV ignored). A guide entry is never matched to a same-named channel from a different country.
- Endpoints: `/api/guide?q=<text>&hours=6` (search) and `/api/epg?id=<id>&name=<name>` (now/next), both cached.
- Only channels that exist in these guides can show programme info. Channels without guide data (many Tanzanian or niche channels) are searchable by name only.

## 🎚 Quality, iptv-org catalog & working-only

- **Real quality switcher:** the player lists only resolutions that really exist in the stream (HLS levels via hls.js, DASH tracks via Shaka), plus **Auto** (adaptive, shows the level it is on). No SD/HD/FHD placeholders. Streams with a single level show no switcher, only the actual picture size (e.g. `1280×720`). Your choice is remembered and re-applied (closest available) on the next channel.
- **Source labels:** sources read `Source 2 · 1080p · Europe`, using real data from the playlists.
- **More channels:** `/api/catalog` downloads github.com/iptv-org/iptv (all `streams/*.m3u`) and joins it with the iptv-org database (names, countries, categories, logos). `@SD` / `@HD` feeds of one channel are merged into a single channel with several sources; NSFW and closed channels and non-browser protocols (RTMP, UDP...) are dropped. It is merged with your existing worker catalog (no duplicates). Cached 6 h.
- **Working only (default ON):** channels appear only after `/api/checkmany` confirms a valid playlist and a downloadable first segment, 12 channels per request. Results are cached in the browser (30 min working / 15 min offline). Toggle with the **Working only** button; the **Offline** chip lists hidden channels. If the checker is unreachable the app shows all channels instead of an empty list.

## 🎨 Design

Concept: a printed TV guide by day, with the screen kept dark. Channels are ruled schedule rows with channel numbers, not a grid of identical cards; the player is a dark sheet with a two-pane layout on wide screens. The memorable moment is the test-card "tuning" screen while a channel connects. Signal-bar glyphs show real resolution (rows, quality switcher, sources) and are the logo mark.

- No Tailwind, no icon font, no CDN styling: one hand-written stylesheet (`css/style.css`) with design tokens, an inline SVG icon sprite, and self-hosted Archivo (variable width axis, SIL OFL, in `fonts/`).
- Responsive from 360 px, visible keyboard focus, `prefers-reduced-motion` respected, text contrast checked at 4.5:1 or better.

## 📁 Project Structure

```
StreamMax/
├── index.html              # Main frontend UI with dual Prince TV & Fawa tabs
├── api/
│   ├── proxy.js            # HTTPS/CORS/Referer stream proxy
│   ├── catalog.js          # iptv-org catalog aggregator
│   ├── check.js            # Single stream health probe
│   ├── checkmany.js        # Batch health probe (12+ channels/request)
│   ├── epg.js              # Now/next for one channel
│   ├── guide.js            # Programme search (what's on now)
│   └── _guide.js           # Shared XMLTV loader + cache
├── vercel.json             # Vercel deployment config & routing rewrites
├── package.json            # Dependencies & start scripts
├── .gitignore              # Git ignore rules
├── css/
│   └── style.css           # Custom styles, animations, safe-area padding
└── js/
    ├── constants.js        # Config, endpoints, custom channels & state
    ├── utils.js            # Helpers: escaping, date formatting, toasts
    ├── player.js           # Multi-engine player (Shaka, HLS.js, MPEG-TS)
    ├── prince.js           # Prince TV channel catalog, filtering & infinite scroll
    ├── fawa.js             # Fawa Sports matches & news, CORS cascade
    └── app.js              # Application controller, modal handling & event wiring
```

---

## 🔑 How to Unlock Azam Sports & Premium Streams

1. Open **[princetv.online](https://princetv.online/)** in your browser and log in or watch a stream.
2. Open Browser DevTools (`F12` or right-click -> **Inspect**).
3. Go to the **Application** tab (or **Storage** in Firefox) -> **Local Storage** -> `https://princetv.online`.
4. Copy the value of `princeTv:sessionToken`.
5. In **StreamMax**:
   - Click the **Settings (gear icon)** in the top navigation.
   - Paste the token into the **Prince TV Session Token** field.
   - Click **Save & Reload**.
   - Or on Vercel: Add an Environment Variable `PTV_SESSION_TOKEN=<your-token>`.

---

## 🚀 Deployment to Vercel

Push the changes to your GitHub repository:
```bash
git add .
git commit -m "Fix Azam Sports: add Shaka Player, ClearKey DRM, and proxy resolver"
git push origin main
```
Vercel will automatically rebuild and deploy your application. Both `/api/*` and the static frontend will be live immediately.
