"use client"

import { useEffect, useMemo, useRef } from "react"
import * as THREE from "three"
import { useFrame, useThree } from "@react-three/fiber"
import type { CitySnapshot } from "@/lib/types/city"
import type { CityBounds } from "@/lib/visualization/city-bounds"
import { getCityBounds } from "@/lib/visualization/city-bounds"
import { useSceneLook } from "@/lib/theme"
import { useResolvedTheme, useSettings, type IslandLayout, type TerrainStyle } from "@/lib/settings"
import {
  buildIslandPlan,
  buildLoftedGeometry,
  buildShorelineSdfTexture,
  scaleContour,
  type BridgeSpan,
  type IslandPlan,
  type IslandPolygon,
} from "@/lib/visualization/island-geometry"

function gridCell(spread: number): number {
  return Math.max(1, 2 ** Math.round(Math.log2(spread / 40)))
}

function seeded(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return s - Math.floor(s)
}

interface IslandGroundProps {
  snapshot?: CitySnapshot
  cityBounds?: CityBounds
  farPlane: number
  terrainStyle: Exclude<TerrainStyle, "plain">
  islandLayout: IslandLayout
  staticPreview?: boolean
}

const WATER_Y: Record<Exclude<TerrainStyle, "plain">, number> = {
  seawall: -1.75,
  organic: -1.05,
  plinth: -3.35,
}

/**
 * Infinite ocean plane with animated ripples, Fresnel sky reflection,
 * specular key-light glint, SDF-driven shoreline shallows & foam, and
 * seamless radial horizon fog fade.
 */
function OceanWater({
  plan,
  center,
  fadeStart,
  fadeEnd,
  terrainStyle,
  staticPreview,
}: {
  plan: IslandPlan
  center: readonly [number, number]
  fadeStart: number
  fadeEnd: number
  terrainStyle: Exclude<TerrainStyle, "plain">
  staticPreview?: boolean
}) {
  const look = useSceneLook()
  const isLight = useResolvedTheme() === "light"
  const invalidate = useThree((s) => s.invalidate)
  const waterY = WATER_Y[terrainStyle]

  const sdfTexture = useMemo(() => {
    const contours = plan.islands.map((isl) =>
      terrainStyle === "organic" ? isl.organicBeachContour : isl.outerContour
    )
    return buildShorelineSdfTexture(contours, plan.sdfBounds, 256)
  }, [plan, terrainStyle])

  useEffect(() => () => sdfTexture.dispose(), [sdfTexture])

  const material = useMemo(() => {
    const m = new THREE.ShaderMaterial({
      // Match NightSky & scene background (not tone-mapped) so the ocean horizon is seamless
      toneMapped: false,
      uniforms: {
        uTime: { value: 1.5 },
        uDeep: { value: new THREE.Color(look.island.waterDeep) },
        uShallow: { value: new THREE.Color(look.island.waterShallow) },
        uFoam: { value: new THREE.Color(look.island.waterFoam) },
        uSpecular: { value: new THREE.Color(look.island.waterSpecular) },
        uCityGlow: { value: new THREE.Color(look.island.waterCityGlow) },
        uZenith: { value: new THREE.Color(look.sky.zenith) },
        uHorizon: { value: new THREE.Color(look.fog) },
        uCenter: { value: new THREE.Vector2(center[0], center[1]) },
        uFade: { value: new THREE.Vector2(fadeStart, fadeEnd) },
        uSdfTex: { value: sdfTexture },
        uSdfOrigin: { value: new THREE.Vector2(plan.sdfBounds.minX, plan.sdfBounds.minZ) },
        uSdfSize: { value: new THREE.Vector2(plan.sdfBounds.sizeX, plan.sdfBounds.sizeZ) },
        uSdfMaxDist: { value: plan.sdfBounds.maxDist },
        uShallowDist: { value: 3.8 },
        uFoamStrength: { value: 0.5 },
        uDayMode: { value: isLight ? 1.0 : 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uDeep;
        uniform vec3 uShallow;
        uniform vec3 uFoam;
        uniform vec3 uSpecular;
        uniform vec3 uCityGlow;
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec2 uCenter;
        uniform vec2 uFade;
        uniform sampler2D uSdfTex;
        uniform vec2 uSdfOrigin;
        uniform vec2 uSdfSize;
        uniform float uSdfMaxDist;
        uniform float uShallowDist;
        uniform float uFoamStrength;
        uniform float uDayMode;
        varying vec3 vWorldPos;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash(i);
          float b = hash(i + vec2(1.0, 0.0));
          float c = hash(i + vec2(0.0, 1.0));
          float d = hash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        float swellHeight(vec2 p, float t) {
          const mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
          vec2 warp = vec2(
            noise(p * 0.055 + vec2(t * 0.09, -t * 0.07)),
            noise(p * 0.055 + vec2(6.4 - t * 0.08, 2.1 + t * 0.10))
          );
          vec2 q = p * 0.075 + warp * 0.45;
          float v = 0.62 * noise(q + vec2(t * 0.16, t * 0.11));
          q = rot * (p * 0.155 + warp * 0.35) + vec2(9.2, 4.7);
          v += 0.38 * noise(q + vec2(-t * 0.14, t * 0.19));
          return v;
        }

        float chopHeight(vec2 p, float t) {
          const mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
          vec2 q = p * 0.36;
          float v = 0.52 * noise(q + vec2(t * 0.34, -t * 0.24));
          q = rot * (p * 0.74) + vec2(5.1, 12.3);
          v += 0.31 * noise(q + vec2(-t * 0.29, t * 0.38));
          q = rot * (rot * (p * 1.48)) + vec2(14.8, 3.4);
          v += 0.17 * noise(q + vec2(t * 0.42, t * 0.31));
          return v;
        }

        void main() {
          vec2 xz = vWorldPos.xz;
          float distFromCenter = length(xz - uCenter);
          float distFade = pow(smoothstep(uFade.x * 1.05, uFade.y, distFromCenter), 1.35);

          vec2 sdfUv = (xz - uSdfOrigin) / uSdfSize;
          float inSdf = step(0.0, sdfUv.x) * step(sdfUv.x, 1.0) * step(0.0, sdfUv.y) * step(sdfUv.y, 1.0);
          float shoreNorm = mix(1.0, texture2D(uSdfTex, clamp(sdfUv, 0.002, 0.998)).r, inSdf);

          // Anti-aliased two-scale ocean normals via true finite differences
          float camDist = length(cameraPosition - vWorldPos);
          float chopAtten = 1.0 - smoothstep(45.0, 230.0, camDist);
          float swellAtten = 1.0 - smoothstep(uFade.x * 0.5, uFade.y * 0.98, distFromCenter);

          float eps = 0.16;
          float hS0 = swellHeight(xz, uTime);
          float hSx = swellHeight(xz + vec2(eps, 0.0), uTime);
          float hSz = swellHeight(xz + vec2(0.0, eps), uTime);
          vec2 dSwell = vec2((hS0 - hSx) / eps, (hS0 - hSz) / eps);

          float hC0 = chopHeight(xz, uTime);
          float hCx = chopHeight(xz + vec2(eps, 0.0), uTime);
          float hCz = chopHeight(xz + vec2(0.0, eps), uTime);
          vec2 dChop = vec2((hC0 - hCx) / eps, (hC0 - hCz) / eps);

          vec2 grad = dSwell * 0.44 * swellAtten + dChop * 0.26 * chopAtten;
          vec3 N = normalize(vec3(grad.x, 1.0, grad.y));

          vec3 V = normalize(cameraPosition - vWorldPos);

          // Natural exponential coastal depth absorption + volumetric wave troughs & crests
          float shoreDist = shoreNorm * uSdfMaxDist;
          float effShoreDist = max(0.0, shoreDist + (hS0 - 0.5) * 1.8);
          float shallowMix = exp(-effShoreDist / max(uShallowDist, 0.5)) * inSdf;
          vec3 waterCol = mix(uDeep, uShallow, shallowMix * mix(0.62, 0.86, uDayMode));

          float waveRel = (hS0 * 0.65 + hC0 * 0.35 - 0.5) * swellAtten;
          waterCol *= 1.0 + waveRel * mix(0.28, 0.22, uDayMode);
          waterCol += mix(uShallow * 0.12, vec3(0.06, 0.26, 0.32), uDayMode) * smoothstep(0.12, 0.48, waveRel) * 0.42;

          // Sunlit nearshore caustics shimmer in Light mode
          if (uDayMode > 0.5 && inSdf > 0.5 && shoreDist < uShallowDist * 1.15) {
            const mat2 rotC = mat2(0.80, -0.60, 0.60, 0.80);
            float c1 = noise(xz * 1.25 + vec2(uTime * 0.38, -uTime * 0.27));
            float c2 = noise((rotC * xz) * 1.45 - vec2(uTime * 0.31, uTime * 0.25));
            float caustic = pow(clamp(1.0 - abs(c1 - c2) * 3.4, 0.0, 1.0), 2.6);
            waterCol += vec3(0.62, 0.94, 1.0) * caustic * shallowMix * 0.18 * uDayMode;
          }

          // Sky-gradient Schlick Fresnel reflection
          vec3 R = reflect(-V, N);
          vec3 skyRefl = mix(uHorizon, uZenith, smoothstep(0.0, 0.52, clamp(R.y, 0.0, 1.0)));
          float ndv = max(dot(N, V), 0.0);
          float fresnel = 0.03 + 0.97 * pow(1.0 - ndv, 4.0);
          waterCol = mix(waterCol, skyRefl * mix(1.06, 1.0, uDayMode), fresnel * mix(0.68, 0.56, uDayMode));

          // Dual key + opposite-azimuth grazing specular glints on wave facets
          vec3 L1 = normalize(vec3(52.0, 74.0, 34.0));
          vec3 L2 = normalize(vec3(-34.0, 26.0, -44.0));
          vec3 H1 = normalize(L1 + V);
          vec3 H2 = normalize(L2 + V);
          float spec1 = pow(max(dot(N, H1), 0.0), mix(96.0, 140.0, uDayMode)) * (0.35 + 0.65 * chopAtten);
          float spec2 = pow(max(dot(N, H2), 0.0), mix(110.0, 160.0, uDayMode)) * (0.3 + 0.7 * chopAtten);
          float broad = (pow(max(dot(N, H1), 0.0), 18.0) * 0.6 + pow(max(dot(N, H2), 0.0), 22.0) * 0.4) * mix(0.11, 0.09, uDayMode) * swellAtten;
          waterCol += uSpecular * (spec1 * mix(0.55, 0.85, uDayMode) + spec2 * mix(0.48, 0.65, uDayMode) + broad);

          // Grounded shoreline contact AO so island walls sit solidly in water
          float contactAO = 1.0 - mix(0.40, 0.32, uDayMode) * (1.0 - smoothstep(0.0, 1.1, shoreDist)) * inSdf;
          waterCol *= contactAO;

          // Broken waterfront city-light ripple reflections in Dusk mode
          if (uDayMode < 0.5 && inSdf > 0.5) {
            float rippleBreak = smoothstep(0.46, 0.86, hC0) * (0.4 + 0.6 * clamp(length(grad) * 2.5, 0.0, 1.0));
            float glowBand = exp(-shoreDist / 2.8) * (1.0 - smoothstep(0.0, 0.35, shoreDist) * 0.3);
            waterCol += uCityGlow * glowBand * rippleBreak * 0.24 * (1.0 - uDayMode);
          }

          // Crisp organic shoreline foam & undulating wave-lap
          float foamNoise = noise(xz * 1.15 + vec2(uTime * 0.22, -uTime * 0.17));
          float contactFoam = (1.0 - smoothstep(0.0, 0.38 + foamNoise * 0.24, shoreDist)) * smoothstep(0.22, 0.65, foamNoise + 0.25);
          float lapDist = uShallowDist * 0.58;
          float lapWave = sin(shoreDist * 2.2 - uTime * 2.1 + hS0 * 3.5 + foamNoise * 1.8);
          float lapFoam = (1.0 - smoothstep(0.25, lapDist, shoreDist))
            * smoothstep(0.55, 0.94, lapWave)
            * smoothstep(0.28, 0.72, foamNoise)
            * 0.62;
          float foam = clamp(contactFoam + lapFoam, 0.0, 1.0) * uFoamStrength * inSdf;
          waterCol = mix(waterCol, uFoam, foam);

          vec3 finalCol = mix(waterCol, uHorizon, distFade);

          gl_FragColor = vec4(finalCol, 1.0);
          #include <colorspace_fragment>
        }
      `,
    })
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => () => material.dispose(), [material])

  useEffect(() => {
    const u = material.uniforms
    u.uDeep.value.set(look.island.waterDeep)
    u.uShallow.value.set(
      terrainStyle === "organic" ? look.island.waterOrganicShallow : look.island.waterShallow
    )
    u.uFoam.value.set(look.island.waterFoam)
    u.uSpecular.value.set(look.island.waterSpecular)
    u.uCityGlow.value.set(look.island.waterCityGlow)
    u.uZenith.value.set(look.sky.zenith)
    u.uHorizon.value.set(look.fog)
    u.uDayMode.value = isLight ? 1.0 : 0.0
    u.uCenter.value.set(center[0], center[1])
    u.uFade.value.set(fadeStart, fadeEnd)
    u.uSdfTex.value = sdfTexture
    u.uSdfOrigin.value.set(plan.sdfBounds.minX, plan.sdfBounds.minZ)
    u.uSdfSize.value.set(plan.sdfBounds.sizeX, plan.sdfBounds.sizeZ)
    u.uSdfMaxDist.value = plan.sdfBounds.maxDist
    u.uShallowDist.value = terrainStyle === "organic" ? 7.0 : terrainStyle === "seawall" ? 3.8 : 2.8
    u.uFoamStrength.value = terrainStyle === "organic" ? 0.78 : terrainStyle === "seawall" ? 0.5 : 0.36
    invalidate()
  }, [material, look, isLight, center, fadeStart, fadeEnd, sdfTexture, plan, terrainStyle, invalidate])

  useFrame((_, delta) => {
    if (staticPreview) return
    material.uniforms.uTime.value += Math.min(delta, 0.05)
  })

  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[center[0], waterY, center[1]]} material={material} renderOrder={-1}>
      <planeGeometry args={[fadeEnd * 2.4, fadeEnd * 2.4]} />
    </mesh>
  )
}

const ISLAND_NOISE_GLSL = /* glsl */ `
float ccGHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float ccGNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(ccGHash(i), ccGHash(i + vec2(1.0, 0.0)), f.x),
             mix(ccGHash(i + vec2(0.0, 1.0)), ccGHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float ccGFbm(vec2 p) {
  const mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  float v = 0.54 * ccGNoise(p);
  p = rot * p * 2.03 + vec2(5.7, 8.3);
  v += 0.30 * ccGNoise(p);
  p = rot * p * 2.11 + vec2(13.1, 3.9);
  v += 0.16 * ccGNoise(p);
  return v;
}
`

/** Tactile domain-warped architectural deck material (no geometric grid lines). */
function useDeckMaterial(center: readonly [number, number], fadeStart: number, cell: number) {
  const look = useSceneLook()
  const invalidate = useThree((s) => s.invalidate)

  const material = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.87, metalness: 0.05 })
    const uniforms = {
      uGrainCol: { value: new THREE.Color() },
    }
    m.userData.deck = uniforms
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms)
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vCcWorldPos;")
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvCcWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;"
        )
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>\nvarying vec3 vCcWorldPos;\nuniform vec3 uGrainCol;\n${ISLAND_NOISE_GLSL}`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
vec2 warp = vec2(ccGNoise(vCcWorldPos.xz * 0.09), ccGNoise(vCcWorldPos.xz * 0.09 + vec2(7.3, 2.9)));
float broad = ccGFbm(vCcWorldPos.xz * 0.14 + warp * 0.45);
vec2 aggUv = vCcWorldPos.xz * 2.4;
vec2 aggFw = max(fwidth(aggUv), vec2(1e-4));
float aggFade = 1.0 - smoothstep(0.18, 0.55, max(aggFw.x, aggFw.y));
float fine = ccGNoise(vCcWorldPos.xz * 0.95 + vec2(3.1, 11.7));
float micro = (ccGNoise(aggUv + vec2(1.7, 8.3)) - 0.5) * 0.24 * aggFade;
float grain = broad * 0.72 + fine * 0.28 + micro;
diffuseColor.rgb = mix(diffuseColor.rgb, uGrainCol, (grain - 0.48) * 0.58);`
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
float fineR = ccGNoise(vCcWorldPos.xz * 0.95 + vec2(3.1, 11.7));
roughnessFactor = clamp(roughnessFactor + (fineR - 0.5) * 0.26, 0.68, 0.94);`
        )
    }
    m.customProgramCacheKey = () => "codecity-island-deck-v5"
    return m
  }, [])

  useEffect(() => () => material.dispose(), [material])

  useEffect(() => {
    material.color.set(look.island.deck)
    material.userData.deck.uGrainCol.value.set(look.island.deckGrain)
    invalidate()
  }, [material, look.island.deck, look.island.deckGrain, center, fadeStart, cell, invalidate])

  return material
}

/** Shared textured granite/limestone promenade rim material with staggered stone pavers. */
function usePromenadeMaterial() {
  const look = useSceneLook()
  const isLight = useResolvedTheme() === "light"
  const invalidate = useThree((s) => s.invalidate)

  const material = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0.06 })
    const uniforms = {
      uStoneAlt: { value: new THREE.Color() },
    }
    m.userData.promenade = uniforms
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms)
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vCcWorldPos;\nvarying vec3 vCcWorldNormal;")
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvCcWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvCcWorldNormal = normalize(mat3(modelMatrix) * objectNormal);"
        )
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>\nvarying vec3 vCcWorldPos;\nvarying vec3 vCcWorldNormal;\nuniform vec3 uStoneAlt;\n${ISLAND_NOISE_GLSL}`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
float stone = ccGFbm(vCcWorldPos.xz * 0.42 + vec2(2.4, 6.1));
diffuseColor.rgb = mix(diffuseColor.rgb, uStoneAlt, (stone - 0.5) * 0.36);

// Anti-aliased staggered boardwalk stone pavers
float isTop = smoothstep(0.80, 0.94, vCcWorldNormal.y);
vec2 pUv = vCcWorldPos.xz * 1.15;
pUv.x += mod(floor(pUv.y), 2.0) * 0.5;
vec2 pId = floor(pUv);
vec2 pFr = fract(pUv);
vec2 pFw = max(fwidth(pUv), vec2(1e-4));
float farFade = 1.0 - smoothstep(0.16, 0.38, max(pFw.x, pFw.y));
float slabTone = (ccGHash(pId) - 0.5) * 0.10 * farFade * isTop;
float lineX = smoothstep(0.0, pFw.x * 1.4, pFr.x) * smoothstep(1.0, 1.0 - pFw.x * 1.4, pFr.x);
float lineY = smoothstep(0.0, pFw.y * 1.4, pFr.y) * smoothstep(1.0, 1.0 - pFw.y * 1.4, pFr.y);
float joint = (1.0 - lineX * lineY) * 0.15 * farFade * isTop;
diffuseColor.rgb *= (1.0 + slabTone - joint);

float isSide = 1.0 - smoothstep(0.75, 0.90, vCcWorldNormal.y);
diffuseColor.rgb *= mix(1.0, 0.80, isSide);`
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
float stoneR = ccGNoise(vCcWorldPos.xz * 0.85);
roughnessFactor = clamp(roughnessFactor + (stoneR - 0.5) * 0.14, 0.72, 0.86);`
        )
    }
    m.customProgramCacheKey = () => "codecity-island-promenade-v3"
    return m
  }, [])

  useEffect(() => () => material.dispose(), [material])

  useEffect(() => {
    material.color.set(look.island.promenade)
    material.userData.promenade.uStoneAlt.value.set(isLight ? "#bab5aa" : "#323e54")
    invalidate()
  }, [material, look.island.promenade, isLight, invalidate])

  return material
}

/** Shared weathered seawall / cliff masonry strata material with wet tidal waterline band. */
function useSeawallMaterial(waterY: number, baseColor: string, flatShading = false) {
  const invalidate = useThree((s) => s.invalidate)

  const material = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({
      roughness: 0.86,
      metalness: 0.06,
      flatShading,
    })
    const uniforms = {
      uWaterY: { value: waterY },
    }
    m.userData.wall = uniforms
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms)
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vCcWorldPos;")
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvCcWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;"
        )
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>\nvarying vec3 vCcWorldPos;\nuniform float uWaterY;\n${ISLAND_NOISE_GLSL}`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
float w = ccGFbm(vCcWorldPos.xz * 0.36 + vec2(vCcWorldPos.y * 0.5, -vCcWorldPos.y * 0.35));
float course = smoothstep(0.0, 0.14, abs(fract(vCcWorldPos.y * 1.45) - 0.5));
float strata = sin(vCcWorldPos.y * 5.2 + w * 2.4);
diffuseColor.rgb *= (1.0 + (w - 0.5) * 0.24 + strata * 0.05) * mix(0.86, 1.0, course);
float overhang = smoothstep(-0.78, -0.35, vCcWorldPos.y) * step(vCcWorldPos.y, -0.34);
diffuseColor.rgb *= 1.0 - overhang * 0.22;
float wet = 1.0 - smoothstep(0.0, 0.95, vCcWorldPos.y - uWaterY);
diffuseColor.rgb *= mix(1.0, 0.54, wet);`
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
float wetR = 1.0 - smoothstep(0.0, 0.95, vCcWorldPos.y - uWaterY);
roughnessFactor = mix(roughnessFactor, 0.30, wetR);`
        )
    }
    m.customProgramCacheKey = () => `codecity-island-wall-v2-${flatShading ? "flat" : "smooth"}`
    return m
  }, [flatShading])

  useEffect(() => () => material.dispose(), [material])

  useEffect(() => {
    material.color.set(baseColor)
    material.userData.wall.uWaterY.value = waterY
    invalidate()
  }, [material, baseColor, waterY, invalidate])

  return material
}

/** Shared coastal turf & wet-tidal sand materials for Organic shoreline mode. */
function useCoastalMaterials(waterY: number) {
  const look = useSceneLook()
  const isLight = useResolvedTheme() === "light"
  const invalidate = useThree((s) => s.invalidate)

  const turfMaterial = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0.02 })
    const uniforms = {
      uTuftCol: { value: new THREE.Color() },
    }
    m.userData.turf = uniforms
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms)
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vCcWorldPos;")
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvCcWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;"
        )
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>\nvarying vec3 vCcWorldPos;\nuniform vec3 uTuftCol;\n${ISLAND_NOISE_GLSL}`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
float meadow = ccGFbm(vCcWorldPos.xz * 0.45);
diffuseColor.rgb = mix(diffuseColor.rgb, uTuftCol, (meadow - 0.45) * 0.48);`
        )
    }
    m.customProgramCacheKey = () => "codecity-island-turf-v1"
    return m
  }, [])

  const sandMaterial = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.02 })
    const uniforms = {
      uWaterY: { value: waterY },
      uDuneCol: { value: new THREE.Color() },
    }
    m.userData.sand = uniforms
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms)
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vCcWorldPos;")
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvCcWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;"
        )
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>\nvarying vec3 vCcWorldPos;\nuniform float uWaterY;\nuniform vec3 uDuneCol;\n${ISLAND_NOISE_GLSL}`
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
float w = ccGFbm(vCcWorldPos.xz * 0.55);
diffuseColor.rgb = mix(diffuseColor.rgb, uDuneCol, (w - 0.5) * 0.24);
float wet = 1.0 - smoothstep(0.0, 0.42, (vCcWorldPos.y - uWaterY) + (w - 0.5) * 0.16);
diffuseColor.rgb *= mix(1.0, 0.64, wet);`
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
float wR = ccGFbm(vCcWorldPos.xz * 0.55);
float wetR = 1.0 - smoothstep(0.0, 0.42, (vCcWorldPos.y - uWaterY) + (wR - 0.5) * 0.16);
roughnessFactor = mix(roughnessFactor, 0.42, wetR);`
        )
    }
    m.customProgramCacheKey = () => "codecity-island-sand-v1"
    return m
  }, [])

  useEffect(() => () => turfMaterial.dispose(), [turfMaterial])
  useEffect(() => () => sandMaterial.dispose(), [sandMaterial])

  useEffect(() => {
    turfMaterial.color.set(look.island.grass)
    turfMaterial.userData.turf.uTuftCol.value.set(isLight ? "#7aa860" : "#345f45")
    sandMaterial.color.set(look.island.sand)
    sandMaterial.userData.sand.uWaterY.value = waterY
    sandMaterial.userData.sand.uDuneCol.value.set(isLight ? "#c6ae82" : "#564836")
    invalidate()
  }, [turfMaterial, sandMaterial, look.island.grass, look.island.sand, waterY, isLight, invalidate])

  return { turfMaterial, sandMaterial }
}

/** Dusk waterfront promenade bollard lights hugging each island perimeter. */
function WaterfrontLights({ islands, y }: { islands: IslandPolygon[]; y: number }) {
  const look = useSceneLook()
  const geometry = useMemo(() => {
    const pts: number[] = []
    const spacing = 3.4
    for (const isl of islands) {
      const poly = isl.outerContour
      let carry = 0
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]
        const b = poly[(i + 1) % poly.length]
        const len = Math.hypot(b.x - a.x, b.z - a.z)
        let d = carry
        while (d < len) {
          const t = d / Math.max(len, 1e-4)
          pts.push(a.x + (b.x - a.x) * t, y, a.z + (b.z - a.z) * t)
          d += spacing
        }
        carry = d - len
      }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3))
    return g
  }, [islands, y])

  useEffect(() => () => geometry.dispose(), [geometry])

  const glow = useMemo(() => {
    const size = 64
    const canvas = document.createElement("canvas")
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext("2d")!
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
    g.addColorStop(0, "rgba(255,235,195,1)")
    g.addColorStop(0.24, "rgba(255,215,155,0.85)")
    g.addColorStop(0.55, "rgba(255,195,120,0.18)")
    g.addColorStop(1, "rgba(255,195,120,0)")
    ctx.fillStyle = g
    ctx.fillRect(0, 0, size, size)
    return new THREE.CanvasTexture(canvas)
  }, [])
  useEffect(() => () => glow.dispose(), [glow])

  if (look.streetLights === 0 || geometry.getAttribute("position").count === 0) return null

  return (
    <points geometry={geometry} frustumCulled={false}>
      <pointsMaterial
        map={glow}
        color="#ffe2b0"
        size={0.85}
        sizeAttenuation
        transparent
        opacity={Math.min(1, look.streetLights * 1.35)}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  )
}

/** Instanced low-poly coastal boulders clustered organically near headlands and rocky coves. */
function CoastalRocks({ islands, color }: { islands: IslandPolygon[]; color: string }) {
  const meshRef = useRef<THREE.InstancedMesh>(null)
  const transforms = useMemo(() => {
    const list: { x: number; y: number; z: number; sx: number; sy: number; sz: number; ry: number }[] = []
    for (const isl of islands) {
      const poly = isl.organicBeachContour
      const phase = seeded(isl.id * 43 + 7) * Math.PI * 2
      let i = Math.floor(seeded(isl.id * 17 + 1) * 4)
      while (i < poly.length) {
        const s = isl.id * 100 + i
        const p = poly[i]
        const angle = Math.atan2(p.z - isl.center.z, p.x - isl.center.x)
        // Cluster boulders around 2–3 natural headland zones instead of evenly spacing around the shore
        const cluster = Math.sin(angle * 2 + phase) + 0.5 * Math.cos(angle * 3 - phase)
        if (cluster > 0.15 && seeded(s + 3) > 0.28) {
          const rockCount = seeded(s + 7) > 0.62 ? 2 : 1
          for (let k = 0; k < rockCount; k++) {
            const sk = s + k * 53
            const scale = (0.35 + seeded(sk + 11) * 0.95) * (k === 1 ? 0.65 : 1.0)
            list.push({
              x: p.x + (seeded(sk + 19) - 0.5) * 1.15,
              y: -0.78 + seeded(sk + 23) * 0.34,
              z: p.z + (seeded(sk + 29) - 0.5) * 1.15,
              sx: scale * (0.8 + seeded(sk + 31) * 0.8),
              sy: scale * (0.45 + seeded(sk + 37) * 0.55),
              sz: scale * (0.8 + seeded(sk + 41) * 0.8),
              ry: seeded(sk + 43) * Math.PI * 2,
            })
          }
        }
        i += 2 + Math.floor(seeded(s + 59) * 4)
      }
    }
    return list
  }, [islands])

  useEffect(() => {
    const mesh = meshRef.current
    if (!mesh) return
    const dummy = new THREE.Object3D()
    transforms.forEach((t, i) => {
      dummy.position.set(t.x, t.y, t.z)
      dummy.scale.set(t.sx, t.sy, t.sz)
      dummy.rotation.set(0.18, t.ry, 0.12)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
    })
    mesh.instanceMatrix.needsUpdate = true
  }, [transforms])

  if (transforms.length === 0) return null

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, transforms.length]} receiveShadow castShadow>
      <dodecahedronGeometry args={[1, 0]} />
      <meshStandardMaterial color={color} roughness={0.88} metalness={0.05} flatShading />
    </instancedMesh>
  )
}

/** Instanced stylized low-poly coastal pines grouped into 2-3 asymmetric headland groves per island. */
function CoastalTrees({ islands, color }: { islands: IslandPolygon[]; color: string }) {
  const meshRef = useRef<THREE.InstancedMesh>(null)
  const transforms = useMemo(() => {
    const list: { x: number; y: number; z: number; sx: number; sy: number; rx: number; ry: number; rz: number }[] = []
    for (const isl of islands) {
      const turf = isl.organicTurfContour
      const grovePhase = seeded(isl.id * 97 + 5) * Math.PI * 2
      for (let i = 0; i < turf.length; i++) {
        const s = isl.id * 211 + i * 7
        const pt = turf[i]
        const dx = isl.center.x - pt.x
        const dz = isl.center.z - pt.z
        const len = Math.hypot(dx, dz) || 1
        const angle = Math.atan2(-dz, -dx)
        // Lush asymmetric headland groves separated by open sandy coves
        const grove = Math.sin(angle * 2 + grovePhase) + 0.45 * Math.sin(angle * 3 - grovePhase * 0.7)
        if (grove <= 0.25 || seeded(s + 5) < 0.42) continue

        const inset = 0.45 + seeded(s + 9) * 0.75
        const h = 0.7 + seeded(s + 13) * 1.6
        const r = 0.36 + seeded(s + 17) * 0.4
        list.push({
          x: pt.x + (dx / len) * inset + (seeded(s + 27) - 0.5) * 0.4,
          y: -0.08 + h * 0.5,
          z: pt.z + (dz / len) * inset + (seeded(s + 31) - 0.5) * 0.4,
          sx: r,
          sy: h,
          rx: (seeded(s + 37) - 0.5) * 0.1,
          ry: seeded(s + 23) * Math.PI * 2,
          rz: (seeded(s + 41) - 0.5) * 0.1,
        })
      }
    }
    return list
  }, [islands])

  useEffect(() => {
    const mesh = meshRef.current
    if (!mesh) return
    const dummy = new THREE.Object3D()
    transforms.forEach((t, i) => {
      dummy.position.set(t.x, t.y, t.z)
      dummy.scale.set(t.sx, t.sy, t.sx)
      dummy.rotation.set(t.rx, t.ry, t.rz)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
    })
    mesh.instanceMatrix.needsUpdate = true
  }, [transforms])

  if (transforms.length === 0) return null

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, transforms.length]} receiveShadow castShadow>
      <coneGeometry args={[1, 1, 6]} />
      <meshStandardMaterial color={color} roughness={0.9} metalness={0.02} flatShading />
    </instancedMesh>
  )
}

/** Varied architectural harbor piers & T-head docks on larger islands only. */
function HarborPiers({ islands, deckColor, wallColor, waterY }: { islands: IslandPolygon[]; deckColor: string; wallColor: string; waterY: number }) {
  const piers = useMemo(() => {
    const result: { x: number; z: number; angle: number; length: number; width: number; hasTHead: boolean }[] = []
    for (const isl of islands) {
      if (islands.length > 1 && isl.radius <= 11) continue
      const poly = isl.outerContour
      if (poly.length < 8) continue
      const pierCount = islands.length === 1 ? 3 : isl.radius > 18 ? 2 : 1
      for (let k = 0; k < pierCount; k++) {
        const offset = seeded(isl.id * 71 + k * 37)
        const idx = Math.floor(((k + 0.2 + offset * 0.6) / pierCount) * poly.length) % poly.length
        const prev = poly[(idx - 1 + poly.length) % poly.length]
        const curr = poly[idx]
        const next = poly[(idx + 1) % poly.length]
        const tx = next.x - prev.x
        const tz = next.z - prev.z
        const tl = Math.hypot(tx, tz) || 1
        let nx = -tz / tl
        let nz = tx / tl
        if (nx * (curr.x - isl.center.x) + nz * (curr.z - isl.center.z) < 0) {
          nx = -nx
          nz = -nz
        }
        const length = islands.length === 1 ? 3.8 + seeded(isl.id + k * 13) * 1.4 : 2.5 + seeded(isl.id * 11 + k) * 1.3
        const width = islands.length === 1 ? 1.45 : 1.05
        const hasTHead = seeded(isl.id * 59 + k * 17) > 0.45
        result.push({
          x: curr.x + nx * (length * 0.45),
          z: curr.z + nz * (length * 0.45),
          angle: Math.atan2(nz, nx),
          length,
          width,
          hasTHead,
        })
      }
    }
    return result
  }, [islands])

  const pylonH = Math.abs(waterY) + 0.8

  return (
    <group>
      {piers.map((p, i) => (
        <group key={i} position={[p.x, 0, p.z]} rotation={[0, -p.angle, 0]}>
          <mesh position={[0, -0.35, 0]} castShadow receiveShadow>
            <boxGeometry args={[p.length, 0.16, p.width]} />
            <meshStandardMaterial color={deckColor} roughness={0.85} metalness={0.05} />
          </mesh>
          {p.hasTHead && (
            <mesh position={[p.length * 0.48, -0.35, 0]} castShadow receiveShadow>
              <boxGeometry args={[p.width * 0.9, 0.16, p.width * 2.4]} />
              <meshStandardMaterial color={deckColor} roughness={0.85} metalness={0.05} />
            </mesh>
          )}
          {[-0.35, 0.35].map((f, j) => (
            <mesh key={j} position={[p.length * f, -0.35 - pylonH * 0.5, 0]}>
              <boxGeometry args={[0.24, pylonH, p.width * 0.75]} />
              <meshStandardMaterial color={wallColor} roughness={0.9} />
            </mesh>
          ))}
        </group>
      ))}
    </group>
  )
}

/** Varied architectural bridges (Grand Twin-Tower, Single-Pylon Cable, Curved Arch, and Causeway). */
function ArchipelagoBridges({ bridges, waterY }: { bridges: BridgeSpan[]; waterY: number }) {
  const look = useSceneLook()
  const isLight = useResolvedTheme() === "light"
  if (bridges.length === 0) return null

  const pylonHeight = Math.abs(waterY) + 1.4
  const pylonCenterY = -pylonHeight * 0.5

  let maxDeps = 0
  let grandIdx = 0
  let bestScore = -1
  bridges.forEach((b, i) => {
    if (b.dependencyCount > maxDeps) maxDeps = b.dependencyCount
    const score = b.dependencyCount * 4 + b.length
    if (score > bestScore) {
      bestScore = score
      grandIdx = i
    }
  })

  return (
    <group>
      {bridges.map((b, idx) => {
        const mx = (b.start.x + b.end.x) * 0.5
        const mz = (b.start.z + b.end.z) * 0.5
        const pylonCount = Math.max(2, Math.min(5, Math.floor(b.length / 4.4)))
        const railOffset = b.width * 0.5 - 0.08
        const isDepBridge = b.dependencyCount > 0
        const isGrandBridge = idx === grandIdx || (maxDeps > 0 && b.dependencyCount === maxDeps)

        // Bridge style varies by span & role so bridges never look copy-pasted:
        // 'grand' = twin cable-stayed towers, 'single' = single central pylon, 'arch' = clean under-deck arch, 'causeway' = simple deck
        const style: "grand" | "single" | "arch" | "causeway" = isGrandBridge
          ? "grand"
          : b.length >= 6.8
            ? idx % 2 === 0
              ? "single"
              : "arch"
            : "causeway"

        const towerH =
          style === "grand"
            ? Math.max(2.6, Math.min(5.2, b.length * 0.24))
            : Math.max(2.0, Math.min(3.8, b.length * 0.2))
        const towerXs = style === "grand" ? [-b.length * 0.24, b.length * 0.24] : style === "single" ? [0] : []
        const cableOffsets = style === "grand" ? [0.1, 0.18, 0.25] : [0.14, 0.26]

        return (
          <group key={idx} position={[mx, 0, mz]} rotation={[0, -b.angle, 0]}>
            {/* Bridge road deck */}
            <mesh position={[0, -0.05, 0]} receiveShadow castShadow>
              <boxGeometry args={[b.length, 0.18, b.width]} />
              <meshStandardMaterial color={look.island.bridge} roughness={0.82} metalness={0.08} />
            </mesh>
            {/* Glowing dependency lane strip on bridges carrying cross-module imports */}
            {isDepBridge && (
              <mesh position={[0, 0.05, 0]}>
                <boxGeometry args={[b.length * 0.94, 0.03, Math.max(0.14, b.width * 0.14)]} />
                <meshBasicMaterial color={look.island.bridgeGlow} transparent opacity={0.85} />
              </mesh>
            )}
            {/* Side curbs / guardrails */}
            <mesh position={[0, 0.1, railOffset]} castShadow>
              <boxGeometry args={[b.length, 0.15, 0.12]} />
              <meshStandardMaterial color={look.island.bridgeRail} roughness={0.68} metalness={0.18} />
            </mesh>
            <mesh position={[0, 0.1, -railOffset]} castShadow>
              <boxGeometry args={[b.length, 0.15, 0.12]} />
              <meshStandardMaterial color={look.island.bridgeRail} roughness={0.68} metalness={0.18} />
            </mesh>

            {/* Graceful under-deck structural arch ribs for 'arch' & 'grand' bridges */}
            {(style === "arch" || style === "grand") &&
              [-railOffset * 0.72, railOffset * 0.72].map((rz, rIdx) => {
                const segW = b.length * 0.34
                return (
                  <group key={`arch-${rIdx}`}>
                    <mesh position={[-b.length * 0.16, -0.34, rz]} rotation={[0, 0, 0.2]} castShadow>
                      <boxGeometry args={[segW, 0.13, 0.11]} />
                      <meshStandardMaterial color={look.island.seawall} roughness={0.85} metalness={0.12} />
                    </mesh>
                    <mesh position={[b.length * 0.16, -0.34, rz]} rotation={[0, 0, -0.2]} castShadow>
                      <boxGeometry args={[segW, 0.13, 0.11]} />
                      <meshStandardMaterial color={look.island.seawall} roughness={0.85} metalness={0.12} />
                    </mesh>
                  </group>
                )
              })}

            {/* Cable-stayed tower(s) + diagonal stay cables */}
            {towerXs.map((tx, tIdx) => (
              <group key={`tower-${tIdx}`}>
                <mesh position={[tx, towerH * 0.5, railOffset]} castShadow>
                  <boxGeometry args={[0.16, towerH, 0.14]} />
                  <meshStandardMaterial color={look.island.bridgeRail} roughness={0.55} metalness={0.28} />
                </mesh>
                <mesh position={[tx, towerH * 0.5, -railOffset]} castShadow>
                  <boxGeometry args={[0.16, towerH, 0.14]} />
                  <meshStandardMaterial color={look.island.bridgeRail} roughness={0.55} metalness={0.28} />
                </mesh>
                <mesh position={[tx, towerH - 0.1, 0]} castShadow>
                  <boxGeometry args={[0.14, 0.14, b.width]} />
                  <meshStandardMaterial color={look.island.bridgeRail} roughness={0.55} metalness={0.28} />
                </mesh>
                {style === "grand" && !isLight && (
                  <>
                    <mesh position={[tx, towerH + 0.08, railOffset]}>
                      <sphereGeometry args={[0.075, 8, 6]} />
                      <meshBasicMaterial color="#ffcf87" toneMapped={false} />
                    </mesh>
                    <mesh position={[tx, towerH + 0.08, -railOffset]}>
                      <sphereGeometry args={[0.075, 8, 6]} />
                      <meshBasicMaterial color="#ffcf87" toneMapped={false} />
                    </mesh>
                  </>
                )}
                {cableOffsets.map((frac, cIdx) => {
                  const anchorDx = b.length * frac
                  const topY = towerH - 0.22
                  const botY = 0.12
                  const dy = topY - botY
                  const cableLen = Math.hypot(anchorDx, dy)
                  const tilt = Math.atan2(anchorDx, dy)
                  return [-1, 1].map((side) =>
                    [-railOffset, railOffset].map((rz, rSide) => (
                      <mesh
                        key={`cable-${cIdx}-${side}-${rSide}`}
                        position={[tx + side * anchorDx * 0.5, (topY + botY) * 0.5, rz]}
                        rotation={[0, 0, side * tilt]}
                      >
                        <boxGeometry args={[0.028, cableLen, 0.028]} />
                        <meshStandardMaterial color={look.island.bridgeRail} roughness={0.45} metalness={0.45} />
                      </mesh>
                    ))
                  )
                })}
              </group>
            ))}

            {/* Support pylons descending into the water */}
            {Array.from({ length: pylonCount }, (_, p) => {
              const px = ((p + 1) / (pylonCount + 1) - 0.5) * b.length * 0.84
              return (
                <mesh key={p} position={[px, pylonCenterY, 0]} castShadow receiveShadow>
                  <boxGeometry args={[0.34, pylonHeight, b.width * 0.78]} />
                  <meshStandardMaterial color={look.island.seawall} roughness={0.88} metalness={0.06} />
                </mesh>
              )
            })}
          </group>
        )
      })}
    </group>
  )
}

interface BoatSpec {
  rx: number
  rz: number
  speed: number
  phase: number
  scale: number
}

/** Minimalist architectural ferries gliding smoothly around the outer ocean ring. */
function HarborBoats({
  center,
  safeRadius,
  waterY,
}: {
  center: readonly [number, number]
  safeRadius: number
  waterY: number
}) {
  const look = useSceneLook()
  const isLight = useResolvedTheme() === "light"
  const groupRefs = useRef<(THREE.Group | null)[]>([])

  const boats = useMemo<BoatSpec[]>(() => {
    return Array.from({ length: 6 }, (_, i) => {
      const r = safeRadius + 10 + (i % 3) * 6.5 + seeded(i * 19 + 3) * 4
      return {
        rx: r * (0.94 + seeded(i * 23 + 5) * 0.16),
        rz: r * (0.94 + seeded(i * 29 + 7) * 0.16),
        speed: (i % 2 === 0 ? 1 : -1) * (0.045 + seeded(i * 31 + 11) * 0.025),
        phase: (i / 6) * Math.PI * 2 + seeded(i * 37) * 0.5,
        scale: 0.85 + seeded(i * 41 + 13) * 0.35,
      }
    })
  }, [safeRadius])

  useFrame(({ clock }) => {
    const t = clock.elapsedTime
    for (let i = 0; i < boats.length; i++) {
      const g = groupRefs.current[i]
      if (!g) continue
      const b = boats[i]
      const angle = b.phase + t * b.speed
      const x = center[0] + Math.cos(angle) * b.rx
      const z = center[1] + Math.sin(angle) * b.rz
      // Velocity vector along ellipse: (-rx*sin*speed, rz*cos*speed)
      const vx = -b.rx * Math.sin(angle) * b.speed
      const vz = b.rz * Math.cos(angle) * b.speed
      const bob = Math.sin(t * 1.9 + i * 1.3) * 0.035
      g.position.set(x, waterY + 0.09 + bob, z)
      g.rotation.set(0, Math.atan2(vx, vz), Math.sin(t * 1.4 + i) * 0.025)
    }
  })

  const hullColor = isLight ? "#f8fafc" : "#1e2636"
  const cabinColor = isLight ? "#334155" : "#475569"

  return (
    <group>
      {boats.map((b, i) => (
        <group
          key={i}
          ref={(el) => {
            groupRefs.current[i] = el
          }}
          scale={b.scale}
        >
          {/* Tapered hull */}
          <mesh position={[0, 0.05, 0]} castShadow receiveShadow>
            <boxGeometry args={[0.62, 0.22, 2.05]} />
            <meshStandardMaterial color={hullColor} roughness={0.55} metalness={0.12} />
          </mesh>
          {/* Bow prow */}
          <mesh position={[0, 0.06, 1.16]} rotation={[0, Math.PI / 4, 0]} castShadow>
            <boxGeometry args={[0.42, 0.2, 0.42]} />
            <meshStandardMaterial color={hullColor} roughness={0.55} metalness={0.12} />
          </mesh>
          {/* Minimalist bridge cabin */}
          <mesh position={[0, 0.25, -0.18]} castShadow>
            <boxGeometry args={[0.44, 0.22, 0.72]} />
            <meshStandardMaterial color={cabinColor} roughness={0.6} metalness={0.2} />
          </mesh>
          {/* Warm lit cabin window strip at dusk */}
          {!isLight && (
            <mesh position={[0, 0.27, 0.05]}>
              <boxGeometry args={[0.46, 0.07, 0.28]} />
              <meshBasicMaterial color="#ffdca8" toneMapped={false} />
            </mesh>
          )}
          {/* Subtle translucent foam wake behind stern */}
          <mesh position={[0, -0.05, -2.15]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[0.68, 2.2]} />
            <meshBasicMaterial
              color={look.island.waterFoam}
              transparent
              opacity={isLight ? 0.28 : 0.16}
              depthWrite={false}
            />
          </mesh>
        </group>
      ))}
    </group>
  )
}

/** Minimalist architectural harbor lighthouses standing on outermost satellite headlands. */
function HarborLighthouses({
  islands,
  center,
  terrainStyle,
}: {
  islands: IslandPolygon[]
  center: readonly [number, number]
  terrainStyle: Exclude<TerrainStyle, "plain">
}) {
  const isLight = useResolvedTheme() === "light"

  const spots = useMemo(() => {
    if (islands.length <= 1) return []
    // Pick the 2 outermost satellite islands by distance from archipelago center (skipping the largest core)
    const bySize = [...islands].sort((a, b) => a.radius - b.radius)
    const candidates = bySize.slice(0, Math.max(2, bySize.length - 1))
    candidates.sort(
      (a, b) =>
        Math.hypot(b.center.x - center[0], b.center.z - center[1]) -
        Math.hypot(a.center.x - center[0], a.center.z - center[1])
    )
    const chosen = candidates.slice(0, 2)

    return chosen.map((isl) => {
      const poly = terrainStyle === "organic" ? isl.organicTurfContour : isl.outerContour
      // Pick the vertex farthest from the global center (outermost headland)
      let best = poly[0]
      let bestD = -1
      for (const p of poly) {
        const d = Math.hypot(p.x - center[0], p.z - center[1])
        if (d > bestD) {
          bestD = d
          best = p
        }
      }
      // Pull 0.55 units back toward island center so it sits squarely on the headland quay
      const dx = isl.center.x - best.x
      const dz = isl.center.z - best.z
      const len = Math.hypot(dx, dz) || 1
      return {
        x: best.x + (dx / len) * 0.55,
        z: best.z + (dz / len) * 0.55,
        baseY: terrainStyle === "organic" ? -0.08 : -0.06,
      }
    })
  }, [islands, center, terrainStyle])

  if (spots.length === 0) return null

  const towerCol = isLight ? "#f1f5f9" : "#cbd5e1"
  const trimCol = isLight ? "#334155" : "#1e293b"

  return (
    <group>
      {spots.map((s, i) => (
        <group key={i} position={[s.x, s.baseY, s.z]}>
          {/* Stone plinth */}
          <mesh position={[0, 0.14, 0]} castShadow receiveShadow>
            <cylinderGeometry args={[0.42, 0.48, 0.28, 10]} />
            <meshStandardMaterial color={trimCol} roughness={0.85} />
          </mesh>
          {/* Tapered lighthouse shaft */}
          <mesh position={[0, 1.38, 0]} castShadow receiveShadow>
            <cylinderGeometry args={[0.22, 0.36, 2.2, 10]} />
            <meshStandardMaterial color={towerCol} roughness={0.65} metalness={0.08} />
          </mesh>
          {/* Lantern gallery ring */}
          <mesh position={[0, 2.5, 0]} castShadow>
            <cylinderGeometry args={[0.3, 0.28, 0.1, 10]} />
            <meshStandardMaterial color={trimCol} roughness={0.5} metalness={0.3} />
          </mesh>
          {/* Lantern glass */}
          <mesh position={[0, 2.7, 0]}>
            <cylinderGeometry args={[0.19, 0.19, 0.3, 10]} />
            {isLight ? (
              <meshStandardMaterial color="#bae6fd" roughness={0.2} metalness={0.4} />
            ) : (
              <meshBasicMaterial color="#ffe0a3" toneMapped={false} />
            )}
          </mesh>
          {/* Conical roof cap */}
          <mesh position={[0, 2.96, 0]} castShadow>
            <coneGeometry args={[0.25, 0.26, 10]} />
            <meshStandardMaterial color={trimCol} roughness={0.45} metalness={0.35} />
          </mesh>
        </group>
      ))}
    </group>
  )
}

/** Distant uninhabited sea islets — each with a distinct geological silhouette (stacks, reefs, skerries). */
function DistantIslets({
  center,
  safeRadius,
  waterY,
  cliffColor,
  grassColor,
  treeColor,
  showTrees,
}: {
  center: readonly [number, number]
  safeRadius: number
  waterY: number
  cliffColor: string
  grassColor: string
  treeColor: string
  showTrees: boolean
}) {
  const islets = useMemo(() => {
    const angles = [0.38, 1.48, 2.74, 4.02, 5.28]
    return angles.map((a, i) => {
      const r = safeRadius + 16 + seeded(i * 61 + 2) * 24
      return {
        x: center[0] + Math.cos(a) * r,
        z: center[1] + Math.sin(a) * r,
        ry: seeded(i * 83) * Math.PI * 2,
        kind: i,
      }
    })
  }, [center, safeRadius])

  return (
    <group>
      {islets.map((isl, i) => (
        <group key={i} position={[isl.x, waterY, isl.z]} rotation={[0, isl.ry, 0]}>
          {isl.kind === 0 && (
            /* Twin jagged sea-stack rock spires */
            <>
              <mesh position={[-0.6, 1.05, 0.2]} scale={[1.2, 2.2, 1.0]} rotation={[0.1, 0.4, -0.15]} castShadow receiveShadow>
                <dodecahedronGeometry args={[1, 0]} />
                <meshStandardMaterial color={cliffColor} roughness={0.9} flatShading />
              </mesh>
              <mesh position={[0.9, 0.6, -0.3]} scale={[0.9, 1.35, 0.85]} rotation={[-0.1, 0.2, 0.12]} castShadow receiveShadow>
                <dodecahedronGeometry args={[1, 0]} />
                <meshStandardMaterial color={cliffColor} roughness={0.9} flatShading />
              </mesh>
            </>
          )}

          {isl.kind === 1 && (
            /* Low broad rocky reef / shoal */
            <>
              <mesh position={[0, 0.15, 0]} scale={[3.4, 0.48, 2.1]} castShadow receiveShadow>
                <dodecahedronGeometry args={[1, 0]} />
                <meshStandardMaterial color={cliffColor} roughness={0.92} flatShading />
              </mesh>
              <mesh position={[1.4, 0.32, 0.5]} scale={[1.1, 0.65, 0.9]} castShadow receiveShadow>
                <dodecahedronGeometry args={[1, 0]} />
                <meshStandardMaterial color={cliffColor} roughness={0.9} flatShading />
              </mesh>
            </>
          )}

          {isl.kind === 2 && (
            /* Asymmetric mossy headland with a 3-tree grove */
            <>
              <mesh position={[0, 0.35, 0]} scale={[3.0, 0.95, 2.4]} castShadow receiveShadow>
                <dodecahedronGeometry args={[1, 0]} />
                <meshStandardMaterial color={cliffColor} roughness={0.9} flatShading />
              </mesh>
              <mesh position={[0.15, 0.88, -0.1]} scale={[2.2, 0.45, 1.8]} castShadow receiveShadow>
                <dodecahedronGeometry args={[1, 0]} />
                <meshStandardMaterial color={grassColor} roughness={0.92} flatShading />
              </mesh>
              {showTrees && (
                <>
                  <mesh position={[-0.35, 1.65, 0.25]} castShadow>
                    <coneGeometry args={[0.45, 1.4, 6]} />
                    <meshStandardMaterial color={treeColor} roughness={0.9} flatShading />
                  </mesh>
                  <mesh position={[0.4, 1.5, -0.25]} castShadow>
                    <coneGeometry args={[0.38, 1.15, 6]} />
                    <meshStandardMaterial color={treeColor} roughness={0.9} flatShading />
                  </mesh>
                  <mesh position={[0.85, 1.3, 0.3]} castShadow>
                    <coneGeometry args={[0.32, 0.9, 6]} />
                    <meshStandardMaterial color={treeColor} roughness={0.9} flatShading />
                  </mesh>
                </>
              )}
            </>
          )}

          {isl.kind === 3 && (
            /* Tall solitary monolith cliff stack */
            <>
              <mesh position={[0, 0.95, 0]} scale={[1.8, 2.5, 1.5]} rotation={[0.08, 0.3, -0.06]} castShadow receiveShadow>
                <dodecahedronGeometry args={[1, 0]} />
                <meshStandardMaterial color={cliffColor} roughness={0.88} flatShading />
              </mesh>
              <mesh position={[-1.4, 0.2, 0.7]} scale={[0.9, 0.5, 0.8]} castShadow receiveShadow>
                <dodecahedronGeometry args={[1, 0]} />
                <meshStandardMaterial color={cliffColor} roughness={0.92} flatShading />
              </mesh>
            </>
          )}

          {isl.kind === 4 && (
            /* Stepped dual-mound coastal skerry */
            <>
              <mesh position={[-0.7, 0.35, 0]} scale={[2.4, 0.85, 2.0]} castShadow receiveShadow>
                <dodecahedronGeometry args={[1, 0]} />
                <meshStandardMaterial color={cliffColor} roughness={0.9} flatShading />
              </mesh>
              <mesh position={[1.1, 0.55, 0.3]} scale={[1.6, 1.15, 1.4]} castShadow receiveShadow>
                <dodecahedronGeometry args={[1, 0]} />
                <meshStandardMaterial color={cliffColor} roughness={0.9} flatShading />
              </mesh>
              <mesh position={[1.1, 1.15, 0.3]} scale={[1.1, 0.38, 0.95]} castShadow receiveShadow>
                <dodecahedronGeometry args={[1, 0]} />
                <meshStandardMaterial color={grassColor} roughness={0.92} flatShading />
              </mesh>
              {showTrees && (
                <mesh position={[1.1, 1.75, 0.3]} castShadow>
                  <coneGeometry args={[0.36, 1.1, 6]} />
                  <meshStandardMaterial color={treeColor} roughness={0.9} flatShading />
                </mesh>
              )}
            </>
          )}
        </group>
      ))}
    </group>
  )
}

/** Single island mesh bundle for Architectural Seawall ("Harbor") mode. */
function SeawallIsland({
  island,
  deckMaterial,
  promenadeMaterial,
  seawallMaterial,
}: {
  island: IslandPolygon
  deckMaterial: THREE.Material
  promenadeMaterial: THREE.Material
  seawallMaterial: THREE.Material
}) {
  const { deckGeo, promenadeGeo, wallGeo } = useMemo(() => {
    const deckGeo = buildLoftedGeometry(
      [
        { contour: island.deckContour, y: 0.0 },
        { contour: scaleContour(island.deckContour, island.center, 1.008), y: -0.08 },
      ],
      true
    )
    const promenadeGeo = buildLoftedGeometry(
      [
        { contour: island.outerContour, y: -0.06 },
        { contour: island.outerContour, y: -0.36 },
      ],
      true
    )
    const wallTop = scaleContour(island.outerContour, island.center, 0.99)
    const wallNeck = scaleContour(island.outerContour, island.center, 0.994)
    const wallMid = scaleContour(island.outerContour, island.center, 1.012)
    const wallBottom = scaleContour(island.outerContour, island.center, 1.035)
    const wallGeo = buildLoftedGeometry(
      [
        { contour: wallTop, y: -0.36 },
        { contour: wallNeck, y: -0.46 },
        { contour: wallMid, y: -1.4 },
        { contour: wallBottom, y: -3.2 },
      ],
      false
    )
    return { deckGeo, promenadeGeo, wallGeo }
  }, [island])

  useEffect(
    () => () => {
      deckGeo.dispose()
      promenadeGeo.dispose()
      wallGeo.dispose()
    },
    [deckGeo, promenadeGeo, wallGeo]
  )

  return (
    <group>
      <mesh geometry={deckGeo} material={deckMaterial} receiveShadow castShadow />
      <mesh geometry={promenadeGeo} material={promenadeMaterial} receiveShadow castShadow />
      <mesh geometry={wallGeo} material={seawallMaterial} receiveShadow castShadow />
    </group>
  )
}

/** Single island mesh bundle for Organic Natural Shore ("Coastal") mode. */
function OrganicIsland({
  island,
  deckMaterial,
  turfMaterial,
  sandMaterial,
}: {
  island: IslandPolygon
  deckMaterial: THREE.Material
  turfMaterial: THREE.Material
  sandMaterial: THREE.Material
}) {
  const { deckGeo, turfGeo, beachGeo } = useMemo(() => {
    const deckGeo = buildLoftedGeometry(
      [
        { contour: island.deckContour, y: 0.0 },
        { contour: scaleContour(island.deckContour, island.center, 1.008), y: -0.1 },
      ],
      true
    )
    const turfMid = island.organicTurfContour
    const turfGeo = buildLoftedGeometry(
      [
        { contour: turfMid, y: -0.08 },
        { contour: scaleContour(turfMid, island.center, 1.02), y: -0.32 },
      ],
      true
    )
    const submergedOuter = scaleContour(island.organicBeachContour, island.center, 1.08)
    const beachGeo = buildLoftedGeometry(
      [
        { contour: turfMid, y: -0.26 },
        { contour: island.organicBeachContour, y: -0.88 },
        { contour: submergedOuter, y: -2.1 },
      ],
      false
    )
    return { deckGeo, turfGeo, beachGeo }
  }, [island])

  useEffect(
    () => () => {
      deckGeo.dispose()
      turfGeo.dispose()
      beachGeo.dispose()
    },
    [deckGeo, turfGeo, beachGeo]
  )

  return (
    <group>
      <mesh geometry={deckGeo} material={deckMaterial} receiveShadow castShadow />
      <mesh geometry={turfGeo} material={turfMaterial} receiveShadow castShadow />
      <mesh geometry={beachGeo} material={sandMaterial} receiveShadow />
    </group>
  )
}

/** Single island mesh bundle for Floating Diorama Plinth ("Diorama") mode. */
function PlinthIsland({
  island,
  deckMaterial,
  promenadeMaterial,
  cliffMaterial,
}: {
  island: IslandPolygon
  deckMaterial: THREE.Material
  promenadeMaterial: THREE.Material
  cliffMaterial: THREE.Material
}) {
  const { deckGeo, capGeo, cliffGeo } = useMemo(() => {
    const deckGeo = buildLoftedGeometry(
      [
        { contour: island.deckContour, y: 0.0 },
        { contour: scaleContour(island.deckContour, island.center, 1.008), y: -0.08 },
      ],
      true
    )
    const capGeo = buildLoftedGeometry(
      [
        { contour: island.outerContour, y: -0.06 },
        { contour: island.outerContour, y: -0.36 },
      ],
      true
    )
    // Dramatic faceted basalt cliff strata visible above the -3.35 waterline
    const s = island.id + 1
    const cliffNeck = scaleContour(island.outerContour, island.center, 0.99)
    const strata1 = scaleContour(island.outerContour, island.center, 1.025, 0.03, s * 3)
    const strata2 = scaleContour(island.outerContour, island.center, 0.94, 0.055, s * 7)
    const strata3 = scaleContour(island.outerContour, island.center, 0.84, 0.06, s * 11)
    const strata4 = scaleContour(island.outerContour, island.center, 0.72, 0.05, s * 17)
    const cliffGeo = buildLoftedGeometry(
      [
        { contour: cliffNeck, y: -0.36 },
        { contour: island.outerContour, y: -0.48 },
        { contour: strata1, y: -1.45 },
        { contour: strata2, y: -2.75 },
        { contour: strata3, y: -4.2 },
        { contour: strata4, y: -6.4 },
      ],
      false
    )
    return { deckGeo, capGeo, cliffGeo }
  }, [island])

  useEffect(
    () => () => {
      deckGeo.dispose()
      capGeo.dispose()
      cliffGeo.dispose()
    },
    [deckGeo, capGeo, cliffGeo]
  )

  return (
    <group>
      <mesh geometry={deckGeo} material={deckMaterial} receiveShadow castShadow />
      <mesh geometry={capGeo} material={promenadeMaterial} receiveShadow castShadow />
      <mesh geometry={cliffGeo} material={cliffMaterial} receiveShadow castShadow />
    </group>
  )
}

/** Instanced Harbor quay bollards, architectural promenade streetlamps, and bridgehead crosswalk aprons. */
function WaterfrontDetails({
  islands,
  bridges,
  promenadeColor,
  seawallColor,
}: {
  islands: IslandPolygon[]
  bridges: BridgeSpan[]
  promenadeColor: string
  seawallColor: string
}) {
  const isLight = useResolvedTheme() === "light"
  const bollardRef = useRef<THREE.InstancedMesh>(null)
  const capRef = useRef<THREE.InstancedMesh>(null)
  const postRef = useRef<THREE.InstancedMesh>(null)
  const lanternRef = useRef<THREE.InstancedMesh>(null)

  const { bollards, lamps, crosswalks } = useMemo(() => {
    const bollards: { x: number; z: number }[] = []
    const lamps: { x: number; z: number }[] = []
    const nearBridge = (x: number, z: number) =>
      bridges.some(
        (b) => Math.hypot(x - b.start.x, z - b.start.z) < 2.2 || Math.hypot(x - b.end.x, z - b.end.z) < 2.2
      )

    for (const isl of islands) {
      const poly = isl.outerContour
      let carry = 0
      let stepIdx = 0
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]
        const b = poly[(i + 1) % poly.length]
        const len = Math.hypot(b.x - a.x, b.z - a.z)
        let d = carry
        while (d < len) {
          const t = d / Math.max(len, 1e-4)
          const px = a.x + (b.x - a.x) * t
          const pz = a.z + (b.z - a.z) * t
          const dx = isl.center.x - px
          const dz = isl.center.z - pz
          const dl = Math.hypot(dx, dz) || 1
          const ix = px + (dx / dl) * 0.44
          const iz = pz + (dz / dl) * 0.44

          if (!nearBridge(ix, iz)) {
            if (stepIdx % 2 === 0) {
              lamps.push({ x: ix, z: iz })
            } else {
              bollards.push({ x: ix, z: iz })
            }
          }
          stepIdx++
          d += 6.5
        }
        carry = d - len
      }
    }

    const crosswalks: { x: number; z: number; angle: number; width: number }[] = []
    for (const b of bridges) {
      const dx = b.end.x - b.start.x
      const dz = b.end.z - b.start.z
      const len = Math.hypot(dx, dz) || 1
      const ux = dx / len
      const uz = dz / len
      crosswalks.push({
        x: b.start.x - ux * 1.15,
        z: b.start.z - uz * 1.15,
        angle: b.angle,
        width: b.width,
      })
      crosswalks.push({
        x: b.end.x + ux * 1.15,
        z: b.end.z + uz * 1.15,
        angle: b.angle,
        width: b.width,
      })
    }

    return { bollards, lamps, crosswalks }
  }, [islands, bridges])

  useEffect(() => {
    const dummy = new THREE.Object3D()
    if (bollardRef.current && capRef.current) {
      bollards.forEach((b, i) => {
        dummy.position.set(b.x, 0.08, b.z)
        dummy.scale.set(1, 1, 1)
        dummy.rotation.set(0, 0, 0)
        dummy.updateMatrix()
        bollardRef.current!.setMatrixAt(i, dummy.matrix)

        dummy.position.set(b.x, 0.22, b.z)
        dummy.updateMatrix()
        capRef.current!.setMatrixAt(i, dummy.matrix)
      })
      bollardRef.current.instanceMatrix.needsUpdate = true
      capRef.current.instanceMatrix.needsUpdate = true
    }

    if (postRef.current && lanternRef.current) {
      lamps.forEach((l, i) => {
        dummy.position.set(l.x, 0.36, l.z)
        dummy.scale.set(1, 1, 1)
        dummy.rotation.set(0, 0, 0)
        dummy.updateMatrix()
        postRef.current!.setMatrixAt(i, dummy.matrix)

        dummy.position.set(l.x, 0.81, l.z)
        dummy.updateMatrix()
        lanternRef.current!.setMatrixAt(i, dummy.matrix)
      })
      postRef.current.instanceMatrix.needsUpdate = true
      lanternRef.current.instanceMatrix.needsUpdate = true
    }
  }, [bollards, lamps])

  const metalColor = isLight ? "#394457" : "#222b3d"
  const stripeColor = isLight ? "#f1f5f9" : "#94a3b8"

  return (
    <group>
      {/* Harbor quay bollards */}
      {bollards.length > 0 && (
        <>
          <instancedMesh ref={bollardRef} args={[undefined, undefined, bollards.length]} castShadow receiveShadow>
            <cylinderGeometry args={[0.065, 0.085, 0.28, 8]} />
            <meshStandardMaterial color={metalColor} roughness={0.65} metalness={0.35} />
          </instancedMesh>
          <instancedMesh ref={capRef} args={[undefined, undefined, bollards.length]} castShadow>
            <cylinderGeometry args={[0.09, 0.07, 0.04, 8]} />
            <meshStandardMaterial color={promenadeColor} roughness={0.55} metalness={0.25} />
          </instancedMesh>
        </>
      )}

      {/* Architectural promenade streetlamps (real posts + warm lanterns) */}
      {lamps.length > 0 && (
        <>
          <instancedMesh ref={postRef} args={[undefined, undefined, lamps.length]} castShadow receiveShadow>
            <cylinderGeometry args={[0.032, 0.052, 0.84, 8]} />
            <meshStandardMaterial color={metalColor} roughness={0.55} metalness={0.45} />
          </instancedMesh>
          <instancedMesh ref={lanternRef} args={[undefined, undefined, lamps.length]}>
            <sphereGeometry args={[0.095, 10, 8]} />
            {isLight ? (
              <meshStandardMaterial color="#f8fafc" roughness={0.25} metalness={0.1} />
            ) : (
              <meshBasicMaterial color="#ffdca8" toneMapped={false} />
            )}
          </instancedMesh>
        </>
      )}

      {/* Bridgehead approach aprons & crosswalk stripes */}
      {crosswalks.map((cw, i) => (
        <group key={`cw-${i}`} position={[cw.x, 0, cw.z]} rotation={[0, -cw.angle, 0]}>
          <mesh position={[0, 0.014, 0]} receiveShadow>
            <boxGeometry args={[1.3, 0.025, cw.width * 1.12]} />
            <meshStandardMaterial color={seawallColor} roughness={0.85} metalness={0.05} />
          </mesh>
          {[-0.28, 0, 0.28].map((zOff, j) => (
            <mesh key={j} position={[0, 0.03, cw.width * zOff]}>
              <boxGeometry args={[0.68, 0.008, cw.width * 0.16]} />
              <meshBasicMaterial color={stripeColor} transparent opacity={isLight ? 0.92 : 0.7} />
            </mesh>
          ))}
        </group>
      ))}
    </group>
  )
}

export function IslandGround({
  snapshot,
  cityBounds,
  farPlane,
  terrainStyle,
  islandLayout,
  staticPreview,
}: IslandGroundProps) {
  const look = useSceneLook()
  const showTrees = useSettings((s) => s.showTrees)

  const { bounds, center, fadeStart, fadeEnd, cell } = useMemo(() => {
    const resolvedBounds = cityBounds ?? (snapshot ? getCityBounds(snapshot.files) : null)
    const spread = Math.max(resolvedBounds?.spread ?? 100, 100)
    const fadeEnd = Math.min(farPlane * 0.6, spread * 3)
    return {
      bounds: resolvedBounds,
      cell: gridCell(resolvedBounds?.spread ?? 100),
      center: [resolvedBounds?.centerX ?? 0, resolvedBounds?.centerZ ?? 0] as const,
      fadeStart: Math.min(spread * 0.9, fadeEnd * 0.5),
      fadeEnd,
    }
  }, [cityBounds, snapshot, farPlane])

  const plan = useMemo(
    () => buildIslandPlan(snapshot, bounds, islandLayout),
    [snapshot, bounds, islandLayout]
  )

  const waterY = WATER_Y[terrainStyle]
  const deckMaterial = useDeckMaterial(center, fadeStart, cell)
  const promenadeMaterial = usePromenadeMaterial()
  const seawallMaterial = useSeawallMaterial(waterY, look.island.seawall, false)
  const cliffMaterial = useSeawallMaterial(waterY, look.island.cliff, true)
  const { turfMaterial, sandMaterial } = useCoastalMaterials(waterY)

  const maxIslandRadius = useMemo(() => {
    let maxR = Math.max(plan.spread * 0.55, 20)
    for (const isl of plan.islands) {
      const dist = Math.hypot(isl.center.x - center[0], isl.center.z - center[1]) + isl.radius
      if (dist > maxR) maxR = dist
    }
    return maxR
  }, [plan, center])

  return (
    <group>
      <OceanWater
        plan={plan}
        center={center}
        fadeStart={fadeStart}
        fadeEnd={fadeEnd}
        terrainStyle={terrainStyle}
        staticPreview={staticPreview}
      />

      {plan.islands.map((island) =>
        terrainStyle === "seawall" ? (
          <SeawallIsland
            key={island.id}
            island={island}
            deckMaterial={deckMaterial}
            promenadeMaterial={promenadeMaterial}
            seawallMaterial={seawallMaterial}
          />
        ) : terrainStyle === "organic" ? (
          <OrganicIsland
            key={island.id}
            island={island}
            deckMaterial={deckMaterial}
            turfMaterial={turfMaterial}
            sandMaterial={sandMaterial}
          />
        ) : (
          <PlinthIsland
            key={island.id}
            island={island}
            deckMaterial={deckMaterial}
            promenadeMaterial={promenadeMaterial}
            cliffMaterial={cliffMaterial}
          />
        )
      )}

      {terrainStyle === "seawall" && (
        <>
          <HarborPiers
            islands={plan.islands}
            deckColor={look.island.promenade}
            wallColor={look.island.seawall}
            waterY={waterY}
          />
          <WaterfrontDetails
            islands={plan.islands}
            bridges={plan.bridges}
            promenadeColor={look.island.promenade}
            seawallColor={look.island.seawall}
          />
        </>
      )}
      {terrainStyle === "organic" && (
        <>
          <CoastalRocks islands={plan.islands} color={look.island.cliff} />
          {showTrees && <CoastalTrees islands={plan.islands} color={look.island.tree} />}
        </>
      )}
      <ArchipelagoBridges bridges={plan.bridges} waterY={waterY} />
      {plan.islands.length > 1 && (terrainStyle === "seawall" || terrainStyle === "organic") && (
        <HarborLighthouses islands={plan.islands} center={center} terrainStyle={terrainStyle} />
      )}
      {!staticPreview && <HarborBoats center={center} safeRadius={maxIslandRadius} waterY={waterY} />}
      <DistantIslets
        center={center}
        safeRadius={maxIslandRadius}
        waterY={waterY}
        cliffColor={look.island.cliff}
        grassColor={look.island.grass}
        treeColor={look.island.tree}
        showTrees={showTrees && terrainStyle !== "plinth"}
      />
    </group>
  )
}
