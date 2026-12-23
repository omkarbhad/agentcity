import * as THREE from "three"
import { createTwoTierGeometry } from "@/lib/visualization/building-archetypes"
import { createBuildingDepthMaterial, type MotionClock } from "@/lib/visualization/building-motion"
import { createBuildingMaterial, type BuildingMaterial } from "./building-material"

/**
 * The buildings of the Infinite theme: one two-part box each, a body and a crown.
 *
 * Towers at least SETBACK_MIN_HEIGHT tall get a narrower crown (a setback) in the
 * vertex shader; shorter buildings keep the crown flush, so they read as a plain
 * block. The total height is never changed, height still encodes size. The facade
 * is the one all cities share, see building-material.ts.
 */

const SETBACK_MIN_HEIGHT = 6.0
const CROWN_INSET = 0.78

const DECLARATIONS = /* glsl */ `
attribute float aCrown;
attribute float aLedge;`

/** Shared by the color and depth materials so the shadow matches the silhouette. */
const SETBACK = /* glsl */ `
#ifdef USE_INSTANCING
  float ccTall = length(instanceMatrix[1].xyz);
#else
  float ccTall = 1.0;
#endif
float ccSetback = step(${SETBACK_MIN_HEIGHT.toFixed(1)}, ccTall);
if (aLedge > 0.5) transformed.y = mix(transformed.y, 0.5 - clamp(ccTall * 0.12, 0.7, 3.0) / max(ccTall, 0.001), ccSetback);
if (aCrown > 0.5) transformed.xz *= mix(1.0, ${CROWN_INSET.toFixed(2)}, ccSetback);`

function setBack(shader: { vertexShader: string }) {
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", `#include <common>\n${DECLARATIONS}`)
    .replace("#include <begin_vertex>", `#include <begin_vertex>\n${SETBACK}`)
}

export function createClassicBuildingMaterial(clock: MotionClock): BuildingMaterial {
  const material = createBuildingMaterial(clock)
  const drawFacade = material.onBeforeCompile
  material.onBeforeCompile = (shader, renderer) => {
    drawFacade.call(material, shader, renderer)
    setBack(shader)
  }
  material.customProgramCacheKey = () => "codecity-building-setback-v2"
  return material
}

/** Shadow-pass material that applies the same setback, so shadows match the crown. */
export function createClassicBuildingDepthMaterial(clock: MotionClock): THREE.MeshDepthMaterial {
  const material = createBuildingDepthMaterial(clock)
  const move = material.onBeforeCompile
  material.onBeforeCompile = (shader, renderer) => {
    move.call(material, shader, renderer)
    setBack(shader)
  }
  material.customProgramCacheKey = () => "codecity-building-depth-v3"
  return material
}

/** Unit two-part box with per-vertex flags for the setback. */
export function createClassicBuildingGeometry(count: number): THREE.BufferGeometry {
  const { geometry, ledge } = createTwoTierGeometry(count)
  const position = geometry.getAttribute("position")
  // The crown's vertices come after the body's
  const crown = Float32Array.from({ length: position.count }, (_, i) => (i < position.count / 2 ? 0 : 1))
  const ledges = Float32Array.from({ length: position.count }, (_, i) => (Math.abs(position.getY(i) - ledge) < 1e-6 ? 1 : 0))
  geometry.setAttribute("aCrown", new THREE.BufferAttribute(crown, 1))
  geometry.setAttribute("aLedge", new THREE.BufferAttribute(ledges, 1))
  return geometry
}
