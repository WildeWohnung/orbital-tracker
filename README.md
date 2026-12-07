# ORBITAL — Live Satellite Tracker

A 3D real-time satellite tracker, ground-station network analyzer, payload sensor visualizer, live Earth imagery viewer, launch tracker, and solar-system explorer — built with CesiumJS, SGP4 propagation in Web Workers, and a single-draw-call WebGL point-cloud renderer.

- **Repository:** [github.com/WildeWohnung/orbital-tracker](https://github.com/WildeWohnung/orbital-tracker)
- **Live deployment (GitHub Pages):** [wildewohnung.github.io/orbital-tracker](https://wildewohnung.github.io/orbital-tracker/)
- **Upstream origin:** Customized fork of [jerredcook/orbital](https://github.com/jerredcook/orbital) (v0.6.6 base, MIT-licensed code).

Tracks ~16,900+ active satellites and major fragmentation debris clouds (~19,600+ cataloged objects) completely client-side in the browser with **zero API keys, zero backend server, and zero database**.

---

## Features

### Earth Satellite Tracker
- **1-Draw-Call WebGL Swarm (`src/swarm.js`):** Renders ~17k–33k+ objects smoothly using double-float32 relative-to-eye vertex encoding and off-thread SGP4 propagation (`src/propagator.worker.js`).
- **Functional Type Filters & "All objects" Toggle (`src/sat-types.js`):** Filter satellites by functional purpose (*Earth Observation*, *Communications*, *Navigation*, *Weather*, *Science / Stations*, *Tech / Defense* derived from GCAT purpose codes + name rules), orbit regime (`LEO` / `MEO` / `GEO` / `HEO`), constellations & operators (`src/groups.js`), or toggle all categories with a single checkbox.
- **39 Compressed 3D Spacecraft Models (`src/models.js`, `public/models/`):** Inside 150 km zoom (`Follow`), real NASA models appear for ISS, Hubble, Terra, Aqua, Aura, ICESat-2, Landsat 8/9, Sentinel-6A/B, OCO-2, Suomi NPP, Swift, Fermi, Chandra, GRACE-FO, TDRS, and class-appropriate generics for Starlink, GPS/Galileo/GLONASS/BeiDou, SAR/EO, spent stages, and debris.
- **Launch Timeline (`src/timeline.js`, `#timeline`) & Clip Mode (`?clip`):** Scrub or replay 1957 → today by launch year, plus a distraction-free capture mode (`?clip` or `?clip=60`).
- **Conjunctions & 24h Screening (`src/tca.js`, `src/tca.worker.js`):** Live spatial-hash conjunction detection (5 / 10 / 25 km) and per-satellite 24-hour close-approach screening.
- **PWA Support (`public/manifest.webmanifest`, `public/sw.js`):** Installable on desktop and mobile; caches the shell and hashed bundles while keeping `data/` and `version.json` fresh.

### Ground Stations & Passes
- **96 Curated Global Ground Stations (`src/ground-stations.js`, `public/data/ground-stations.json`):** Organized across 8 networks (*GPS Control & NGA*, *Galileo Ground*, *GLONASS / BeiDou / QZSS*, *ESA ESTRACK*, *Deep Space & Agency*, *Starlink GW*, *Commercial*, *Surveillance & SCN*). Selecting a station draws its horizon/azimuth sector, pooled 3D live contact lines to satellites currently in view, and a 24-hour pass schedule.
- **Custom Observer Location (`src/station.js`, `src/passes.worker.js`):** Drop your own station via browser geolocation or globe click for 24-hour pass predictions (above 10° / 25° / 50°) and a polar sky chart.

### Payload Sensor FOV & Ground Swath
- **True 3D Sensor Geometry (`src/payload.js`, `src/payload-math.js`, `public/data/payloads.json`):** Covers 29 curated spacecraft and 18 satellite families enriched with WMO OSCAR/Space sensor specs (`tools/fetch-payloads.mjs`). Renders live 3D sensor cones/frustums, the active ground footprint polygon, and the past-orbit ground swath.

### Live & Recent Satellite Imagery
- **Keyless Earth Observation & Weather Imagery (`src/imagery.js`, `src/imagery-sources.js`):**
  - **Geostationary Weather:** GOES-East & GOES-West GeoColor (NOAA NESDIS STAR), Meteosat MTG/MSG/IODC (EUMETSAT View WMS), and Himawari (NASA GIBS).
  - **Daily Global LEO Mosaics:** Terra/Aqua MODIS and Suomi NPP/NOAA-20/21 VIIRS via NASA GIBS WMTS/WMS.
  - **High-Res Optical & SAR Scenes:** Sentinel-1/2/3 and Landsat 8/9 via STAC (Microsoft Planetary Computer, Element84 EarthSearch, Copernicus Data Space) with scene footprints, 3D globe draping, WebP mosaics, capture timestamps, refresh controls, lightbox preview, and dynamic map scale bar (`src/map-scale.js`).

### Earth Basemaps, Spaceports & Launches
- **Earth Model & Shading Switcher (`src/earth-model.js`, `src/earth-model-config.js`):** Switch between *Satellite* (Esri World Imagery), *Street Map*, *Light Canvas*, *Dark Canvas*, and *Topographic*, toggle borders/place labels overlays, and toggle day/night globe lighting.
- **28 Active Spaceports & Upcoming Launches (`src/launches.js`, `src/launch-azimuth.js`):** Live schedule from Launch Library 2 (`public/data/launches.json`), spaceport detail cards, countdowns, livestream links, and estimated launch azimuth corridors.

### Moon & Solar System Views
- **Lunar Globe (`src/moon.js`):** Dedicated Moon viewer using NASA/USGS LRO WAC mosaic tiles (`Ellipsoid.MOON`).
- **Heliocentric Solar System (`src/solarsystem.js`, `src/belt.js`, `src/ephemeris.js`):** Sun, 8 planets, 5 dwarf planets (Ceres, Pluto, Haumea, Makemake, Eris), comets, 3 interstellar visitors (ʻOumuamua, Borisov, 3I/ATLAS), main asteroid belt, Jupiter Trojans, Hilda triangle, 14 asteroid families, major moons, Saturn's rings, robotic probes, NASA SVS star sky, and descend-to-surface planet globes (`src/bodyglobe.js` — including Mars Viking + ~5 m/px CTX mosaic and real landing sites in `src/surface.js`).

---

## Quick Start

**Prerequisites:** Node.js **22** or **24** (with npm).

```bash
npm ci
npm run dev
```

Open the printed localhost URL. `predev` and `prebuild` automatically run `tools/prepare-data.mjs`, which uses valid fetched data in `public/data/` if present, or builds the bundle offline from the committed snapshot (`public/fallback/active.tle`).

### Available Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Start Vite dev server (prepares local `public/data/` if missing) |
| `npm run build` | Build production static bundle into `dist/` |
| `npm run serve:dist` | Serve `dist/` with the lightweight Node static server (`scripts/serve-dist.mjs`) |
| `npm test` | Run Vitest unit test suite (`tests/*.test.js`) |
| `npm run coverage` | Run unit tests with V8 coverage |
| `npm run data` | Run `tools/prepare-data.mjs` |
| `npm run data:fetch` | Fetch all catalogs: CelesTrak/SATCAT/GCAT/Wikidata + Launch Library 2 + WMO OSCAR (`tools/fetch-all.mjs`) |
| `npm run data:launches` | Fetch upcoming launches (`tools/fetch-launches.mjs`) |
| `npm run data:payloads` | Fetch WMO OSCAR payload specs (`tools/fetch-payloads.mjs`) |
| `npm run smoke` | Run desktop Playwright smoke suite against built `dist/` |
| `npm run smoke:phone` | Run mobile Playwright smoke suite |
| `npm run smoke:failures` | Run fault-injection Playwright smoke suite |

### Subpath vs. Root Hosting (`VITE_BASE_PATH`)
By default (`vite.config.js`), the app builds for root path `/`. To serve under a subpath such as GitHub Pages (`/orbital-tracker/`), set:
```bash
VITE_BASE_PATH=/orbital-tracker/ npm run build
```

---

## Deployment & Self-Hosting

At runtime, **~100% of the application runs client-side in the visitor's browser**. There is no Node.js runtime, no database, and no server-side computation per visitor. Map tiles, weather layers, STAC previews, and Commons photos are fetched directly by the browser from public upstream CDNs, while satellite/launch/payload catalogs are served as static files from `data/`.

### 1. GitHub Pages (Already Active)
Automated via `.github/workflows/deploy.yml` and `.github/workflows/update-data.yml`:
- Live at [wildewohnung.github.io/orbital-tracker](https://wildewohnung.github.io/orbital-tracker/).
- Builds with `VITE_BASE_PATH=/orbital-tracker/` on pushes to `main` and whenever `update-data.yml` commits refreshed catalogs.

### 2. Cloudflare Pages
Connect `WildeWohnung/orbital-tracker` in **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**:

| Setting | Value |
|---|---|
| **Production branch** | `main` |
| **Build command** | `npm run build` |
| **Build output directory** | `dist` |
| **Environment variable** | `NODE_VERSION` = `22` *(or `24`)* |

Because `update-data.yml` commits fresh `public/data/` updates every 6 hours (~120 commits/month, well within the 500 builds/month free tier), Cloudflare Pages automatically redeploys with updated orbital data.

### 3. Private Server (Nginx / Caddy / VPS)
Build once (`npm ci && npm run build`) and serve `dist/` with any static web server:
- **Enable Gzip or Brotli** (reduces `assets/` and `data/*.tle`/`.json` transfer size by ~70%).
- **Set cache headers** so updated 6-hour catalogs and builds propagate cleanly:
  - `/data/*`: `Cache-Control: public, max-age=300, must-revalidate`
  - `/version.json`: `Cache-Control: no-cache`
  - `/assets/*`: `Cache-Control: public, max-age=31536000, immutable`
- **Keep `data/` fresh on a cronjob** (no rebuild needed for pure data updates):
  - **Option A (recommended — zero CelesTrak calls from your server):** Pull this repo every 6 hours and copy `public/data/*` into `dist/data/` (rebuilding only when `src/` or `index.html` changes):
    ```bash
    git pull --ff-only origin main && cp -r public/data/* dist/data/
    ```
  - **Option B (standalone):** Run `node tools/fetch-all.mjs && cp -r public/data/* dist/data/` every 6 hours directly on your server.

---

## Automated Data Pipeline & GitHub Actions

Visitors' browsers **never** contact CelesTrak or Space-Track directly. Four workflows in `.github/workflows/` keep the repository and deployment current:

| Workflow | Schedule | What it does |
|---|---|---|
| `update-data.yml` | Every 6 h (`17 */6 * * *`) + manual | Runs `node tools/fetch-all.mjs` (CelesTrak OMM/SATCAT, GCAT/Wikidata `about.json`, Launch Library 2 `launches.json`, WMO OSCAR `payloads.json`), runs `npm test`, commits changed `public/data/` files, and triggers `Deploy to GitHub Pages`. |
| `deploy.yml` | Push/PR to `main`, manual, or dispatched by `update-data.yml` | Runs `node tools/prepare-data.mjs`, `npm test`, builds `dist/` with `VITE_BASE_PATH=/orbital-tracker/`, verifies required data files, and deploys to GitHub Pages. |
| `refresh-missions.yml` | Mon & Thu `09:00 UTC` + manual | Updates `public/missions/recent.json` via `tools/fetch-recent-launches.mjs`, validates with `npm test`, commits, and triggers deploy. |
| `refresh-snapshot.yml` | Monday `06:17 UTC` + manual | Updates the offline fallback `public/fallback/active.tle` from `public/data/active.tle` via `tools/fetch-fallback-tle.mjs` (no extra CelesTrak request), validates with `npm test`, commits, and triggers deploy. |

- **Rate-limit & hold protection:** `.fetch-state.json` is persisted via GitHub Actions cache (`tools/fetch-data.mjs`). Any non-200 answer from CelesTrak triggers a 24-hour hold rather than hammering the upstream endpoint.
- **Optional Space-Track enrichment:** Adding `SPACETRACK_USER` and `SPACETRACK_PASSWORD` repository secrets enables full dead-satellite, rocket-body, and debris counts from Space-Track.org; without those secrets, the pipeline runs 100% keyless via CelesTrak.

---

## Controls

| Action | Input |
|---|---|
| Rotate globe | Left-drag |
| Zoom | Scroll / pinch |
| Tilt | Middle-drag or Ctrl-drag |
| Select satellite / station / spaceport | Click a point or marker |
| Search | `/` or click the search box (name or NORAD ID, including 6-digit Alpha-5 IDs) |
| Deselect / close | `Esc` or click empty space |
| Help & guide | `?` button (welcome card + `#guide`) or `#tour` for the guided tour |
| Time warp | `−` / `+` buttons, `NOW` to return to real time |
| 3D spacecraft model | Select satellite → **Follow** → zoom inside 150 km |
| Moon / Solar System | `◐ Moon` / `☉ System` in the top bar (`Esc` or `← Back` returns) |

---

## Architecture Overview

```text
index.html                     UI shell (top bar, left drawer, detail card, time bar)
src/
  main.js                      Cesium viewer, picking, selection, UI & module wiring
  camera.js / camera-math.js   Centralized Earth camera controller & bbox/GEO framing
  swarm.js                     Custom 1-draw-call WebGL point-cloud primitive
  data.js / catalog-parse.js   Local data/ loader, Cache Storage sync, TLE/SATCAT/Alpha-5 parser
  sat-types.js                 Functional satellite type classifier (GCAT + name rules)
  groups.js / coverage.js      Constellation/operator chips & global coverage layer
  ground-stations.js / -math.js 96 curated stations, horizon sectors, 3D contact lines
  station.js / passfind.js     Custom observer station & 24h pass prediction UI
  payload.js / payload-math.js 3D sensor cone/frustum, footprint polygon, past-orbit swath
  imagery.js / imagery-sources.js GEO weather, NASA GIBS daily mosaics, STAC scenes & globe draping
  earth-model.js / -config.js  Earth basemap switcher, borders overlay & day/night shading
  launches.js / launch-*.js    28 spaceports, upcoming launches & azimuth corridors
  models.js                    39 compressed GLB spacecraft models (<150 km Follow view)
  about.js / about-format.js   Wikidata/GCAT descriptions & Commons photos
  tca.js / conjunctions.js     Live conjunction hash & 24h close-approach screening
  timeline.js / scrubber.js / clip.js  1957 → today launch timeline & ?clip capture mode
  moon.js / solarsystem.js / bodyglobe.js / surface.js / belt.js / ephemeris.js / scale.js / showpieces.js
  propagator.worker.js         Off-thread SGP4 propagation for the full catalog
  tca.worker.js                Off-thread closest-approach solver
  passes.worker.js             Off-thread horizon elevation pass solver
  recover.js / worker-guard.js WebGL context recovery, worker watchdog & fallback handling
  analytics.js                 Optional GoatCounter hook (disabled by default)
tools/
  fetch-all.mjs                Orchestrates fetch-data, fetch-launches, and fetch-payloads
  fetch-data.mjs               CelesTrak / Space-Track + GCAT/Wikidata -> public/data/
  fetch-launches.mjs           Launch Library 2 upcoming launches -> public/data/launches.json
  fetch-payloads.mjs           WMO OSCAR + curated sensor catalog -> public/data/payloads.json
  prepare-data.mjs             Ensures public/data/ is valid before dev/build (snapshot fallback)
  fetch-fallback-tle.mjs       Refreshes public/fallback/active.tle safely without CelesTrak
```

### Key Design Notes
- **Two propagation paths:** `propagator.worker.js` updates all catalog positions every 600 ms in ECF (`satellite.js` ECI → GMST → ECF); the selected satellite also propagates every frame on the main thread for smooth close-up tracking.
- **Custom Cesium `SatSwarm`:** Uses `DrawCommand` and `ShaderProgram` with high/low float32 position encoding and per-point pick-ID colors (`src/swarm.js`). Pooled `PolylineCollection`s toggle `.show` rather than calling `removeAll()` to preserve materials.
- **Resilience:** `src/data.js`, `src/worker-guard.js`, and `src/recover.js` handle stale/unreachable feeds, worker restarts (30 s watchdog), and WebGL context loss automatically, covered by `tests/*.test.js` and `scripts/smoke*.mjs`.

---

## Privacy, Data Sources & License

- **Analytics (`src/analytics.js`):** GoatCounter telemetry is **disabled by default** (`ENDPOINT = ''`, `PROD_HOSTS = []`). No cookies or tracking scripts run unless you explicitly configure a host and endpoint.
- **Third-party runtime origins:** The browser connects directly only to public map/imagery/photo endpoints when used: Esri ArcGIS, NASA GIBS & Treks, NOAA NESDIS STAR, SSEC RealEarth, EUMETSAT View WMS, Microsoft Planetary Computer, Element84 EarthSearch, Copernicus Data Space STAC, and Wikimedia Commons.
- **License:**
  - Application source code: **MIT** ([`LICENSE`](LICENSE)).
  - Third-party datasets, imagery, 3D models, and textures: see [`THIRD_PARTY.md`](THIRD_PARTY.md). Note in particular that the **Steve Albers / Björn Jónsson** planetary and moon textures in `public/textures/` are licensed for **personal, non-commercial use only** and must be replaced with public-domain USGS/NASA maps before commercial deployment.
