import { describe, it, expect } from 'vitest';
import { stripWhiteBackgroundRgba } from '../src/img-clean.js';

function makeImg(w, h, fill) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = fill(x, y);
      const i = (y * w + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a;
    }
  }
  return data;
}

describe('stripWhiteBackgroundRgba', () => {
  it('strips connected studio-white background while keeping interior white pixels', () => {
    // 20x20 white background, dark ring (6..13) enclosing a white core (8..11)
    const data = makeImg(20, 20, (x, y) => {
      if (x >= 8 && x <= 11 && y >= 8 && y <= 11) return [252, 252, 252, 255]; // white solar panel inside
      if (x >= 6 && x <= 13 && y >= 6 && y <= 13) return [40, 60, 120, 255];  // spacecraft body
      return [255, 255, 255, 255];                                             // studio white bg
    });
    const res = stripWhiteBackgroundRgba(data, 20, 20);
    expect(res.cleaned).toBe(true);
    expect(res.bbox).toEqual({ minX: 6, minY: 6, maxX: 13, maxY: 13 });
    expect(data[3]).toBe(0);                          // top-left corner cleared
    expect(data[(10 * 20 + 10) * 4 + 3]).toBe(255);   // interior white pixel preserved
  });

  it('leaves dark space photos untouched', () => {
    const data = makeImg(16, 16, () => [10, 14, 24, 255]);
    const res = stripWhiteBackgroundRgba(data, 16, 16);
    expect(res.cleaned).toBe(false);
    expect(data[3]).toBe(255);
  });

  it('skips images that already have real transparency', () => {
    const data = makeImg(16, 16, (x, y) => (x < 4 && y < 4 ? [0, 0, 0, 0] : [255, 255, 255, 255]));
    const res = stripWhiteBackgroundRgba(data, 16, 16);
    expect(res.cleaned).toBe(false);
    expect(res.hasAlpha).toBe(true);
  });
});
