import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Document } from '@gltf-transform/core';
import {
  parseGlb,
  packGlb,
  stripBrokenExternalImages,
  stripDanglingUvTextures,
  findGlbIssues,
  computeWorldBoundsFromDoc,
  normalizeDocument,
} from '../tools/model-utils.mjs';
import { modelFor, REAL_MODELS } from '../src/models.js';
import { REAL_PROBES } from '../src/probe-data.js';

const MODELS_DIR = join(process.cwd(), 'public', 'models');

function makeBoxDoc() {
  const doc = new Document();
  const buf = doc.createBuffer();
  // Box spanning X:[10,20], Y:[-2,2], Z:[0,4] => size [10,4,4], center [15,0,2], maxDim 10
  const positions = new Float32Array([
    10, -2, 0,
    20, -2, 0,
    20, 2, 4,
    10, 2, 4,
  ]);
  const posAcc = doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buf);
  const prim = doc.createPrimitive().setAttribute('POSITION', posAcc);
  const mesh = doc.createMesh('box').addPrimitive(prim);
  const node = doc.createNode('root').setMesh(mesh);
  doc.createScene().addChild(node);
  return doc;
}

describe('tools/model-utils', () => {
  it('round-trips GLB JSON and binary chunks', () => {
    const gltf = { asset: { version: '2.0' }, buffers: [{ byteLength: 4 }] };
    const bin = Buffer.from([1, 2, 3, 4]);
    const glb = packGlb(gltf, bin);
    const parsed = parseGlb(glb);
    expect(parsed.version).toBe(2);
    expect(parsed.gltf.asset.version).toBe('2.0');
    expect(Buffer.compare(parsed.binBuf, bin)).toBe(0);
  });

  it('strips dangling UV texture bindings only where TEXCOORD is absent', () => {
    const gltf = {
      asset: { version: '2.0' },
      materials: [
        {
          name: 'badMat',
          pbrMetallicRoughness: {
            baseColorFactor: [0.8, 0.7, 0.2, 1],
            baseColorTexture: { index: 0 },
          },
          normalTexture: { index: 0, texCoord: 1 },
        },
        {
          name: 'goodMat',
          pbrMetallicRoughness: {
            baseColorTexture: { index: 0 },
          },
        },
      ],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0 }, material: 0 },
            { attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 1 },
          ],
        },
      ],
    };

    const { gltf: out, strippedCount } = stripDanglingUvTextures(gltf);
    expect(strippedCount).toBe(2);
    expect(out.materials[0].pbrMetallicRoughness.baseColorTexture).toBeUndefined();
    expect(out.materials[0].pbrMetallicRoughness.baseColorFactor).toEqual([0.8, 0.7, 0.2, 1]);
    expect(out.materials[0].normalTexture).toBeUndefined();
    expect(out.materials[1].pbrMetallicRoughness.baseColorTexture).toEqual({ index: 0 });
  });

  it('strips non-data external image URIs and remaps surviving textures', () => {
    const gltf = {
      asset: { version: '2.0' },
      images: [
        { uri: 'C:\\missing\\foil.tga' },
        { bufferView: 0, mimeType: 'image/png' },
      ],
      textures: [
        { source: 0 },
        { source: 1 },
      ],
      materials: [
        { pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 1 } } },
      ],
    };

    const { gltf: out, removedUris } = stripBrokenExternalImages(gltf);
    expect(removedUris).toEqual(['C:\\missing\\foil.tga']);
    expect(out.images).toHaveLength(1);
    expect(out.images[0].mimeType).toBe('image/png');
    expect(out.textures).toEqual([{ source: 0 }]);
    expect(out.materials[0].pbrMetallicRoughness.baseColorTexture).toBeUndefined();
    expect(out.materials[0].pbrMetallicRoughness.metallicRoughnessTexture).toEqual({ index: 0 });
  });

  it('reports dangling UV and external image issues via findGlbIssues', () => {
    const badGltf = {
      asset: { version: '2.0' },
      images: [{ uri: 'missing.tga' }],
      textures: [{ source: 0 }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    };
    const issues = findGlbIssues(packGlb(badGltf));
    expect(issues.valid).toBe(true);
    expect(issues.danglingUvCount).toBe(1);
    expect(issues.externalImageUris).toEqual(['missing.tga']);
  });

  it('centers and scales a Document to targetSize meters', () => {
    const doc = makeBoxDoc();
    const { before, after, scaleApplied } = normalizeDocument(doc, { targetSize: 5, center: true });
    expect(before.maxDim).toBeCloseTo(10, 5);
    expect(before.center).toEqual([15, 0, 2]);
    expect(scaleApplied).toBeCloseTo(0.5, 5);
    expect(after.maxDim).toBeCloseTo(5, 5);
    expect(after.center[0]).toBeCloseTo(0, 5);
    expect(after.center[1]).toBeCloseTo(0, 5);
    expect(after.center[2]).toBeCloseTo(0, 5);
    expect(computeWorldBoundsFromDoc(doc).size.map((n) => +n.toFixed(3))).toEqual([5, 2, 2]);
  });
});

describe('public/models integrity', () => {
  const files = readdirSync(MODELS_DIR).filter((f) => f.endsWith('.glb'));

  it('keeps every bundled GLB valid and free of Cesium shader/URI issues', () => {
    expect(files.length).toBeGreaterThanOrEqual(60);
    for (const f of files) {
      const issues = findGlbIssues(readFileSync(join(MODELS_DIR, f)));
      expect(issues, f).toEqual({
        valid: true,
        version: 2,
        danglingUvCount: 0,
        externalImageUris: [],
      });
    }
  });

  it('has an existing GLB file for every model referenced in app catalogs', () => {
    const needed = new Set([
      'tdrs', 'debris', 'rocketbody', 'starlink', 'navsat', 'sar', 'generic-sat', 'probe',
      ...[...REAL_MODELS.values()].map((v) => v.file),
      ...Object.values(REAL_PROBES).map((v) => v.file),
    ]);
    const showpiecesSrc = readFileSync(join(process.cwd(), 'src', 'showpieces.js'), 'utf8');
    for (const m of showpiecesSrc.matchAll(/file:\s*'([^']+)'/g)) {
      needed.add(m[1]);
    }
    for (const id of needed) {
      expect(existsSync(join(MODELS_DIR, `${id}.glb`)), `${id}.glb`).toBe(true);
    }
  });
});

describe('src/models modelFor()', () => {
  it('maps newly imported NASA/JPL satellites by exact NORAD ID at scale 1', () => {
    const expected = [
      [41866, 'goes-r'],
      [43226, 'goes-r'],
      [51850, 'goes-r'],
      [60133, 'goes-r'],
      [35491, 'goes'],
      [36411, 'goes'],
      [40376, 'smap'],
      [54754, 'swot'],
      [41240, 'jason3'],
      [39574, 'gpm'],
      [41887, 'cygnss'],
      [41884, 'cygnss'],
      [36395, 'sdo'],
      [40482, 'mms'],
      [40485, 'mms'],
      [30580, 'themis'],
      [29479, 'hinode'],
      [27651, 'sorce'],
      [25560, 'swas'],
      [23802, 'polar'],
      [29107, 'cloudsat'],
      [29108, 'calipso'],
      [25682, 'landsat7'],
      [33591, 'poes'],
      [33401, 'ibex'],
      [38752, 'vanallen'],
      [43013, 'suominpp'],
      [54234, 'suominpp'],
      [43476, 'grace'],
      [43477, 'grace'],
      [28376, 'aura'],
    ];
    for (const [norad, file] of expected) {
      const res = modelFor({ norad, name: 'TEST', kind: 'SAT' });
      expect(res.uri).toMatch(new RegExp(`models/${file}\\.glb$`));
      expect(res.scale).toBe(1);
    }
    const tdrs = modelFor({ norad: 42915, name: 'TDRS 13', kind: 'SAT' });
    expect(tdrs.uri).toMatch(/models\/tdrs\.glb$/);
    expect(tdrs.scale).toBe(1);

    const glonass = modelFor({ norad: 40001, name: 'COSMOS 2494 (GLONASS-M)', kind: 'SAT' });
    expect(glonass.uri).toMatch(/models\/navsat\.glb$/);
    expect(glonass.scale).toBe(1);
  });

  it('does not misclassify name-trap satellites', () => {
    for (const [norad, name] of [
      [43808, 'POLAR SCOUT YUKON'],
      [64539, 'ELARASAT MMS-1'],
      [43641, 'SAOCOM 1A'],
      [31698, 'TERRASAR-X'],
    ]) {
      expect(modelFor({ norad, name, kind: 'SAT' }).uri).toMatch(/models\/generic-sat\.glb$/);
    }
  });
});
