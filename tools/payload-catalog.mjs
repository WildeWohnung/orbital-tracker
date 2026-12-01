// payload-catalog.mjs — curated flagship payload & sensor definitions
// (Sentinel-1/2/3/5P/6, Landsat 8/9, Terra, Aqua, Suomi NPP, NOAA-20/21,
// GOES, Meteosat, Planet/SkySat, Starlink, GPS/Galileo, ISS).
//
// Schema supports an optional `imagery` object for Phase 2 live satellite imagery
// (NASA GIBS / NOAA GOES / EUMETSAT) without breaking Phase 1.

export const CURATED_FAMILIES = [
  {
    id: 'sentinel-1',
    pattern: '^SENTINEL-1',
    norads: [39634, 41456, 62261],
    missionFamily: 'Copernicus Sentinel-1 (C-SAR)',
    source: 'ESA / WMO OSCAR',
    instruments: [
      {
        name: 'C-SAR (C-band Synthetic Aperture Radar)',
        type: 'Imaging Radar (SAR)',
        geometry: 'frustum',
        swathKm: 250,
        fovDeg: 20.5,
        alongTrackKm: 180,
        resolution: '5 × 20 m (IW mode)',
        bands: 'C-band (5.405 GHz)',
        notes: 'Interferometric Wide Swath mode; all-weather day/night Earth imaging.',
      },
    ],
  },
  {
    id: 'sentinel-2',
    pattern: '^SENTINEL-2',
    norads: [40697, 42063, 60989],
    missionFamily: 'Copernicus Sentinel-2 (Optical)',
    source: 'ESA / WMO OSCAR',
    instruments: [
      {
        name: 'MSI (Multi-Spectral Instrument)',
        type: 'Optical Push-Broom Imager',
        geometry: 'frustum',
        swathKm: 290,
        fovDeg: 20.6,
        alongTrackKm: 160,
        resolution: '10 m / 20 m / 60 m',
        bands: '13 spectral bands (VNIR + SWIR, 443–2190 nm)',
        notes: 'High-resolution land, coastal and vegetation monitoring.',
      },
    ],
  },
  {
    id: 'sentinel-3',
    pattern: '^SENTINEL-3',
    norads: [41335, 43437],
    missionFamily: 'Copernicus Sentinel-3 (Ocean & Land)',
    source: 'ESA / WMO OSCAR',
    instruments: [
      {
        name: 'OLCI (Ocean and Land Colour Instrument)',
        type: 'Optical Spectrometer',
        geometry: 'frustum',
        swathKm: 1270,
        fovDeg: 68.5,
        alongTrackKm: 260,
        resolution: '300 m',
        bands: '21 VNIR bands (400–1020 nm)',
      },
      {
        name: 'SLSTR (Sea and Land Surface Temperature Radiometer)',
        type: 'Thermal / Optical Radiometer',
        geometry: 'frustum',
        swathKm: 1400,
        fovDeg: 74.0,
        alongTrackKm: 260,
        resolution: '500 m (VIS/SWIR) · 1000 m (TIR)',
        bands: '9 spectral bands + 2 fire channels',
      },
    ],
  },
  {
    id: 'sentinel-5p',
    pattern: '^SENTINEL-5P',
    norads: [42969],
    missionFamily: 'Copernicus Sentinel-5P (Atmosphere)',
    source: 'ESA / WMO OSCAR',
    instruments: [
      {
        name: 'TROPOMI (Tropospheric Monitoring Instrument)',
        type: 'UV-VIS-NIR-SWIR Spectrometer',
        geometry: 'frustum',
        swathKm: 2600,
        fovDeg: 108.0,
        alongTrackKm: 320,
        resolution: '5.5 × 3.5 km',
        bands: 'UV, VIS, NIR, SWIR (270–2385 nm)',
        notes: 'Daily global atmospheric trace gas and aerosol mapping.',
      },
    ],
  },
  {
    id: 'sentinel-6',
    pattern: '^SENTINEL-6',
    norads: [46984],
    missionFamily: 'Copernicus Sentinel-6 (Ocean Altimetry)',
    source: 'ESA / NASA / EUMETSAT',
    instruments: [
      {
        name: 'Poseidon-4 SAR Radar Altimeter',
        type: 'Radar Altimeter',
        geometry: 'cone',
        swathKm: 25,
        fovDeg: 1.5,
        resolution: '~300 m along-track (SAR)',
        bands: 'Ku-band (13.575 GHz) & C-band (5.41 GHz)',
        notes: 'Precision sea-surface height measurement.',
      },
    ],
  },
  {
    id: 'landsat',
    pattern: '^LANDSAT[- ]?[89]',
    norads: [39084, 49260],
    missionFamily: 'Landsat 8 / 9',
    source: 'NASA / USGS / WMO OSCAR',
    instruments: [
      {
        name: 'OLI / OLI-2 (Operational Land Imager)',
        type: 'Optical Push-Broom Imager',
        geometry: 'frustum',
        swathKm: 185,
        fovDeg: 15.0,
        alongTrackKm: 180,
        resolution: '15 m (Pan) · 30 m (Multispectral)',
        bands: '9 bands (430–2290 nm)',
      },
      {
        name: 'TIRS / TIRS-2 (Thermal Infrared Sensor)',
        type: 'Thermal Infrared Imager',
        geometry: 'frustum',
        swathKm: 185,
        fovDeg: 15.0,
        alongTrackKm: 180,
        resolution: '100 m',
        bands: '2 LWIR thermal bands (10.6–12.5 µm)',
      },
    ],
  },
  {
    id: 'terra',
    pattern: '^TERRA$',
    norads: [25994],
    missionFamily: 'NASA EOS Terra',
    source: 'NASA / WMO OSCAR',
    imagery: { provider: 'nasa-gibs', layer: 'MODIS_Terra_CorrectedReflectance_TrueColor' },
    instruments: [
      {
        name: 'MODIS (Moderate Resolution Imaging Spectroradiometer)',
        type: 'Whisk-Broom Imaging Spectroradiometer',
        geometry: 'frustum',
        swathKm: 2330,
        fovDeg: 110.0,
        alongTrackKm: 300,
        resolution: '250 m / 500 m / 1000 m',
        bands: '36 spectral bands (0.4–14.4 µm)',
      },
      {
        name: 'ASTER (VNIR / SWIR / TIR)',
        type: 'High-Res Multispectral Imager',
        geometry: 'frustum',
        swathKm: 60,
        fovDeg: 4.9,
        alongTrackKm: 60,
        resolution: '15 m / 30 m / 90 m',
        bands: '14 bands',
      },
    ],
  },
  {
    id: 'aqua',
    pattern: '^AQUA$',
    norads: [27424],
    missionFamily: 'NASA EOS Aqua',
    source: 'NASA / WMO OSCAR',
    imagery: { provider: 'nasa-gibs', layer: 'MODIS_Aqua_CorrectedReflectance_TrueColor' },
    instruments: [
      {
        name: 'MODIS (Moderate Resolution Imaging Spectroradiometer)',
        type: 'Whisk-Broom Imaging Spectroradiometer',
        geometry: 'frustum',
        swathKm: 2330,
        fovDeg: 110.0,
        alongTrackKm: 300,
        resolution: '250 m / 500 m / 1000 m',
        bands: '36 spectral bands (0.4–14.4 µm)',
      },
    ],
  },
  {
    id: 'jpss-viirs',
    pattern: '^(SUOMI NPP|NOAA[- ]?20|NOAA[- ]?21|JPSS[- ]?[12])',
    norads: [37849, 43013, 54234],
    missionFamily: 'JPSS / Suomi NPP Weather & Climate',
    source: 'NOAA / NASA / WMO OSCAR',
    imagery: { provider: 'nasa-gibs', layer: 'VIIRS_SNPP_CorrectedReflectance_TrueColor' },
    instruments: [
      {
        name: 'VIIRS (Visible Infrared Imaging Radiometer Suite)',
        type: 'Optical / IR Whisk-Broom Radiometer',
        geometry: 'frustum',
        swathKm: 3060,
        fovDeg: 112.56,
        alongTrackKm: 340,
        resolution: '375 m (I-bands) · 750 m (M-bands)',
        bands: '22 spectral bands + Day/Night Band (DNB)',
      },
    ],
  },
  {
    id: 'goes',
    pattern: '^GOES[- ]?(16|17|18|19)\\b',
    norads: [41866, 43226, 51850, 60133],
    missionFamily: 'NOAA GOES-R Geostationary Weather',
    source: 'NOAA / WMO OSCAR',
    imagery: { provider: 'noaa-goes', sector: 'full-disk' },
    instruments: [
      {
        name: 'ABI (Advanced Baseline Imager)',
        type: 'GEO Full-Disk Radiometer',
        geometry: 'cone',
        fovDeg: 17.4,
        resolution: '0.5 km (Red) · 1 km (VIS) · 2 km (IR)',
        bands: '16 spectral bands (0.47–13.3 µm)',
        notes: 'Full Earth disk every 10 minutes from geostationary orbit.',
      },
    ],
  },
  {
    id: 'meteosat',
    pattern: '^(METEOSAT|MSG[- ]|MTG[- ])',
    norads: [28912, 38552, 40732, 54743],
    missionFamily: 'EUMETSAT Meteosat (MSG / MTG)',
    source: 'EUMETSAT / WMO OSCAR',
    imagery: { provider: 'eumetsat', sector: 'full-disk' },
    instruments: [
      {
        name: 'SEVIRI / FCI Full-Disk Imager',
        type: 'GEO Meteorological Imager',
        geometry: 'cone',
        fovDeg: 17.4,
        resolution: '0.5–3 km',
        bands: '12 (SEVIRI) / 16 (FCI) spectral bands',
        notes: 'Full Earth disk centered over 0° / Indian Ocean.',
      },
    ],
  },
  {
    id: 'planet-flock',
    pattern: '^(FLOCK|DOVE)',
    norads: [],
    missionFamily: 'PlanetScope (Dove CubeSats)',
    source: 'Planet Labs',
    instruments: [
      {
        name: 'PS2 / PSB.SD Optical Telescope',
        type: 'CubeSat Frame Imager',
        geometry: 'frustum',
        swathKm: 28,
        fovDeg: 3.2,
        alongTrackKm: 20,
        resolution: '3.0–3.7 m',
        bands: '4 to 8 VNIR bands (RGB + RedEdge + NIR)',
      },
    ],
  },
  {
    id: 'planet-skysat',
    pattern: '^SKYSAT',
    norads: [],
    missionFamily: 'Planet SkySat',
    source: 'Planet Labs',
    instruments: [
      {
        name: 'SkySat Sub-Meter Optical Telescope',
        type: 'High-Res Frame Imager',
        geometry: 'frustum',
        swathKm: 7,
        fovDeg: 0.9,
        alongTrackKm: 7,
        resolution: '0.5 m (Pan) · 0.8 m (MS)',
        bands: 'Panchromatic + RGB + NIR',
      },
    ],
  },
  {
    id: 'starlink',
    pattern: '^STARLINK',
    norads: [],
    missionFamily: 'SpaceX Starlink Broadband',
    source: 'FCC / SpaceX Public Filings',
    instruments: [
      {
        name: 'Ku/Ka-Band Phased-Array User Beams',
        type: 'Broadband Comms Payload',
        geometry: 'cone',
        minElevDeg: 25,
        resolution: '25° minimum user terminal elevation',
        bands: 'Ku-band (user) · Ka-band (gateway) · Optical ISL',
        notes: 'Service footprint expands/contracts with live orbital altitude (~540–570 km).',
      },
    ],
  },
  {
    id: 'gnss-gps',
    pattern: '(\\bNAVSTAR\\b|^GPS\\b)',
    norads: [],
    missionFamily: 'GPS Navigation Constellation',
    source: 'US Space Force',
    instruments: [
      {
        name: 'L-Band Navigation Broadcast Array',
        type: 'GNSS Earth-Coverage Beam',
        geometry: 'cone',
        fovDeg: 27.6,
        resolution: 'Earth-disk + limb coverage (~13.8° half-angle)',
        bands: 'L1 (1575.42 MHz) · L2 (1227.6 MHz) · L5 (1176.45 MHz)',
      },
    ],
  },
  {
    id: 'gnss-galileo',
    pattern: '\\bGALILEO\\b',
    norads: [],
    missionFamily: 'Galileo Navigation Constellation',
    source: 'ESA / EUSPA',
    instruments: [
      {
        name: 'L-Band Navigation Antenna Array',
        type: 'GNSS Earth-Coverage Beam',
        geometry: 'cone',
        fovDeg: 24.4,
        resolution: 'Full visible Earth disk (~12.2° half-angle)',
        bands: 'E1 (1575.42 MHz) · E5a/E5b · E6',
      },
    ],
  },
  {
    id: 'iss',
    pattern: '^ISS \\(ZARYA\\)$',
    norads: [25544],
    missionFamily: 'International Space Station',
    source: 'NASA / ESA / JAXA / CSA / Roscosmos',
    instruments: [
      {
        name: 'ECOSTRESS (Thermal Radiometer)',
        type: 'External ISS Earth-Science Payload',
        geometry: 'frustum',
        swathKm: 384,
        fovDeg: 50.0,
        alongTrackKm: 120,
        resolution: '70 m',
        bands: '5 TIR bands (8–12.5 µm)',
      },
      {
        name: 'EMIT (Imaging Spectrometer)',
        type: 'Hyperspectral Imager',
        geometry: 'frustum',
        swathKm: 80,
        fovDeg: 11.0,
        alongTrackKm: 80,
        resolution: '60 m',
        bands: '285 bands (380–2500 nm)',
      },
    ],
  },
];

export function buildCuratedPayloads(oscarEntries = []) {
  const byNorad = {};
  for (const fam of CURATED_FAMILIES) {
    for (const norad of fam.norads) {
      byNorad[norad] = {
        missionFamily: fam.missionFamily,
        source: fam.source,
        ...(fam.imagery ? { imagery: fam.imagery } : {}),
        instruments: fam.instruments,
      };
    }
  }
  for (const ext of oscarEntries) {
    if (!ext?.norad || byNorad[ext.norad]) continue;
    byNorad[ext.norad] = ext.payload;
  }
  const families = CURATED_FAMILIES.map((f) => ({
    id: f.id,
    pattern: f.pattern,
    missionFamily: f.missionFamily,
    source: f.source,
    ...(f.imagery ? { imagery: f.imagery } : {}),
    instruments: f.instruments,
  }));
  return {
    v: 1,
    updatedAt: new Date().toISOString(),
    byNorad,
    families,
  };
}
