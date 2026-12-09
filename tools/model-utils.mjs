// model-utils.mjs — shared binary glTF 2.0 (GLB) parsing, CesiumJS safety
// repairs, world-space bounding-box inspection, and transform normalization.

const GLB_MAGIC = 0x46546c67; // 'glTF'
const JSON_CHUNK = 0x4e4f534a; // 'JSON'
const BIN_CHUNK = 0x004e4942; // 'BIN\0'

/**
 * Parse a GLB v2 buffer into its JSON object and optional binary chunk buffer.
 */
export function parseGlb(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length < 20) throw new Error('GLB too short');
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const totalLen = buf.readUInt32LE(8);
  if (magic !== GLB_MAGIC || version !== 2) {
    throw new Error(`Unsupported GLB header (magic=0x${magic.toString(16)}, version=${version})`);
  }
  const jsonLen = buf.readUInt32LE(12);
  const jsonType = buf.readUInt32LE(16);
  if (jsonType !== JSON_CHUNK || 20 + jsonLen > buf.length) {
    throw new Error('Invalid GLB JSON chunk');
  }
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  let binBuf = Buffer.alloc(0);
  const binOffset = 20 + jsonLen;
  if (binOffset + 8 <= buf.length) {
    const binLen = buf.readUInt32LE(binOffset);
    const binType = buf.readUInt32LE(binOffset + 4);
    if (binType === BIN_CHUNK) {
      binBuf = buf.subarray(binOffset + 8, Math.min(buf.length, binOffset + 8 + binLen));
    }
  }
  return { version, totalLen, gltf, binBuf };
}

/**
 * Serialize a glTF JSON object and optional binary buffer into a valid 4-byte-aligned GLB v2.
 */
export function packGlb(gltf, binBuf = Buffer.alloc(0)) {
  let jsonBuf = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);

  const hasBin = binBuf && binBuf.length > 0;
  let binChunk = Buffer.alloc(0);
  if (hasBin) {
    const binPad = (4 - (binBuf.length % 4)) % 4;
    const paddedBin = binPad ? Buffer.concat([binBuf, Buffer.alloc(binPad, 0x00)]) : binBuf;
    const binHead = Buffer.alloc(8);
    binHead.writeUInt32LE(paddedBin.length, 0);
    binHead.writeUInt32LE(BIN_CHUNK, 4);
    binChunk = Buffer.concat([binHead, paddedBin]);
  }

  const totalLen = 12 + 8 + jsonBuf.length + binChunk.length;
  const head = Buffer.alloc(20);
  head.writeUInt32LE(GLB_MAGIC, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(totalLen, 8);
  head.writeUInt32LE(jsonBuf.length, 12);
  head.writeUInt32LE(JSON_CHUNK, 16);

  return Buffer.concat([head, jsonBuf, binChunk]);
}

function collectMaterialTextureInfos(mat) {
  const holders = [];
  const pbr = mat.pbrMetallicRoughness;
  if (pbr) {
    for (const key of ['baseColorTexture', 'metallicRoughnessTexture']) {
      if (pbr[key]) holders.push([pbr, key, pbr[key]]);
    }
  }
  for (const key of ['normalTexture', 'occlusionTexture', 'emissiveTexture']) {
    if (mat[key]) holders.push([mat, key, mat[key]]);
  }
  if (mat.extensions && typeof mat.extensions === 'object') {
    for (const ext of Object.values(mat.extensions)) {
      if (!ext || typeof ext !== 'object') continue;
      for (const [k, v] of Object.entries(ext)) {
        if (v && typeof v === 'object' && typeof v.index === 'number') {
          holders.push([ext, k, v]);
        }
      }
    }
  }
  return holders;
}

/**
 * Remove non-embedded external image URIs (e.g. dangling Windows .tga paths in
 * some NASA GLBs) along with any textures and material slots referencing them.
 */
export function stripBrokenExternalImages(gltf) {
  const images = gltf.images ?? [];
  const badImages = new Set();
  const removedUris = [];

  for (let i = 0; i < images.length; i++) {
    const uri = images[i]?.uri;
    if (typeof uri === 'string' && !/^data:/i.test(uri)) {
      badImages.add(i);
      removedUris.push(uri);
    }
  }
  if (badImages.size === 0) return { gltf, removedUris };

  const textures = gltf.textures ?? [];
  const badTextures = new Set();
  for (let i = 0; i < textures.length; i++) {
    const tex = textures[i];
    const srcs = [tex?.source, tex?.extensions?.EXT_texture_webp?.source].filter((s) => s != null);
    if (srcs.some((s) => badImages.has(s))) badTextures.add(i);
  }

  for (const mat of gltf.materials ?? []) {
    for (const [holder, key, info] of collectMaterialTextureInfos(mat)) {
      if (badTextures.has(info.index)) delete holder[key];
    }
  }

  const imageMap = new Map();
  const nextImages = [];
  for (let i = 0; i < images.length; i++) {
    if (!badImages.has(i)) {
      imageMap.set(i, nextImages.length);
      nextImages.push(images[i]);
    }
  }

  const texMap = new Map();
  const nextTextures = [];
  for (let i = 0; i < textures.length; i++) {
    if (!badTextures.has(i)) {
      const tex = { ...textures[i] };
      if (tex.source != null) tex.source = imageMap.get(tex.source);
      if (tex.extensions?.EXT_texture_webp?.source != null) {
        tex.extensions = {
          ...tex.extensions,
          EXT_texture_webp: {
            ...tex.extensions.EXT_texture_webp,
            source: imageMap.get(tex.extensions.EXT_texture_webp.source),
          },
        };
      }
      texMap.set(i, nextTextures.length);
      nextTextures.push(tex);
    }
  }

  for (const mat of gltf.materials ?? []) {
    for (const [, , info] of collectMaterialTextureInfos(mat)) {
      if (texMap.has(info.index)) info.index = texMap.get(info.index);
    }
  }

  if (nextImages.length) gltf.images = nextImages;
  else delete gltf.images;
  if (nextTextures.length) gltf.textures = nextTextures;
  else delete gltf.textures;

  return { gltf, removedUris };
}

/**
 * Strip texture references on materials used by primitives that lack the
 * corresponding TEXCOORD_<n> attribute (prevents CesiumJS shader compile errors).
 */
export function stripDanglingUvTextures(gltf) {
  const brokenUv = new Map(); // material index -> Set<number>
  const materials = gltf.materials ?? [];

  for (const mesh of gltf.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.material == null) continue;
      const mat = materials[prim.material];
      if (!mat) continue;
      const attrs = prim.attributes ?? {};
      for (const [, , info] of collectMaterialTextureInfos(mat)) {
        const uv = info.texCoord ?? 0;
        if (!(`TEXCOORD_${uv}` in attrs)) {
          if (!brokenUv.has(prim.material)) brokenUv.set(prim.material, new Set());
          brokenUv.get(prim.material).add(uv);
        }
      }
    }
  }

  let strippedCount = 0;
  for (const [mi, uvs] of brokenUv) {
    const mat = materials[mi];
    for (const [holder, key, info] of collectMaterialTextureInfos(mat)) {
      if (uvs.has(info.texCoord ?? 0)) {
        delete holder[key];
        strippedCount++;
      }
    }
  }

  return { gltf, strippedCount };
}

/**
 * Read-only audit of a GLB buffer for CesiumJS compatibility issues.
 */
export function findGlbIssues(buf) {
  try {
    const { version, gltf } = parseGlb(buf);
    const externalImageUris = (gltf.images ?? [])
      .map((img) => img?.uri)
      .filter((uri) => typeof uri === 'string' && !/^data:/i.test(uri));

    const clone = structuredClone(gltf);
    const { strippedCount: danglingUvCount } = stripDanglingUvTextures(clone);
    return {
      valid: true,
      version,
      danglingUvCount,
      externalImageUris,
    };
  } catch (err) {
    return {
      valid: false,
      version: null,
      danglingUvCount: 0,
      externalImageUris: [],
      error: err.message,
    };
  }
}

// ------------------------------------------------------------ 3D math ------

function mat4Identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function mat4Mul(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return o;
}

function mat4FromTrs(t, q, s) {
  const [tx, ty, tz] = t;
  const [qx, qy, qz, qw] = q;
  const [sx, sy, sz] = s;
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function quatFromEulerDeg([rx, ry, rz]) {
  const hx = (rx * Math.PI) / 360;
  const hy = (ry * Math.PI) / 360;
  const hz = (rz * Math.PI) / 360;
  const cx = Math.cos(hx), sx = Math.sin(hx);
  const cy = Math.cos(hy), sy = Math.sin(hy);
  const cz = Math.cos(hz), sz = Math.sin(hz);
  // Intrinsic XYZ = qx * qy * qz
  return [
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz + sx * sy * cz,
    cx * cy * cz - sx * sy * sz,
  ];
}

function rotateVecByQuat(v, q) {
  const [vx, vy, vz] = v;
  const [qx, qy, qz, qw] = q;
  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

/**
 * Compute world-space axis-aligned bounding box and mesh stats for a gltf-transform Document.
 */
export function computeWorldBoundsFromDoc(doc) {
  const root = doc.getRoot();
  const defaultScene = root.getDefaultScene();
  const scenes = defaultScene ? [defaultScene] : root.listScenes();
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const v = [0, 0, 0];
  let verts = 0;
  let prims = 0;

  const visit = (node, parentMat) => {
    const localMat = mat4FromTrs(node.getTranslation(), node.getRotation(), node.getScale());
    const worldMat = mat4Mul(parentMat, localMat);
    const mesh = node.getMesh();
    if (mesh) {
      for (const prim of mesh.listPrimitives()) {
        prims++;
        const pos = prim.getAttribute('POSITION');
        if (!pos) continue;
        const count = pos.getCount();
        verts += count;
        for (let i = 0; i < count; i++) {
          pos.getElement(i, v);
          const wx = worldMat[0] * v[0] + worldMat[4] * v[1] + worldMat[8] * v[2] + worldMat[12];
          const wy = worldMat[1] * v[0] + worldMat[5] * v[1] + worldMat[9] * v[2] + worldMat[13];
          const wz = worldMat[2] * v[0] + worldMat[6] * v[1] + worldMat[10] * v[2] + worldMat[14];
          if (wx < min[0]) min[0] = wx;
          if (wx > max[0]) max[0] = wx;
          if (wy < min[1]) min[1] = wy;
          if (wy > max[1]) max[1] = wy;
          if (wz < min[2]) min[2] = wz;
          if (wz > max[2]) max[2] = wz;
        }
      }
    }
    for (const child of node.listChildren()) {
      visit(child, worldMat);
    }
  };

  for (const scene of scenes) {
    for (const child of scene.listChildren()) {
      visit(child, mat4Identity());
    }
  }

  if (!Number.isFinite(min[0])) {
    return {
      min: [0, 0, 0],
      max: [0, 0, 0],
      size: [0, 0, 0],
      center: [0, 0, 0],
      maxDim: 0,
      medianDim: 0,
      aspectRatio: 1,
      verts: 0,
      prims,
    };
  }

  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const sorted = [...size].sort((a, b) => a - b);
  const maxDim = sorted[2];
  const medianDim = sorted[1];
  const aspectRatio = medianDim > 1e-9 ? maxDim / medianDim : 1;
  return { min, max, size, center, maxDim, medianDim, aspectRatio, verts, prims };
}

/**
 * Wrap each scene's root nodes under a normalization node that centers bounds
 * at the origin, applies an optional Euler XYZ rotation (degrees), and scales
 * uniformly so maxDim === targetSize (meters).
 */
export function normalizeDocument(doc, { targetSize = 0, center = true, rotateDeg = [0, 0, 0] } = {}) {
  const before = computeWorldBoundsFromDoc(doc);
  const hasRotation = rotateDeg.some((deg) => Math.abs(deg) > 1e-9);
  const scaleApplied = targetSize > 0 && before.maxDim > 0 ? targetSize / before.maxDim : 1;
  const needsTransform = center || hasRotation || Math.abs(scaleApplied - 1) > 1e-9;

  if (!needsTransform || before.verts === 0) {
    return { before, after: before, scaleApplied: 1 };
  }

  const q = hasRotation ? quatFromEulerDeg(rotateDeg) : [0, 0, 0, 1];
  const offset = center
    ? rotateVecByQuat([-before.center[0] * scaleApplied, -before.center[1] * scaleApplied, -before.center[2] * scaleApplied], q)
    : [0, 0, 0];

  const root = doc.getRoot();
  const scenes = root.listScenes();
  for (const scene of scenes) {
    const children = scene.listChildren();
    if (children.length === 0) continue;
    const normNode = doc.createNode('orbital_normalized');
    normNode.setTranslation(offset);
    normNode.setRotation(q);
    normNode.setScale([scaleApplied, scaleApplied, scaleApplied]);
    for (const child of children) {
      normNode.addChild(child);
    }
    scene.addChild(normNode);
  }

  const after = computeWorldBoundsFromDoc(doc);
  return { before, after, scaleApplied };
}
