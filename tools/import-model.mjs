// import-model.mjs — download, inspect, normalize, compress (Draco + WebP),
// and audit GLB spacecraft models for CesiumJS.
//
//   node tools/import-model.mjs --input <url-or-file> --output public/models/<name>.glb [--target-size 10] [--max-tex 1024] [--rotate 0,0,0] [--no-center] [--no-draco] [--no-webp] [--inspect]
//   node tools/import-model.mjs --manifest tools/model-sources.json [--only id1,id2] [--inspect]
//   node tools/import-model.mjs --audit [public/models]

import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, prune, draco, textureCompress } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import sharp from 'sharp';
import {
  parseGlb,
  packGlb,
  stripBrokenExternalImages,
  stripDanglingUvTextures,
  findGlbIssues,
  computeWorldBoundsFromDoc,
  normalizeDocument,
} from './model-utils.mjs';

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MODELS_DIR = join(ROOT_DIR, 'public', 'models');

let cachedIo = null;
async function getIo() {
  if (cachedIo) return cachedIo;
  cachedIo = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'draco3d.decoder': await draco3d.createDecoderModule(),
      'draco3d.encoder': await draco3d.createEncoderModule(),
    });
  return cachedIo;
}

function parseArgs(argv) {
  const opts = {
    input: null,
    output: null,
    manifest: null,
    only: null,
    audit: null,
    targetSize: 0,
    maxTex: 1024,
    center: true,
    rotate: [0, 0, 0],
    draco: true,
    webp: true,
    inspect: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' || a === '-i') opts.input = argv[++i];
    else if (a === '--output' || a === '-o') opts.output = argv[++i];
    else if (a === '--manifest' || a === '-m') opts.manifest = argv[++i];
    else if (a === '--only') opts.only = new Set((argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--audit') {
      const next = argv[i + 1];
      opts.audit = next && !next.startsWith('-') ? argv[++i] : DEFAULT_MODELS_DIR;
    } else if (a === '--target-size') opts.targetSize = Number(argv[++i]);
    else if (a === '--max-tex') opts.maxTex = Number(argv[++i]);
    else if (a === '--no-center') opts.center = false;
    else if (a === '--rotate') opts.rotate = (argv[++i] || '0,0,0').split(',').map(Number);
    else if (a === '--no-draco') opts.draco = false;
    else if (a === '--no-webp') opts.webp = false;
    else if (a === '--inspect') opts.inspect = true;
    else if (a === '--help' || a === '-h') {
      console.log(
        'Usage:\n' +
          '  node tools/import-model.mjs --input <url-or-file> --output <glb> [--target-size <m>] [--max-tex 1024] [--rotate rx,ry,rz] [--no-center] [--no-draco] [--no-webp] [--inspect]\n' +
          '  node tools/import-model.mjs --manifest tools/model-sources.json [--only id1,id2] [--inspect]\n' +
          '  node tools/import-model.mjs --audit [public/models]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

async function loadInputBuffer(source) {
  if (/^https?:\/\//i.test(source)) {
    const res = await fetch(source, {
      redirect: 'follow',
      headers: { 'User-Agent': 'orbital-tracker-model-importer/1.0' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${source}`);
    return Buffer.from(await res.arrayBuffer());
  }
  return readFileSync(resolve(source));
}

function preSanitizeGlb(buf) {
  const { gltf, binBuf } = parseGlb(buf);
  const { removedUris } = stripBrokenExternalImages(gltf);
  const { strippedCount } = stripDanglingUvTextures(gltf);
  return {
    buf: removedUris.length || strippedCount ? packGlb(gltf, binBuf) : buf,
    removedUris,
    preStripped: strippedCount,
  };
}

function fmtSize(arr) {
  return `[${arr.map((n) => n.toFixed(2)).join(', ')}]`;
}

export async function processModel({
  label,
  input,
  output,
  targetSize = 0,
  maxTex = 1024,
  center = true,
  rotate = [0, 0, 0],
  useDraco = true,
  useWebp = true,
  inspectOnly = false,
}) {
  const io = await getIo();
  const rawBuf = await loadInputBuffer(input);
  const { buf: cleanBuf, removedUris, preStripped } = preSanitizeGlb(rawBuf);
  const doc = await io.readBinary(new Uint8Array(cleanBuf));

  const imagesBefore = doc.getRoot().listTextures().length;
  if (inspectOnly) {
    const b = computeWorldBoundsFromDoc(doc);
    console.log(
      `${label}: ${(rawBuf.length / 1024).toFixed(1)} kB | ${b.verts}v ${b.prims}p | ${imagesBefore} tex | maxDim=${b.maxDim.toFixed(3)} aspect=${b.aspectRatio.toFixed(2)} size=${fmtSize(b.size)}` +
        (removedUris.length ? ` | extImg=${removedUris.length}` : '') +
        (preStripped ? ` | preUvStrip=${preStripped}` : ''),
    );
    return { bounds: b, rawBytes: rawBuf.length };
  }

  const { before, after, scaleApplied } = normalizeDocument(doc, {
    targetSize,
    center,
    rotateDeg: rotate,
  });

  await doc.transform(dedup(), prune());

  if (useWebp && doc.getRoot().listTextures().length > 0) {
    await doc.transform(
      textureCompress({
        encoder: sharp,
        targetFormat: 'webp',
        resize: [maxTex, maxTex],
      }),
    );
  }

  if (useDraco) {
    await doc.transform(draco());
  }

  let outBuf = Buffer.from(await io.writeBinary(doc));
  const { gltf: outGltf, binBuf: outBin } = parseGlb(outBuf);
  const { strippedCount: postStripped } = stripDanglingUvTextures(outGltf);
  if (postStripped > 0) outBuf = packGlb(outGltf, outBin);

  mkdirSync(dirname(resolve(output)), { recursive: true });
  writeFileSync(resolve(output), outBuf);

  const imagesAfter = doc.getRoot().listTextures().length;
  console.log(
    `${label}: ${(rawBuf.length / 1024).toFixed(1)} -> ${(outBuf.length / 1024).toFixed(1)} kB | ${after.verts}v | maxDim ${before.maxDim.toFixed(2)} -> ${after.maxDim.toFixed(2)} (x${scaleApplied.toPrecision(3)}) | aspect=${after.aspectRatio.toFixed(2)} | ${imagesAfter} tex` +
      (preStripped + postStripped ? ` | uvFixed=${preStripped + postStripped}` : '') +
      (removedUris.length ? ` | extRemoved=${removedUris.length}` : ''),
  );
  return { before, after, rawBytes: rawBuf.length, outBytes: outBuf.length };
}

async function runAudit(dir) {
  const io = await getIo();
  const files = readdirSync(resolve(dir)).filter((f) => f.endsWith('.glb')).sort();
  let issuesFound = 0;

  for (const f of files) {
    const full = join(resolve(dir), f);
    const buf = readFileSync(full);
    const issues = findGlbIssues(buf);
    const { gltf } = parseGlb(buf);
    const doc = await io.readBinary(new Uint8Array(buf));
    const b = computeWorldBoundsFromDoc(doc);
    const exts = (gltf.extensionsUsed ?? []).join(',') || '-';
    const imgCount = (gltf.images ?? []).length;

    const flags = [];
    if (!issues.valid) flags.push(`INVALID(${issues.error})`);
    if (issues.danglingUvCount > 0) flags.push(`danglingUV=${issues.danglingUvCount}`);
    if (issues.externalImageUris.length > 0) flags.push(`extImg=${issues.externalImageUris.length}`);
    if (flags.length > 0) issuesFound++;

    console.log(
      `${f.padEnd(18)} ${(buf.length / 1024).toFixed(1).padStart(7)} kB | ${String(b.verts).padStart(7)}v | ${String(imgCount).padStart(2)} img | maxDim=${b.maxDim.toFixed(2).padStart(8)} aspect=${b.aspectRatio.toFixed(1).padStart(5)} | ext=[${exts}]` +
        (flags.length ? ` | ISSUES: ${flags.join(', ')}` : ''),
    );
  }

  console.log(`\nAudited ${files.length} GLB(s); issues found: ${issuesFound}`);
  if (issuesFound > 0) process.exitCode = 1;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.audit) {
    await runAudit(opts.audit);
    return;
  }

  if (opts.manifest) {
    const manifest = JSON.parse(readFileSync(resolve(opts.manifest), 'utf8'));
    const models = (manifest.models ?? manifest).filter((m) => !opts.only || opts.only.has(m.id));
    if (models.length === 0) throw new Error('No matching models in manifest');
    for (const entry of models) {
      await processModel({
        label: entry.id,
        input: entry.url,
        output: join(DEFAULT_MODELS_DIR, `${entry.id}.glb`),
        targetSize: entry.targetSize ?? opts.targetSize,
        maxTex: entry.maxTex ?? opts.maxTex,
        center: entry.center ?? opts.center,
        rotate: entry.rotate ?? opts.rotate,
        useDraco: entry.draco ?? opts.draco,
        useWebp: entry.webp ?? opts.webp,
        inspectOnly: opts.inspect,
      });
    }
    return;
  }

  if (!opts.input || (!opts.output && !opts.inspect)) {
    throw new Error('Provide --input and --output (or --manifest / --audit)');
  }
  const label = opts.output ? basename(opts.output, '.glb') : basename(opts.input);
  await processModel({
    label,
    input: opts.input,
    output: opts.output,
    targetSize: opts.targetSize,
    maxTex: opts.maxTex,
    center: opts.center,
    rotate: opts.rotate,
    useDraco: opts.draco,
    useWebp: opts.webp,
    inspectOnly: opts.inspect,
  });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
