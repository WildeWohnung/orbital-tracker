// earth-sky.js — optional Gaia all-sky backdrop and star field for the Earth view.
//
// Renders inside viewer.scene.skyBox (Pass.ENVIRONMENT) so Earth's atmosphere,
// Sun, Moon, globe, satellites, and deep-space showpieces always draw cleanly
// on top with zero picking interference and negligible GPU cost.
//
// Small stars use an exact 2x2 sub-pixel bilinear tent so they stay 1 px
// pinpoint without strobing as Earth rotates or the camera moves.

import {
  BlendingState,
  Buffer,
  BufferUsage,
  ComponentDatatype,
  ContextLimits,
  DrawCommand,
  Pass,
  PixelDatatype,
  PixelFormat,
  PrimitiveType,
  RenderState,
  Sampler,
  SceneMode,
  ShaderProgram,
  ShaderSource,
  Texture,
  TextureMagnificationFilter,
  TextureMinificationFilter,
  TextureWrap,
  VertexArray,
} from 'cesium';
import { decodeStars, tint } from './galaxy-data.js';
import { galacticToEquatorial, starLook } from './sky-frame.js';
import { GAIA_SKY_BRIGHTNESS, GAIA_STAR_ALPHA } from './earth-model-config.js';

const BASE = import.meta.env.BASE_URL;
const SKY_TEX_URL = `${BASE}galaxy/sky.jpg`;
const SKY_STARS_URL = `${BASE}galaxy/sky-stars.bin`;

const BACKDROP_ATTRS = {
  ndc: 0,
};

// CCW fullscreen triangle covering NDC [-1, 1] x [-1, 1] with no near/far clipping.
const FULLSCREEN_TRIANGLE_NDC = new Float32Array([
  -1, -1,
   3, -1,
  -1,  3,
]);

const BACKDROP_VS = /* glsl */ `
in vec2 ndc;
out vec3 v_dir;

void main() {
  gl_Position = vec4(ndc, 0.0, 1.0);
  vec3 dirEC = vec3(
    (ndc.x + czm_projection[2][0]) / czm_projection[0][0],
    (ndc.y + czm_projection[2][1]) / czm_projection[1][1],
    -1.0
  );
  vec3 dirECEF = dirEC * czm_viewRotation;
  v_dir = dirECEF * czm_temeToPseudoFixed;
}
`;

// EQ_TO_GAL from src/sky-frame.js, column-major for GLSL mat3.
const BACKDROP_FS = /* glsl */ `
uniform sampler2D u_skyTex;
uniform float u_skyBrightness;
in vec3 v_dir;

const mat3 EQ_TO_GAL = mat3(
  -0.0548755604,  0.4941094279, -0.8676661490,
  -0.8734370902, -0.4448296300, -0.1980763734,
  -0.4838350155,  0.7469822445,  0.4559837762
);

const float TWO_PI = 6.28318530718;
const float PI = 3.14159265359;

void main() {
  vec3 g = normalize(EQ_TO_GAL * normalize(v_dir));
  float l = (abs(g.x) + abs(g.y) > 1e-6) ? atan(g.y, g.x) : 0.0;
  float b = asin(clamp(g.z, -1.0, 1.0));
  vec2 uv = vec2(fract(0.5 - l / TWO_PI), 0.5 + b / PI);
  vec4 color = texture(u_skyTex, uv);
  out_FragColor = vec4(czm_gammaCorrect(color.rgb) * u_skyBrightness, czm_morphTime);
}
`;

const STAR_ATTRS = {
  direction: 0,
  color: 1,
  size: 2,
};

const STARS_VS = /* glsl */ `
uniform float u_maxPointSize;
in vec3 direction;
in vec4 color;
in vec2 size;
out vec4 v_color;
out float v_drawPx;
out float v_corePx;
out float v_glowRad;

void main() {
  vec3 dirEC = czm_viewRotation * (czm_temeToPseudoFixed * direction);
  if (dirEC.z >= -1e-6) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    v_color = vec4(0.0);
    v_drawPx = 1.0;
    v_corePx = 1.0;
    v_glowRad = 0.0;
    return;
  }
  vec4 clip = czm_projection * vec4(dirEC, 0.0);
  gl_Position = vec4(clip.xy, 0.0, clip.w);
  float corePx = size.x * czm_pixelRatio;
  float glowRad = 0.5 * size.y * czm_pixelRatio;
  float drawPx = min(u_maxPointSize, max(corePx <= 1.25 ? 3.0 : corePx + 2.0, glowRad * 2.0));
  gl_PointSize = drawPx;
  v_color = color;
  v_drawPx = drawPx;
  v_corePx = corePx;
  v_glowRad = glowRad;
}
`;

const STARS_FS = /* glsl */ `
uniform float u_starAlpha;
in vec4 v_color;
in float v_drawPx;
in float v_corePx;
in float v_glowRad;

void main() {
  vec2 dPx = abs(gl_PointCoord - vec2(0.5)) * v_drawPx;
  float distPx = length(dPx);
  float core;
  if (v_corePx <= 1.25) {
    core = max(0.0, 1.0 - dPx.x) * max(0.0, 1.0 - dPx.y);
  } else {
    float r = 0.5 * v_corePx;
    core = 1.0 - smoothstep(max(0.0, r - 0.5), r + 0.5, distPx);
  }

  float glow = 0.0;
  if (v_glowRad > 0.0) {
    float gr = distPx / v_glowRad;
    if (gr < 1.0) glow = exp(-4.5 * gr * gr) * 0.45 * (1.0 - gr);
  }
  float intensity = clamp(core + glow, 0.0, 1.0);
  if (intensity <= 0.001) discard;
  out_FragColor = vec4(v_color.rgb, v_color.a * intensity * u_starAlpha);
}
`;

function prepareStars(decoded) {
  const dirs = new Float32Array(decoded.count * 3);
  const colors = new Uint8Array(decoded.count * 4);
  const sizes = new Float32Array(decoded.count * 2);
  let count = 0;

  for (let i = 0; i < decoded.count; i++) {
    const x = decoded.pos[3 * i];
    const y = decoded.pos[3 * i + 1];
    const z = decoded.pos[3 * i + 2];
    const d = Math.hypot(x, y, z);
    if (!(d > 0)) continue;

    const eq = galacticToEquatorial([x / d, y / d, z / d]);
    const look = starLook(decoded.mag[i] + 5 * Math.log10(d) - 5);
    const col = tint(decoded.ci[i]);

    dirs[3 * count] = eq[0];
    dirs[3 * count + 1] = eq[1];
    dirs[3 * count + 2] = eq[2];
    colors[4 * count] = Math.round(col[0] * 255);
    colors[4 * count + 1] = Math.round(col[1] * 255);
    colors[4 * count + 2] = Math.round(col[2] * 255);
    colors[4 * count + 3] = Math.round(look.alpha * 255);
    sizes[2 * count] = look.size;
    sizes[2 * count + 1] = look.glow;
    count++;
  }

  return {
    count,
    dirs: dirs.subarray(0, count * 3),
    colors: colors.subarray(0, count * 4),
    sizes: sizes.subarray(0, count * 2),
  };
}

class GaiaSkyBox {
  constructor(defaultSkyBox) {
    this._defaultSkyBox = defaultSkyBox;
    this._destroyed = false;
    this.show = true;

    this._image = null;
    this._stars = null;
    this._starsEnabled = true;

    this._skyTex = null;
    this._backdropCmd = null;
    this._useHdr = undefined;

    this._starsCmd = null;
    this._starsCount = 0;

    const self = this;
    this._wrapperCmd = {
      derivedCommands: {},
      execute(context, passState) {
        if (self._backdropCmd) self._backdropCmd.execute(context, passState);
        if (self._starsEnabled && self._starsCmd && self._starsCount > 0) self._starsCmd.execute(context, passState);
      },
    };
  }

  get _cubeMap() {
    return this._defaultSkyBox?._cubeMap;
  }

  setSkyImage(img) {
    this._image = img;
    if (this._skyTex) {
      this._skyTex.destroy();
      this._skyTex = null;
    }
  }

  setStars(prepared) {
    this._stars = prepared;
    if (this._starsCmd) {
      this._starsCmd.vertexArray?.destroy();
      this._starsCmd = null;
    }
    this._starsCount = prepared ? prepared.count : 0;
  }

  setStarsEnabled(on) {
    this._starsEnabled = Boolean(on);
  }

  get skyLoaded() { return !!this._image; }
  get starsLoaded() { return !!this._stars; }
  get starCount() { return this._starsCount; }

  _ensureBackdrop(context, useHdr) {
    if (!this._image) return false;
    if (!this._skyTex) {
      this._skyTex = new Texture({
        context,
        source: this._image,
        pixelFormat: PixelFormat.RGB,
        pixelDatatype: PixelDatatype.UNSIGNED_BYTE,
        flipY: true,
        sampler: new Sampler({
          wrapS: TextureWrap.REPEAT,
          wrapT: TextureWrap.CLAMP_TO_EDGE,
          minificationFilter: TextureMinificationFilter.LINEAR,
          magnificationFilter: TextureMagnificationFilter.LINEAR,
        }),
      });
    }

    if (!this._backdropCmd) {
      const va = new VertexArray({
        context,
        attributes: [
          {
            index: BACKDROP_ATTRS.ndc,
            vertexBuffer: Buffer.createVertexBuffer({
              context,
              typedArray: FULLSCREEN_TRIANGLE_NDC,
              usage: BufferUsage.STATIC_DRAW,
            }),
            componentsPerAttribute: 2,
            componentDatatype: ComponentDatatype.FLOAT,
          },
        ],
      });
      const self = this;
      this._backdropCmd = new DrawCommand({
        vertexArray: va,
        renderState: RenderState.fromCache({
          depthTest: { enabled: false },
          depthMask: false,
          blending: BlendingState.ALPHA_BLEND,
        }),
        primitiveType: PrimitiveType.TRIANGLES,
        pass: Pass.ENVIRONMENT,
        count: 3,
        uniformMap: {
          u_skyTex: () => self._skyTex,
          u_skyBrightness: () => GAIA_SKY_BRIGHTNESS,
        },
        owner: this,
      });
    }

    if (!this._backdropCmd.shaderProgram || this._useHdr !== useHdr) {
      const fs = new ShaderSource({
        defines: [useHdr ? 'HDR' : ''],
        sources: [BACKDROP_FS],
      });
      this._backdropCmd.shaderProgram = ShaderProgram.fromCache({
        context,
        vertexShaderSource: BACKDROP_VS,
        fragmentShaderSource: fs,
        attributeLocations: BACKDROP_ATTRS,
      });
      this._useHdr = useHdr;
    }
    return true;
  }

  _ensureStars(context) {
    if (!this._starsEnabled || !this._stars || this._stars.count === 0) return;
    if (!this._starsCmd) {
      const { dirs, colors, sizes, count } = this._stars;
      const va = new VertexArray({
        context,
        attributes: [
          {
            index: STAR_ATTRS.direction,
            vertexBuffer: Buffer.createVertexBuffer({ context, typedArray: dirs, usage: BufferUsage.STATIC_DRAW }),
            componentsPerAttribute: 3,
            componentDatatype: ComponentDatatype.FLOAT,
          },
          {
            index: STAR_ATTRS.color,
            vertexBuffer: Buffer.createVertexBuffer({ context, typedArray: colors, usage: BufferUsage.STATIC_DRAW }),
            componentsPerAttribute: 4,
            componentDatatype: ComponentDatatype.UNSIGNED_BYTE,
            normalize: true,
          },
          {
            index: STAR_ATTRS.size,
            vertexBuffer: Buffer.createVertexBuffer({ context, typedArray: sizes, usage: BufferUsage.STATIC_DRAW }),
            componentsPerAttribute: 2,
            componentDatatype: ComponentDatatype.FLOAT,
          },
        ],
      });
      const sp = ShaderProgram.fromCache({
        context,
        vertexShaderSource: STARS_VS,
        fragmentShaderSource: STARS_FS,
        attributeLocations: STAR_ATTRS,
      });
      const maxPointSize = Math.max(1, ContextLimits.maximumAliasedPointSize || 64);
      this._starsCmd = new DrawCommand({
        vertexArray: va,
        shaderProgram: sp,
        renderState: RenderState.fromCache({
          depthTest: { enabled: false },
          depthMask: false,
          blending: BlendingState.ADDITIVE_BLEND,
        }),
        primitiveType: PrimitiveType.POINTS,
        pass: Pass.ENVIRONMENT,
        count,
        uniformMap: {
          u_starAlpha: () => GAIA_STAR_ALPHA,
          u_maxPointSize: () => maxPointSize,
        },
        owner: this,
      });
    }
  }

  update(frameState, useHdr) {
    if (!this.show) return undefined;
    if (frameState.mode !== SceneMode.SCENE3D && frameState.mode !== SceneMode.MORPHING) return undefined;
    if (!frameState.passes.render) return undefined;

    if (!this._image) {
      return this._defaultSkyBox?.update(frameState, useHdr);
    }

    const ready = this._ensureBackdrop(frameState.context, useHdr);
    if (!ready) return this._defaultSkyBox?.update(frameState, useHdr);
    this._ensureStars(frameState.context);
    return this._wrapperCmd;
  }

  isDestroyed() {
    return this._destroyed;
  }

  destroy() {
    if (this._skyTex) {
      this._skyTex.destroy();
      this._skyTex = null;
    }
    if (this._backdropCmd) {
      this._backdropCmd.vertexArray?.destroy();
      this._backdropCmd.shaderProgram?.destroy();
      this._backdropCmd = null;
    }
    if (this._starsCmd) {
      this._starsCmd.vertexArray?.destroy();
      this._starsCmd.shaderProgram?.destroy();
      this._starsCmd = null;
    }
    this._destroyed = true;
    return undefined;
  }
}

/**
 * Initialize the optional Gaia all-sky backdrop and star field for an Earth Viewer.
 * Assets are fetched lazily when activated and swapped cleanly into scene.skyBox.
 */
export function initEarthGaiaSky(viewer) {
  const defaultSkyBox = viewer.scene.skyBox;
  const gaiaSkyBox = new GaiaSkyBox(defaultSkyBox);
  let enabled = false;
  let starsEnabled = true;
  let skyLoadStarted = false;
  let starsLoadStarted = false;

  function ensureSkyLoaded() {
    if (skyLoadStarted) return;
    skyLoadStarted = true;
    const img = new Image();
    img.onload = () => {
      gaiaSkyBox.setSkyImage(img);
      viewer.scene.requestRender();
    };
    img.onerror = () => {
      skyLoadStarted = false;
    };
    img.src = SKY_TEX_URL;
  }

  function ensureStarsLoaded() {
    if (starsLoadStarted) return;
    starsLoadStarted = true;
    fetch(SKY_STARS_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`earth sky stars: HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then(decodeStars)
      .then((decoded) => {
        gaiaSkyBox.setStars(prepareStars(decoded));
        viewer.scene.requestRender();
      })
      .catch(() => { starsLoadStarted = false; /* sky picture still renders without star points */ });
  }

  function setEnabled(on) {
    enabled = Boolean(on);
    if (enabled) {
      ensureSkyLoaded();
      if (starsEnabled) ensureStarsLoaded();
      viewer.scene.skyBox = gaiaSkyBox;
    } else {
      viewer.scene.skyBox = defaultSkyBox;
    }
    viewer.scene.requestRender();
  }

  function setStarsEnabled(on) {
    starsEnabled = Boolean(on);
    gaiaSkyBox.setStarsEnabled(starsEnabled);
    if (enabled && starsEnabled) ensureStarsLoaded();
    viewer.scene.requestRender();
  }

  return {
    setEnabled,
    setStarsEnabled,
    getState: () => ({
      enabled,
      starsEnabled,
      skyLoaded: gaiaSkyBox.skyLoaded,
      starsLoaded: gaiaSkyBox.starsLoaded,
      starCount: gaiaSkyBox.starCount,
    }),
  };
}
