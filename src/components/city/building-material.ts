import * as THREE from "three"

/**
 * Architectural PBR facade material for the 5 sculpted 3D building archetypes.
 *
 * Combines our 5 real 3D building structures (octagonal skyscraper, cylindrical
 * glass drum, slanted tower, L-shaped terraced block, sculpted pavilion) with
 * crisp, high-contrast close-up window architecture:
 * - clear wall-to-glass contrast (cladding carries rich district colour, glass is
 *   deeply recessed reflective slate/sapphire with sky gradient & diagonal sheen)
 * - sharp top-of-window lintel shadow reveals (`ccReveal`) & floor spandrel bands
 * - symmetrical mullions and punched/ribbon/curtain-wall window styles
 * - warm golden + cool studio-white lit office bays at dusk with crisp dark frames
 * - guards atan(0, 0) on horizontal roof caps so roofs never produce NaN artifacts
 */

const VERTEX_DECLARATIONS = /* glsl */ `
attribute float aLit;
attribute float aPart;
attribute float aCurved;
varying vec3 vCcObjPos;
varying vec3 vCcObjNormal;
varying vec3 vCcScale;
varying vec2 vCcSeed;
varying float vCcLit;
varying float vCcPart;
varying float vCcCurved;`

const FACADE_FRAGMENT = /* glsl */ `
float ccTone = 0.93 + 0.14 * ccHash(vec3(vCcSeed * 0.291, 5.0));
vec3 ccBase = diffuseColor.rgb * ccTone;
float ccH = (vCcObjPos.y + 0.5) * vCcScale.y;
float ccHeightGrad = clamp(ccH / max(vCcScale.y, 0.01), 0.0, 1.0);
float ccSide = 1.0 - step(0.65, abs(vCcObjNormal.y));

// Horizontal coordinate U along the wall: cylindrical arc length on curved drums,
// centered world-space face coordinate on planar/chamfered/L-shaped walls.
float ccRadius = (vCcScale.x + vCcScale.z) * 0.25;
float ccOnX = step(0.5, abs(vCcObjNormal.x));
float ccW = mix(vCcScale.x, vCcScale.z, ccOnX);
float ccPlanarU = mix((vCcObjPos.x + 0.5) * vCcScale.x, (vCcObjPos.z + 0.5) * vCcScale.z, ccOnX);
float ccU = ccPlanarU;
if (vCcCurved > 0.5 && (abs(vCcObjPos.x) + abs(vCcObjPos.z)) > 1e-4) {
  ccU = atan(vCcObjPos.z, vCcObjPos.x) * ccRadius;
}
float ccFaceId = (abs(vCcObjNormal.x) + abs(vCcObjNormal.z)) > 1e-4
  ? floor(atan(vCcObjNormal.z, vCcObjNormal.x) * 1.273 + 4.5)
  : 0.0;

// Window grid in world units, centered cleanly on planar faces so mullions align symmetrically
const float CC_COL = 0.36;
const float CC_FLOOR = 0.42;
float ccCols = max(1.0, floor((ccW - 0.12) / CC_COL));
float ccOff = mix((ccW - ccCols * CC_COL) * 0.5, 0.0, step(0.5, vCcCurved));
vec2 ccCell = vec2((ccU - ccOff) / CC_COL, ccH / CC_FLOOR);
vec2 ccId = floor(ccCell);
vec2 ccFr = fract(ccCell);
vec2 ccFw = max(fwidth(ccCell), vec2(1e-4));
float ccFar = smoothstep(0.16, 0.48, max(ccFw.x, ccFw.y));
float ccFarY = smoothstep(0.16, 0.48, ccFw.y);

// 0 = curtain wall (curved drums & tall glass towers), 1 = horizontal ribbon bands, 2 = classic punched windows
float ccStyle = step(0.5, vCcCurved) > 0.5
  ? 0.0
  : (vCcScale.y < 2.0 ? 2.0 : floor(ccHash(vec3(vCcSeed * 0.173, 1.0)) * 2.999));

float isFacade = step(vCcPart, 0.5) * ccSide;
float isTrim = step(0.5, vCcPart) * step(vCcPart, 1.5);
float isLobby = step(1.5, vCcPart) * step(vCcPart, 2.5);
float isRoof = max(step(2.5, vCcPart), step(0.65, vCcObjNormal.y) * (1.0 - isTrim));

float ccMullion = ccBand(ccFr.x, 0.10, 0.90, ccFw.x);
float ccFloorBand = ccBand(ccFr.y, 0.24, 0.88, ccFw.y);
float ccHead = ccStyle < 0.5 ? 0.92 : (ccStyle < 1.5 ? 0.88 : 0.80);
float ccGlassMask = 0.0;
if (ccStyle < 0.5) {
  ccGlassMask = mix(ccMullion * ccBand(ccFr.y, 0.12, 0.92, ccFw.y), 0.72, ccFar);
} else if (ccStyle < 1.5) {
  ccGlassMask = mix(ccMullion * ccFloorBand, 0.54, ccFar);
} else {
  ccGlassMask = mix(ccBand(ccFr.x, 0.22, 0.78, ccFw.x) * ccBand(ccFr.y, 0.26, 0.80, ccFw.y), 0.34, ccFar);
}
ccGlassMask *= isFacade;

// Crisp architectural lintel shadow reveal along the top of every window pane + floor spandrel rhythm
float ccReveal = isFacade * (1.0 - ccFar) * ccBand(ccFr.y, ccHead - 0.09, ccHead, ccFw.y) * step(0.02, ccGlassMask);
float ccSpandrel = isFacade * (1.0 - mix(ccFloorBand, 0.5, ccFarY));

float ccGlass = clamp(ccGlassMask + isLobby * ccSide * 0.92, 0.0, 1.0);

// Rich wall-to-window contrast so individual panes & frames pop crisply when zoomed in:
// Dusk: vibrant district-tinted architectural cladding vs deep dark sapphire glass
// Day: sunlit tinted limestone cladding vs crisp dark slate-blue reflective glass
vec3 ccDuskWall = mix(vec3(0.14, 0.16, 0.21), ccBase, 0.88);
vec3 ccDayWall  = mix(vec3(0.76, 0.80, 0.86), ccBase * 0.94, 0.92);
vec3 ccWallCol  = mix(ccDuskWall, ccDayWall, uDayMode);

float ccStreak = smoothstep(0.30, 0.0, abs(fract((ccU + ccH) * 0.15 + vCcSeed.x * 0.37) - 0.5));
float ccPaneY = mix(clamp(ccFr.y, 0.0, 1.0), 0.5, ccFar);

vec3 ccDuskGlass = ccBase * 0.24 + vec3(0.025, 0.042, 0.072) + vec3(0.03, 0.055, 0.10) * ccHeightGrad;
ccDuskGlass += vec3(0.56, 0.76, 0.98) * (0.045 + 0.09 * smoothstep(0.3, 0.95, ccPaneY) + 0.05 * ccStreak) * (1.0 - ccFar * 0.4);

vec3 ccDayGlass = mix(vec3(0.08, 0.17, 0.30), ccBase * 0.24, 0.25) + vec3(0.09, 0.16, 0.25) * ccHeightGrad;
ccDayGlass += vec3(0.90, 0.96, 1.0) * (0.07 + 0.14 * smoothstep(0.3, 0.95, ccPaneY) + 0.10 * ccStreak) * (1.0 - ccFar * 0.32);

vec3 ccGlassCol = mix(ccDuskGlass, ccDayGlass, uDayMode);

// Protruding 3D cornices, spandrel rings, columns, and crown collars
vec3 ccDuskTrim = mix(vec3(0.22, 0.26, 0.34), ccBase * 1.08, 0.80);
vec3 ccDayTrim  = mix(vec3(0.86, 0.90, 0.95), ccBase * 0.96, 0.80);
vec3 ccTrimCol  = mix(ccDuskTrim, ccDayTrim, uDayMode);

// Roof decks & pavilion skylight roofs carry crisp district colour
vec3 ccDuskRoof = mix(vec3(0.14, 0.17, 0.22), ccBase * 0.98, 0.92);
vec3 ccDayRoof  = mix(vec3(0.84, 0.88, 0.93), ccBase * 0.95, 0.92);
vec3 ccRoofCol  = mix(ccDuskRoof, ccDayRoof, uDayMode);

vec3 ccCol = mix(ccWallCol, ccGlassCol, ccGlass);
ccCol *= 1.0 - mix(0.26, 0.28, uDayMode) * ccReveal;
ccCol *= 1.0 - mix(0.14, 0.15, uDayMode) * ccSpandrel * (1.0 - ccGlassMask);
ccCol = mix(ccCol, ccTrimCol, isTrim);
ccCol = mix(ccCol, ccRoofCol, isRoof * (1.0 - isTrim));

// Street-level ambient occlusion + vertical sky lift
ccCol *= mix(1.0, mix(mix(0.52, 0.62, uDayMode), 1.0, smoothstep(0.0, 0.95, ccH)), ccSide);
ccCol *= mix(1.0, mix(mix(0.78, 0.82, uDayMode), 1.06, smoothstep(0.0, 8.5, ccH)), ccSide);
diffuseColor.rgb = ccCol;

// Crisp dusk interior office lights (individual & clustered bays with dark mullions between panes)
float ccR1 = ccHash(vec3(ccId, ccFaceId) + vec3(vCcSeed * 0.731, 0.0));
float ccR2 = ccHash(vec3(ccId.yx, ccFaceId + 7.0) + vec3(vCcSeed.yx * 1.37, 3.0));
float ccFloorBusy = ccHash(vec3(ccId.y, ccFaceId + 3.0, vCcSeed.x * 0.517));
float ccBayCluster = ccHash(vec3(floor(ccId.x * 0.5), ccId.y, ccFaceId + vCcSeed.x * 0.23));
float ccLitProb = 0.16 + 0.30 * ccFloorBusy * step(0.30, ccBayCluster);
float ccLit = step(ccR1, ccLitProb) * (0.52 + 0.48 * ccR2);
float ccFarLit = (0.16 + 0.22 * ccFloorBusy) * smoothstep(1.2, 4.5, vCcScale.y);
ccLit = mix(ccLit, ccFarLit, ccFar);

vec3 ccWarmLight = vec3(1.0, 0.88, 0.64);
vec3 ccCoolLight = vec3(0.84, 0.94, 1.0);
vec3 ccBayLight = mix(ccWarmLight, ccCoolLight, step(0.76, ccR2) * 0.75);
float ccCrownGlow = isTrim * step(0.88, ccHeightGrad) * step(6.5, vCcScale.y) * 0.45;
vec3 ccEmit = (
  ccBayLight * ccGlassMask * ccLit * 1.38 +
  ccWarmLight * isLobby * ccSide * 0.26 +
  mix(ccWarmLight, ccBase + vec3(0.25), 0.55) * ccCrownGlow
) * uWindowGlow * vCcLit;`

export function createBuildingMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.62, metalness: 0.14 })
  const uniforms = {
    uWindowGlow: { value: 0.65 },
    uDayMode: { value: 0.0 },
  }
  material.userData.windowGlow = uniforms.uWindowGlow
  material.userData.dayMode = uniforms.uDayMode

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWindowGlow = uniforms.uWindowGlow
    shader.uniforms.uDayMode = uniforms.uDayMode

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${VERTEX_DECLARATIONS}`)
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec3 ccScale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  vec2 ccSeedV = instanceMatrix[3].xz;
#else
  vec3 ccScale = vec3(1.0);
  vec2 ccSeedV = vec2(0.0);
#endif
vCcObjPos = transformed;
vCcObjNormal = normal;
vCcScale = ccScale;
vCcSeed = ccSeedV;
vCcLit = aLit;
vCcPart = aPart;
vCcCurved = aCurved;`
      )

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform float uWindowGlow;
uniform float uDayMode;
varying vec3 vCcObjPos;
varying vec3 vCcObjNormal;
varying vec3 vCcScale;
varying vec2 vCcSeed;
varying float vCcLit;
varying float vCcPart;
varying float vCcCurved;

float ccHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float ccBand(float x, float a, float b, float w) {
  return smoothstep(a - w, a + w, x) - smoothstep(b - w, b + w, x);
}`
      )
      .replace("#include <color_fragment>", `#include <color_fragment>\n${FACADE_FRAGMENT}`)
      .replace(
        "#include <metalnessmap_fragment>",
        `#include <metalnessmap_fragment>
roughnessFactor = mix(roughnessFactor, mix(0.14, 0.11, uDayMode), ccGlass);
metalnessFactor = mix(metalnessFactor, mix(0.50, 0.38, uDayMode), ccGlass);
roughnessFactor = mix(roughnessFactor, 0.36, isTrim);
metalnessFactor = mix(metalnessFactor, 0.32, isTrim);`
      )
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\ntotalEmissiveRadiance += ccEmit;`)
  }

  material.customProgramCacheKey = () => "codecity-building-arch-v5"
  return material
}
