// img-clean.js — detect studio-white backgrounds on satellite photos (e.g.
// Wikimedia Commons JPEGs of spacecraft models) and remove connected edge
// whitespace via a border-seeded BFS flood fill while preserving white solar
// panels / MLI inside the spacecraft silhouette.

function isStudioWhite(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return min >= 220 && (max - min) <= 26;
}

function isNearWhiteEdge(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return min >= 188 && (max - min) <= 34;
}

function sampleCornerWhite(data, width, height, cx, cy) {
  const r = Math.min(3, Math.floor(Math.min(width, height) / 4));
  let sumR = 0, sumG = 0, sumB = 0, count = 0;
  for (let y = Math.max(0, cy - r); y <= Math.min(height - 1, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(width - 1, cx + r); x++) {
      const idx = (y * width + x) * 4;
      sumR += data[idx];
      sumG += data[idx + 1];
      sumB += data[idx + 2];
      count++;
    }
  }
  if (!count) return false;
  return isStudioWhite(sumR / count, sumG / count, sumB / count);
}

/**
 * Pure pixel buffer processor: mutates `data` (Uint8ClampedArray RGBA) in place
 * if the image has a uniform studio-white border background.
 * Returns { cleaned, hasAlpha, bbox }.
 */
export function stripWhiteBackgroundRgba(data, width, height) {
  const total = width * height;
  if (!total || !data || data.length < total * 4) {
    return { cleaned: false, hasAlpha: false, bbox: null };
  }

  let transparentCount = 0;
  for (let i = 0; i < total; i++) {
    if (data[i * 4 + 3] < 245) transparentCount++;
  }
  if (transparentCount > Math.max(4, total * 0.015)) {
    return { cleaned: false, hasAlpha: true, bbox: null };
  }

  const corners = [
    sampleCornerWhite(data, width, height, 0, 0),
    sampleCornerWhite(data, width, height, width - 1, 0),
    sampleCornerWhite(data, width, height, 0, height - 1),
    sampleCornerWhite(data, width, height, width - 1, height - 1),
  ];
  if (corners.filter(Boolean).length < 3) {
    return { cleaned: false, hasAlpha: false, bbox: null };
  }

  // BFS flood fill from all studio-white border pixels
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;

  const tryPush = (idx) => {
    if (visited[idx]) return;
    const p = idx * 4;
    if (!isStudioWhite(data[p], data[p + 1], data[p + 2])) return;
    visited[idx] = 1;
    queue[tail++] = idx;
  };

  for (let x = 0; x < width; x++) {
    tryPush(x);
    tryPush((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    tryPush(y * width);
    tryPush(y * width + (width - 1));
  }

  if (tail === 0) return { cleaned: false, hasAlpha: false, bbox: null };

  while (head < tail) {
    const cur = queue[head++];
    data[cur * 4 + 3] = 0;
    const x = cur % width;
    const y = (cur - x) / width;
    if (x > 0) tryPush(cur - 1);
    if (x + 1 < width) tryPush(cur + 1);
    if (y > 0) tryPush(cur - width);
    if (y + 1 < height) tryPush(cur + width);
  }

  // Soft 1-px anti-halo pass on remaining boundary pixels touching cleared background
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (visited[idx]) continue;
      const touchesCleared = (x > 0 && visited[idx - 1])
        || (x + 1 < width && visited[idx + 1])
        || (y > 0 && visited[idx - width])
        || (y + 1 < height && visited[idx + width]);
      if (!touchesCleared) continue;
      const p = idx * 4;
      if (isNearWhiteEdge(data[p], data[p + 1], data[p + 2])) {
        const minC = Math.min(data[p], data[p + 1], data[p + 2]);
        const alpha = Math.max(0, Math.min(255, Math.round(((242 - minC) / 54) * 255)));
        data[p + 3] = Math.min(data[p + 3], alpha);
      }
    }
  }

  // Compute tight bounding box of remaining visible pixels
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 20) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  return {
    cleaned: true,
    hasAlpha: true,
    bbox: maxX >= minX ? { minX, minY, maxX, maxY } : null,
  };
}

const cleanCache = new Map();

async function resolveCorsCommonsThumb(url, fileName) {
  let file = fileName;
  if (!file) {
    const m = /Special:FilePath\/([^?]+)/.exec(String(url));
    if (m) file = decodeURIComponent(m[1]).replace(/_/g, ' ');
  }
  if (!file) return url;
  try {
    const api = `https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&origin=*&prop=imageinfo&iiprop=url&iiurlwidth=640&titles=${encodeURIComponent(`File:${file}`)}`;
    const res = await fetch(api);
    if (!res.ok) return url;
    const data = await res.json();
    const info = data?.query?.pages?.[0]?.imageinfo?.[0];
    return info?.thumburl || info?.url || url;
  } catch {
    return url;
  }
}

/**
 * Load an image URL with CORS enabled and strip any studio-white background.
 * Resolves to { src, cutout } and always falls back safely to the raw URL.
 */
export function loadCleanImage(url, fileName = '') {
  if (!url) return Promise.resolve({ src: '', cutout: false });
  const cacheKey = `${url}|${fileName}`;
  if (cleanCache.has(cacheKey)) return cleanCache.get(cacheKey);

  const isPng = /\.png(\?|$)/i.test(url);
  const p = (async () => {
    const corsUrl = await resolveCorsCommonsThumb(url, fileName);
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.referrerPolicy = 'no-referrer';
      img.onload = () => {
        try {
          const w = img.naturalWidth, h = img.naturalHeight;
          if (!w || !h || w > 1600 || h > 1600) {
            resolve({ src: corsUrl, cutout: isPng });
            return;
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) { resolve({ src: corsUrl, cutout: isPng }); return; }
          ctx.drawImage(img, 0, 0);
          const imgData = ctx.getImageData(0, 0, w, h);
          const res = stripWhiteBackgroundRgba(imgData.data, w, h);
          if (!res.cleaned) {
            resolve({ src: corsUrl, cutout: res.hasAlpha || isPng });
            return;
          }
          ctx.putImageData(imgData, 0, 0);
          let outCanvas = canvas;
          if (res.bbox) {
            const pad = 10;
            const sx = Math.max(0, res.bbox.minX - pad);
            const sy = Math.max(0, res.bbox.minY - pad);
            const sw = Math.min(w - sx, res.bbox.maxX - res.bbox.minX + 1 + pad * 2);
            const sh = Math.min(h - sy, res.bbox.maxY - res.bbox.minY + 1 + pad * 2);
            if (sw > 24 && sh > 24) {
              outCanvas = document.createElement('canvas');
              outCanvas.width = sw;
              outCanvas.height = sh;
              outCanvas.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
            }
          }
          resolve({ src: outCanvas.toDataURL('image/png'), cutout: true });
        } catch {
          resolve({ src: url, cutout: isPng });
        }
      };
      img.onerror = () => resolve({ src: url, cutout: isPng });
      img.src = corsUrl;
    });
  })();

  cleanCache.set(cacheKey, p);
  return p;
}
