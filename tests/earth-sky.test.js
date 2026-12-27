import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/earth-sky.js', import.meta.url), 'utf8');

function extractShader(name) {
  const re = new RegExp(`const ${name} = /\\* glsl \\*/ \`([\\s\\S]*?)\`;`);
  const m = src.match(re);
  if (!m) throw new Error(`Shader ${name} not found in src/earth-sky.js`);
  return m[1];
}

// Column-major 3x3 matrix multiplication: M * v
function mulMat3Vec3(M, v) {
  return [
    M[0] * v[0] + M[3] * v[1] + M[6] * v[2],
    M[1] * v[0] + M[4] * v[1] + M[7] * v[2],
    M[2] * v[0] + M[5] * v[1] + M[8] * v[2],
  ];
}

// GLSL row-vector * column-major mat3: v * M === transpose(M) * v
function mulVec3Mat3(v, M) {
  return [
    v[0] * M[0] + v[1] * M[1] + v[2] * M[2],
    v[0] * M[3] + v[1] * M[4] + v[2] * M[5],
    v[0] * M[6] + v[1] * M[7] + v[2] * M[8],
  ];
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / len, v[1] / len, v[2] / len];
}

// Column-major orthonormal rotation from Euler angles (rx, ry, rz)
function rotMatrix(rx, ry, rz) {
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  // R = Rz * Ry * Rx (column-major)
  const r00 = cz * cy;
  const r10 = sz * cy;
  const r20 = -sy;
  const r01 = cz * sy * sx - sz * cx;
  const r11 = sz * sy * sx + cz * cx;
  const r21 = cy * sx;
  const r02 = cz * sy * cx + sz * sx;
  const r12 = sz * sy * cx - cz * sx;
  const r22 = cy * cx;
  return [r00, r10, r20, r01, r11, r21, r02, r12, r22];
}

// Column-major perspective projection matrix with optional off-center offsets
function makeProjection(fovyRad, aspect, offsetX = 0, offsetY = 0) {
  const f = 1 / Math.tan(fovyRad / 2);
  const P = new Array(16).fill(0);
  P[0] = f / aspect;
  P[5] = f;
  P[8] = offsetX;  // P[2][0]
  P[9] = offsetY;  // P[2][1]
  P[10] = -1;
  P[11] = -1;
  P[14] = -0.2;
  return P;
}

describe('earth-sky shaders (mobile GPU stability)', () => {
  const backdropVS = extractShader('BACKDROP_VS');
  const backdropFS = extractShader('BACKDROP_FS');
  const starsVS = extractShader('STARS_VS');

  it('never scales sky geometry by czm_entireFrustum (prevents 5e9 float32 collapse)', () => {
    expect(backdropVS).not.toContain('czm_entireFrustum');
    expect(starsVS).not.toContain('czm_entireFrustum');
  });

  it('draws the backdrop as a clip-space fullscreen triangle at z=0, w=1', () => {
    expect(backdropVS).toContain('gl_Position = vec4(ndc, 0.0, 1.0);');
    expect(src).toContain('FULLSCREEN_TRIANGLE_NDC');
  });

  it('projects stars with unit-scale directions at z=0 and culls behind-camera stars', () => {
    expect(starsVS).toContain('if (dirEC.z >= -1e-6)');
    expect(starsVS).toContain('vec4 clip = czm_projection * vec4(dirEC, 0.0);');
    expect(starsVS).toContain('gl_Position = vec4(clip.xy, 0.0, clip.w);');
  });

  it('clamps star gl_PointSize against u_maxPointSize', () => {
    expect(starsVS).toContain('uniform float u_maxPointSize;');
    expect(starsVS).toContain('min(u_maxPointSize,');
    expect(src).toContain('ContextLimits.maximumAliasedPointSize');
  });

  it('guards atan(g.y, g.x) against the galactic pole singularity', () => {
    expect(backdropFS).toMatch(/abs\(g\.x\)\s*\+\s*abs\(g\.y\)\s*>\s*1e-6\s*\)\s*\?\s*atan\(g\.y,\s*g\.x\)\s*:\s*0\.0/);
  });

  it('round-trips STARS_VS projection and BACKDROP_VS ray reconstruction across mobile & desktop frustums', () => {
    const rotations = [
      [rotMatrix(0, 0, 0), rotMatrix(0, 0, 0)],
      [rotMatrix(0.35, -0.72, 1.18), rotMatrix(-0.91, 0.44, 0.27)],
      [rotMatrix(-1.2, 0.85, -2.1), rotMatrix(0.63, -0.51, 2.75)],
    ];
    const frustums = [
      makeProjection(Math.PI / 3, 1.77, 0, 0),          // desktop landscape
      makeProjection(Math.PI / 3, 0.51, 0, 0),          // mobile portrait (Pixel 11 Pro)
      makeProjection(Math.PI / 3, 0.51, 0.07, -0.04),   // mobile portrait off-center
    ];
    const testDirs = [
      normalize3([0, 0, -1]),
      normalize3([0.18, -0.25, -0.95]),
      normalize3([-0.22, 0.31, -0.92]),
      normalize3([0.4, 0.2, 0.89]),
      normalize3([-0.7, -0.5, 0.51]),
    ];

    for (const [temeToFixed, viewRot] of rotations) {
      for (const P of frustums) {
        for (const baseDir of testDirs) {
          // Ensure direction is in front of the camera for projection check
          const dirEC0 = mulMat3Vec3(viewRot, mulMat3Vec3(temeToFixed, baseDir));
          if (dirEC0[2] >= -0.05) continue;

          // STARS_VS: clip = P * vec4(dirEC, 0.0)
          const clipX = P[0] * dirEC0[0] + P[8] * dirEC0[2];
          const clipY = P[5] * dirEC0[1] + P[9] * dirEC0[2];
          const clipW = P[11] * dirEC0[2];
          const ndcX = clipX / clipW;
          const ndcY = clipY / clipW;

          // BACKDROP_VS: reconstruct dirEC, dirECEF, v_dir (TEME)
          const recEC = [
            (ndcX + P[8]) / P[0],
            (ndcY + P[9]) / P[5],
            -1.0,
          ];
          const recECEF = mulVec3Mat3(recEC, viewRot);
          const recTeme = normalize3(mulVec3Mat3(recECEF, temeToFixed));

          const err = Math.hypot(
            baseDir[0] - recTeme[0],
            baseDir[1] - recTeme[1],
            baseDir[2] - recTeme[2],
          );
          expect(err).toBeLessThan(1e-6);
        }
      }
    }
  });
});
