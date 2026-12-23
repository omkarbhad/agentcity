import { useEffect, useMemo } from "react"
import { useThree } from "@react-three/fiber"
import * as THREE from "three"

/** Stone, grass and sand, painted in world space so neighbouring slabs and islands run on into each other. */

const NOISE = /* glsl */ `
varying vec3 vCcWorldPos;
varying vec3 vCcWorldNormal;
uniform vec3 uCcAlt;
uniform float uCcWaterY;
uniform float uCcTint;
float ccHash(vec2 p) {
  vec3 q = fract(p.xyx * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float ccNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(ccHash(i), ccHash(i + vec2(1.0, 0.0)), f.x),
             mix(ccHash(i + vec2(0.0, 1.0)), ccHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float ccFbm(vec2 p) {
  const mat2 turn = mat2(0.80, -0.60, 0.60, 0.80);
  float v = 0.62 * ccNoise(p);
  return v + 0.38 * ccNoise(turn * p * 2.13 + vec2(5.7, 8.3));
}
/** Pavers in a running bond: a tone per slab and dark joints, gone before they get thinner than a pixel. */
float ccPavers(vec2 p, float tone, float joint) {
  p.x += mod(floor(p.y), 2.0) * 0.5;
  vec2 w = max(fwidth(p), vec2(1e-4));
  float seen = 1.0 - smoothstep(0.14, 0.38, max(w.x, w.y));
  if (seen <= 0.0) return 1.0;
  vec2 edge = min(fract(p), 1.0 - fract(p));
  float line = smoothstep(0.0, w.x * 1.6, edge.x) * smoothstep(0.0, w.y * 1.6, edge.y);
  return 1.0 + ((ccHash(floor(p)) - 0.5) * tone - (1.0 - line) * joint) * seen;
}`

const PAINT = {
  deck: /* glsl */ `
float ccGrain = ccFbm(vCcWorldPos.xz * 0.16) * 0.7 + ccNoise(vCcWorldPos.xz * 0.95) * 0.3;
diffuseColor.rgb = mix(diffuseColor.rgb, uCcAlt, clamp((ccGrain - 0.3) * 1.2, 0.0, 1.0));`,
  plot: /* glsl */ `
diffuseColor.rgb = mix(diffuseColor.rgb, vCcTint.rgb, vCcTint.a * uCcTint);
diffuseColor.rgb *= vCcWorldNormal.y > 0.9 ? ccPavers(vCcWorldPos.xz * 1.45, 0.06, 0.07) : 0.7;`,
  promenade: /* glsl */ `
float ccTop = smoothstep(0.80, 0.94, vCcWorldNormal.y);
diffuseColor.rgb = mix(diffuseColor.rgb, uCcAlt, clamp((ccFbm(vCcWorldPos.xz * 0.42) - 0.3) * 0.8, 0.0, 1.0));
diffuseColor.rgb *= mix(0.78, ccPavers(vCcWorldPos.xz * 1.15, 0.12, 0.16), ccTop);`,
  wall: /* glsl */ `
float ccRough = ccFbm(vCcWorldPos.xz * 0.36 + vec2(vCcWorldPos.y * 0.5, -vCcWorldPos.y * 0.35));
// Courses of stone, shaded under the coping and dark where the tide keeps them wet
float ccCourse = smoothstep(0.0, 0.14, abs(fract(vCcWorldPos.y * 1.45) - 0.5));
diffuseColor.rgb = mix(diffuseColor.rgb, uCcAlt, ccRough * 0.5) * (0.88 + 0.24 * ccRough) * mix(0.84, 1.0, ccCourse);
diffuseColor.rgb *= 1.0 - 0.26 * smoothstep(-0.78, -0.35, vCcWorldPos.y);
diffuseColor.rgb *= mix(0.5, 1.0, smoothstep(0.0, 0.95, vCcWorldPos.y - uCcWaterY));`,
  turf: /* glsl */ `
float ccMeadow = ccFbm(vCcWorldPos.xz * 0.5) * 0.65 + ccNoise(vCcWorldPos.xz * 3.1) * 0.35;
diffuseColor.rgb = mix(diffuseColor.rgb, uCcAlt, clamp((ccMeadow - 0.25) * 1.5, 0.0, 1.0));`,
  sand: /* glsl */ `
float ccDune = ccFbm(vCcWorldPos.xz * 0.55);
diffuseColor.rgb = mix(diffuseColor.rgb, uCcAlt, ccDune * 0.5);
diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(0.0, 0.42, vCcWorldPos.y - uCcWaterY + (ccDune - 0.5) * 0.16));`,
}

function createGroundMaterial(paint: keyof typeof PAINT, flatShading: boolean) {
  const material = new THREE.MeshLambertMaterial({ flatShading })
  const uniforms = { uCcAlt: { value: new THREE.Color() }, uCcWaterY: { value: 0 }, uCcTint: { value: 1 } }
  // Plots carry the colour of their folder, see buildPlots
  const tinted = paint === "plot"
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vCcWorldPos;\nvarying vec3 vCcWorldNormal;${tinted ? "\nattribute vec4 aTint;\nvarying vec4 vCcTint;" : ""}`)
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>\nvCcWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvCcWorldNormal = mat3(modelMatrix) * objectNormal;${tinted ? "\nvCcTint = aTint;" : ""}`
      )
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${tinted ? "varying vec4 vCcTint;\n" : ""}${NOISE}`)
      .replace("#include <color_fragment>", `#include <color_fragment>\n${PAINT[paint]}`)
  }
  material.customProgramCacheKey = () => `codecity-ground-${paint}`
  return { material, uniforms }
}

/** `color` varies towards `alt`; walls and sand are wet below `waterY`; plots show their folder's colour by `tint`. */
export function useGroundMaterial(
  paint: keyof typeof PAINT,
  color: string,
  alt: string,
  { waterY = -100, flatShading = false, tint = 1 } = {}
): THREE.Material {
  const invalidate = useThree((s) => s.invalidate)
  const { material, uniforms } = useMemo(() => createGroundMaterial(paint, flatShading), [paint, flatShading])
  useEffect(() => () => material.dispose(), [material])
  useEffect(() => {
    material.color.set(color)
    uniforms.uCcAlt.value.set(alt)
    uniforms.uCcWaterY.value = waterY
    uniforms.uCcTint.value = tint
    invalidate()
  }, [material, uniforms, color, alt, waterY, tint, invalidate])
  return material
}
