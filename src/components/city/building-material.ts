import * as THREE from "three"
import type { SceneLook } from "@/lib/theme"
import { addMotion, type MotionClock } from "@/lib/visualization/building-motion"

/**
 * Facade material for the sculpted buildings: windows, corners, cornices and
 * roofs, lit by the scene's lights and shadows.
 *
 * The models already say where each vertex sits on its own wall or roof
 * (`aFace`, see building-archetypes.ts), so everything that is the same across a
 * wall is settled in the vertex shader and passed on flat. What is left per
 * pixel is small, which is what keeps a few thousand buildings cheap to draw.
 *
 * The colour of a building says something about its file, so nothing here may
 * hide it: windows are a quieter tone of that colour, fade out with distance, and
 * glow in it at night. Columns are whole on every wall, never cut at a corner.
 */

const VERTEX_HEAD = /* glsl */ `
attribute float aLit;
attribute float aPart;
attribute vec4 aFace;
varying vec2 vCcCell;
varying vec4 vCcWall;
flat varying vec4 vCcWindow;
flat varying vec4 vCcSeed;
flat varying vec4 vCcFace;

float ccSeedHash(vec2 p) {
  vec3 q = fract(p.xyx * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}`

const VERTEX_BODY = /* glsl */ `
#ifdef USE_INSTANCING
  vec3 ccSize = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  vec2 ccPlace = instanceMatrix[3].xz;
#else
  vec3 ccSize = vec3(1.0);
  vec2 ccPlace = vec2(0.0);
#endif
float ccAlong = aFace.z < 0.5 ? ccSize.x : (aFace.z < 1.5 ? ccSize.z : 0.5 * (ccSize.x + ccSize.z));
float ccHalf = aFace.y * ccAlong;
float ccHeight = (transformed.y + 0.5) * ccSize.y;
float ccCols = floor(2.0 * ccHalf / 0.38 + 0.3);
float ccPick = ccSeedHash(ccPlace * 1.73);

// Windows as shares of one cell: left, right, sill, head
vec4 ccStyle = vec4(0.23, 0.77, 0.26, 0.80);                              // single windows
if (aFace.y > 1.0) ccStyle = vec4(0.05, 0.95, 0.10, 0.94);                // drums: curtain wall
else if (ccSize.y > 1.4) {
  if (ccPick < 0.34) ccStyle = vec4(0.07, 0.93, 0.10, 0.93);              // curtain wall
  else if (ccPick < 0.67) ccStyle = vec4(0.0, 1.0, 0.32, 0.88);           // ribbon windows
}
vCcWindow = aPart < 0.5 && ccCols > 0.5 ? ccStyle : vec4(0.0);
vCcCell = vec2((aFace.x / (2.0 * aFace.y) + 0.5) * ccCols, ccHeight / 0.42);
// Walls: distance from the middle, height, share of the section. Roofs: distance from the rim.
vCcWall = vec4(aPart > 2.5 ? (1.0 - aFace.x) * ccHalf : aFace.x * ccAlong, ccHeight, aFace.w, ccHeight / ccSize.y);
vCcSeed = vec4(floor(vec2(ccPick, ccSeedHash(ccPlace.yx)) * 97.0) + floor(normal.xz * 3.0 + 4.0) * 11.0, 0.96 + 0.08 * ccPick, aLit);
vCcFace = vec4(aPart, ccHalf, normal.y, ccFresh);`

const FRAGMENT_HEAD = /* glsl */ `
uniform float uCcGlow;
uniform float uCcDay;
uniform vec3 uCcZenith;
uniform vec3 uCcHorizon;
varying vec2 vCcCell;
varying vec4 vCcWall;
flat varying vec4 vCcWindow;
flat varying vec4 vCcSeed;
flat varying vec4 vCcFace;

float ccHash(vec2 p) {
  vec3 q = fract(p.xyx * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

/** How much of a pixel (w cells wide, around x) lies between a and b of its cells. */
float ccCover(float x, float a, float b, float w) {
  vec2 e = vec2(x - 0.5 * w, x + 0.5 * w);
  vec2 i = floor(e) * (b - a) + clamp(fract(e) - a, 0.0, b - a);
  return (i.y - i.x) / w;
}`

const FRAGMENT_COLOR = /* glsl */ `
vec3 ccBase = diffuseColor.rgb * vCcSeed.z;
vec2 ccFw = max(fwidth(vCcCell), vec2(1e-3));
float ccPx = max(ccFw.x, ccFw.y);
float ccGlass = 0.0;
vec3 ccEmit = vec3(0.0);

if (vCcFace.x < 0.5 || (vCcFace.x > 1.5 && vCcFace.x < 2.5)) {
  // --- Walls and lobbies ---
  // Windows come in as you get close. From afar a wall is one even colour, so what you
  // see is which folder a file is in and how long it is, not a pattern.
  float ccNear = 1.0 - smoothstep(0.09, 0.34, ccPx);
  float ccMean = (vCcWindow.y - vCcWindow.x) * (vCcWindow.w - vCcWindow.z);
  ccGlass = vCcFace.x > 1.5 ? 0.7 : ccMean;
  float ccLit = 0.16;
  if (ccNear > 0.0 && vCcFace.x < 0.5) {
    float ccPane = ccCover(vCcCell.x, vCcWindow.x, vCcWindow.y, ccFw.x) * ccCover(vCcCell.y, vCcWindow.z, vCcWindow.w, ccFw.y);
    ccGlass = mix(ccMean, ccPane, ccNear);
    float ccRoom = ccHash(floor(vCcCell) + vCcSeed.xy);
    ccLit = mix(ccLit, step(0.8, ccRoom) * (0.6 + 2.0 * (ccRoom - 0.8)), ccNear);
  }

  float ccLine = 0.035 + ccPx * 0.2;
  float ccCorner = vCcFace.y < 0.2 || vCcFace.y > 40.0 ? 0.0 : 1.0 - smoothstep(ccLine * 0.5, ccLine, vCcFace.y - abs(vCcWall.x));
  vec3 ccWallCol = ccBase * (1.0 + 0.16 * ccCorner * (1.0 - smoothstep(0.35, 1.0, ccPx)));
  diffuseColor.rgb = mix(ccWallCol, ccBase * mix(0.58, 0.68, uCcDay), ccGlass);

  // Darker where a wall meets a terrace or the street, a little lighter towards the top
  float ccFoot = min(vCcWall.y, vCcWall.z * 6.0);
  diffuseColor.rgb *= mix(0.72, 1.0, smoothstep(-0.1, 0.9, ccFoot)) * mix(0.92, 1.08, vCcWall.w);

  // Lit rooms glow in the colour of the building, never in one of their own
  ccEmit = (ccBase * 1.1 + vec3(0.07, 0.05, 0.02)) * ccGlass * ccLit * uCcGlow * vCcSeed.w;
} else if (vCcFace.x > 2.5) {
  // --- Roofs: a bright parapet around a slightly sunken deck ---
  float ccPix = max(fwidth(vCcWall.x), 1e-3);
  float ccParapet = 1.0 - smoothstep(0.055, 0.055 + ccPix, vCcWall.x);
  float ccShade = 1.0 - 0.30 * exp(-max(vCcWall.x - 0.055, 0.0) * 9.0);
  diffuseColor.rgb = ccBase * mix(0.84 * ccShade, 1.16, ccParapet) * mix(0.92, 1.06, uCcDay);
} else {
  // --- Cornices, columns and plinths ---
  diffuseColor.rgb = ccBase * mix(1.02, 1.10, uCcDay);
}`

const FRAGMENT_GLASS = /* glsl */ `
if (ccGlass > 0.01) {
  vec3 ccView = normalize(vViewPosition);
  vec3 ccBounce = reflect(-ccView, normal);
  vec3 ccWorld = normalize((vec4(ccBounce, 0.0) * viewMatrix).xyz);
  vec3 ccSky = mix(uCcHorizon, uCcZenith, smoothstep(0.0, 0.7, ccWorld.y)) * mix(0.45, 1.0, smoothstep(-0.35, 0.05, ccWorld.y));
  float ccGraze = 1.0 - max(dot(ccView, normal), 0.0);
  float ccMirror = 0.04 + 0.34 * ccGraze * ccGraze * ccGraze;
  float ccSun = pow(max(dot(ccWorld, vec3(0.5379, 0.7655, 0.3517)), 0.0), 60.0);
  ccEmit += ccGlass * (ccSky * ccMirror + ccSun * mix(0.2, 0.4, uCcDay));
}
// A building that rises or flies glows in its own colour until it stands
totalEmissiveRadiance += ccEmit + ccBase * vCcFace.w * mix(0.85, 0.3, uCcDay);`

export type BuildingMaterial = THREE.MeshLambertMaterial & {
  userData: { setLook: (look: SceneLook, isLight: boolean) => void }
}

export function createBuildingMaterial(clock: MotionClock): BuildingMaterial {
  const material = new THREE.MeshLambertMaterial() as BuildingMaterial
  const uniforms = {
    uCcGlow: { value: 0 },
    uCcDay: { value: 0 },
    uCcZenith: { value: new THREE.Color() },
    uCcHorizon: { value: new THREE.Color() },
  }
  material.userData.setLook = (look, isLight) => {
    uniforms.uCcGlow.value = look.windowGlow
    uniforms.uCcDay.value = isLight ? 1 : 0
    uniforms.uCcZenith.value.set(look.sky.zenith)
    uniforms.uCcHorizon.value.set(look.sky.horizon)
  }

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    addMotion(shader, clock, VERTEX_BODY)
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>\n${VERTEX_HEAD}`)
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${FRAGMENT_HEAD}`)
      .replace("#include <color_fragment>", `#include <color_fragment>\n${FRAGMENT_COLOR}`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${FRAGMENT_GLASS}`)
  }
  material.customProgramCacheKey = () => "codecity-building-v9"
  return material
}
