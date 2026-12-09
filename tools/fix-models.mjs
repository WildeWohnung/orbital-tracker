// fix-models.mjs — strips texture references that have no UV coordinates.
//
//   node tools/fix-models.mjs
//
// Some published GLBs (NASA's Terra, Hubble) bind textures to meshes that
// carry no TEXCOORD attribute.  Cesium generates a shader referencing
// v_texCoord_0, the compile fails, and rendering stops.  This rewrites the
// GLB's JSON chunk with those bindings removed — base color factors remain,
// so the material keeps its tint; the binary chunk is untouched.

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGlb, packGlb, stripDanglingUvTextures } from './model-utils.mjs';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'models');

for (const f of readdirSync(DIR).filter((n) => n.endsWith('.glb'))) {
  const path = join(DIR, f);
  const buf = readFileSync(path);
  const { gltf, binBuf } = parseGlb(buf);
  const { strippedCount } = stripDanglingUvTextures(gltf);
  if (strippedCount === 0) continue;

  writeFileSync(path, packGlb(gltf, binBuf));
  console.log(`${f}: stripped ${strippedCount} dangling texture binding(s)`);
}
