# Third-party data, imagery & models

Orbital's code is MIT (see LICENSE); the assets and live data it uses are not.
Everything below keeps its own terms — check them before reusing any bundled
file outside this project, and note that **the Albers / Jónsson maps are
personal, non-commercial use only**.

## Bundled in the repo

| Asset | Source | Terms |
|---|---|---|
| Planet & Sun surface maps (`public/textures/planets/`, except below) | [Solar System Scope](https://www.solarsystemscope.com/textures/) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (resized) |
| Pluto, Ceres maps (`public/textures/planets/`), most moon maps (`public/textures/moons/`) | [Steve Albers' planetary maps](https://stevealbers.net/albers/sos/sos.html), compiled from public-domain NASA / JPL / USGS spacecraft imagery (Voyager, Galileo, Cassini, New Horizons, Dawn) | personal, **non-commercial** use |
| Callisto map | [Björn Jónsson](https://bjj.mmedia.is/) | personal, **non-commercial** use |
| Our Moon's map | Solar System Scope | CC BY 4.0 |
| Spacecraft 3D models (`public/models/`) | [NASA 3D Resources](https://github.com/nasa/NASA-3D-Resources), [science.nasa.gov](https://science.nasa.gov/3d-resources/), and NASA/JPL mission portals ([SMAP](https://smap.jpl.nasa.gov/), [SWOT](https://swot.jpl.nasa.gov/), [Sea Level / Jason-3](https://sealevel.jpl.nasa.gov/), [GRACE-FO](https://gracefo.jpl.nasa.gov/)) | public domain / NASA media guidelines (normalized & recompressed: Draco + WebP) |
| Solar system & Earth view stars (`public/galaxy/sky-stars.bin`) | [ESA Gaia](https://www.cosmos.esa.int/web/gaia) Data Release 4 (via [ARI Heidelberg](https://gaia.ari.uni-heidelberg.de/)); star names and ~2,150 stars from the [HYG 4.1 catalog](https://github.com/astronexus/HYG-Database) | Gaia data: credit ESA/Gaia/DPAC. HYG: [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) — **share-alike**: a changed copy of this file must carry the same license |
| Gaia all-sky picture (`public/galaxy/sky.jpg`) | [ESA/Gaia/DPAC](https://www.esa.int/ESA_Multimedia/Missions/Gaia) | [CC BY-SA 3.0 IGO](https://creativecommons.org/licenses/by-sa/3.0/igo/) — **share-alike** (resized and re-saved as JPEG here) |
| Fallback element set (`public/fallback/active.tle`) | [CelesTrak](https://celestrak.org/) | CelesTrak data, credit Dr. T.S. Kelso |
| Asteroid / Trojan / Hilda / family orbits (`public/*.json`) | JPL Small-Body Database / Horizons | public domain, credit NASA/JPL |

## Streamed at runtime

| Service | Used for | Terms |
|---|---|---|
| [CelesTrak](https://celestrak.org/) | live TLEs + SATCAT (fetched by CI into `public/data/`, served locally) | be polite (rate limits); credit CelesTrak |
| [Launch Library 2](https://ll.thespacedevs.com/) (`The Space Devs`) | upcoming launches & spaceport metadata (`tools/fetch-launches.mjs`, `tools/fetch-recent-launches.mjs`) | public API rate limits; credit The Space Devs |
| [WMO OSCAR/Space](https://space.oscar.wmo.int/) | satellite payload & sensor specs (`tools/fetch-payloads.mjs`) | WMO open data terms |
| [GCAT](https://planet4589.org/space/gcat/) (J. McDowell) & [Wikidata](https://www.wikidata.org/) / [Wikimedia Commons](https://commons.wikimedia.org/) | spacecraft purpose, status, descriptions, photos (`tools/fetch-about.mjs`) | GCAT CC BY; Wikidata CC0; per-image Commons licence |
| [JPL Horizons](https://ssd.jpl.nasa.gov/horizons/) | all fetched orbital elements (via `tools/fetch-*-elements.mjs`) | public domain, credit NASA/JPL |
| [Esri ArcGIS](https://services.arcgisonline.com/) | Earth basemaps (World Imagery, Street Map, Light/Dark Canvas, Topographic, Boundaries & Places) | Esri terms of use, attributed on-screen |
| [NASA GIBS](https://gibs.earthdata.nasa.gov/) | daily LEO satellite mosaics (Terra/Aqua MODIS, Suomi NPP/NOAA-20/21 VIIRS), JMA Himawari-8/9 AHI, Cloud Top Height, Water Vapor & Aerosols WMTS/WMS | NASA Earthdata media guidelines; JMA open data |
| [NOAA SWPC](https://www.swpc.noaa.gov/) | live GloTEC 2D TEC ionosphere, OVATION Prime aurora forecast, D-RAP HF absorption, Kp, F10.7 & solar wind (`public/data/space-weather.json` 6h fallback) | public domain (U.S. Government) |
| [NOAA NCEI / BGS](https://www.ncei.noaa.gov/products/world-magnetic-model) | World Magnetic Model 2025 (`WMM2025`, `src/wmm2025-coeffs.js`) | public domain (U.S. Government / BGS) |
| [NOAA NESDIS STAR](https://www.star.nesdis.noaa.gov/) & [SSEC RealEarth](https://realearth.ssec.wisc.edu/) | GOES-East / GOES-West GeoColor, JMA Himawari-8/9 AHI & real-time weather imagery | NOAA / JMA / UW-Madison SSEC public data |
| [EUMETSAT View WMS](https://view.eumetsat.int/) | Meteosat MTG / MSG / IODC & Copernicus daily Sentinel-3 OLCI global WMS imagery | EUMETSAT / Copernicus data policy |
| [Microsoft Planetary Computer](https://planetarycomputer.microsoft.com/), [Element84 EarthSearch](https://earth-search.aws.element84.com/) & [Copernicus Data Space](https://dataspace.copernicus.eu/) | Sentinel-1/2/3 & Landsat 8/9 STAC searches, OData quicklooks, CDSE Sentinel Hub Process API tiles (`/api/cdse/tile/*`) & WebP mosaics | Copernicus / USGS open data; platform terms |
| [NASA Solar System Treks](https://trek.nasa.gov/) | Mars / Mercury / Ceres / Moon surface tile pyramids | NASA media guidelines, attributed on-screen |
| Caltech Murray Lab / Esri | Mars CTX high-res mosaic | attributed on-screen |
| Cesium ion | Earth terrain/credit widget default | attributed on-screen |
| [GoatCounter](https://www.goatcounter.com/) | optional anonymous usage counts (`src/analytics.js`, **disabled by default**: `PROD_HOSTS = []`, `ENDPOINT = ''`) | free for non-commercial use |

## Libraries

| Library | License |
|---|---|
| [CesiumJS](https://cesium.com/platform/cesiumjs/) | Apache-2.0 |
| [satellite.js](https://github.com/shashwatak/satellite-js) | MIT |
| [Vite](https://vitejs.dev/) (build) | MIT |
| [Vitest](https://vitest.dev/) (tests) | MIT |
