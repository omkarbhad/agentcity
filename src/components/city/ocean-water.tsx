"use client"

import { useEffect, useMemo, useRef } from "react"
import * as THREE from "three"
import { useFrame, useThree } from "@react-three/fiber"
import { useSceneLook } from "@/lib/theme"
import { useResolvedTheme, type TerrainStyle } from "@/lib/settings"
import { buildShorelineSdfTexture, type IslandPlan } from "@/lib/visualization/island-geometry"
import { DRAW_ORDER } from "@/lib/visualization/draw-order"

export const WATER_Y: Record<Exclude<TerrainStyle, "plain">, number> = {
  seawall: -1.75,
  organic: -1.05,
  plinth: -3.35,
}

/**
 * Infinite ocean plane with animated ripples, Fresnel sky reflection,
 * specular key-light glint, SDF-driven shoreline shallows & foam, and
 * seamless radial horizon fog fade.
 */
export function OceanWater({
  plan,
  center,
  fadeStart,
  fadeEnd,
  terrainStyle,
}: {
  plan: IslandPlan
  center: readonly [number, number]
  fadeStart: number
  fadeEnd: number
  terrainStyle: Exclude<TerrainStyle, "plain">
}) {
  const look = useSceneLook()
  const isLight = useResolvedTheme() === "light"
  const invalidate = useThree((s) => s.invalidate)
  const waterY = WATER_Y[terrainStyle]
  const isOrganic = terrainStyle === "organic"

  // Cache both SDF textures (outer & organic) per IslandPlan so switching seawall <-> organic <-> plinth is instant.
  const sdfCacheRef = useRef<{
    plan: IslandPlan | null
    outer?: THREE.DataTexture
    organic?: THREE.DataTexture
  }>({ plan: null })

  const sdfTexture = useMemo(() => {
    const cache = sdfCacheRef.current
    if (cache.plan !== plan) {
      cache.outer?.dispose()
      cache.organic?.dispose()
      cache.outer = undefined
      cache.organic = undefined
      cache.plan = plan
    }
    const key = isOrganic ? "organic" : "outer"
    const existing = cache[key]
    if (existing) return existing

    const contours = plan.islands.map((isl) =>
      isOrganic ? isl.organicBeachContour : isl.outerContour
    )
    const built = buildShorelineSdfTexture(contours, plan.sdfBounds, 128)
    cache[key] = built
    return built
  }, [plan, isOrganic])

  useEffect(
    () => () => {
      sdfCacheRef.current.outer?.dispose()
      sdfCacheRef.current.organic?.dispose()
      sdfCacheRef.current.outer = undefined
      sdfCacheRef.current.organic = undefined
    },
    []
  )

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

        vec3 vnoiseGrad(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
          vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
          float a = hash(i);
          float b = hash(i + vec2(1.0, 0.0));
          float c = hash(i + vec2(0.0, 1.0));
          float d = hash(i + vec2(1.0, 1.0));
          float k0 = a;
          float k1 = b - a;
          float k2 = c - a;
          float k3 = a - b - c + d;
          float val = k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
          vec2 grad = du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
          return vec3(val, grad);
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

        void main() {
          vec2 xz = vWorldPos.xz;
          float distFromCenter = length(xz - uCenter);
          float distFade = pow(smoothstep(uFade.x * 1.05, uFade.y, distFromCenter), 1.35);
          if (distFade > 0.995) {
            gl_FragColor = vec4(uHorizon, 1.0);
            #include <colorspace_fragment>
            return;
          }

          vec2 sdfUv = (xz - uSdfOrigin) / uSdfSize;
          float inSdf = step(0.0, sdfUv.x) * step(sdfUv.x, 1.0) * step(0.0, sdfUv.y) * step(sdfUv.y, 1.0);
          float shoreNorm = mix(1.0, texture2D(uSdfTex, clamp(sdfUv, 0.002, 0.998)).r, inSdf);

          // Analytical two-scale ocean normals (4 gradient-noise evaluations total, zero finite differences)
          float camDist = length(cameraPosition - vWorldPos);
          float chopAtten = 1.0 - smoothstep(45.0, 220.0, camDist);
          float swellAtten = 1.0 - smoothstep(uFade.x * 0.5, uFade.y * 0.98, distFromCenter);

          const mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
          const mat2 rotT = mat2(0.80, 0.60, -0.60, 0.80);
          vec3 sw1 = vnoiseGrad(xz * 0.085 + vec2(uTime * 0.14, uTime * 0.09));
          vec3 sw2 = vnoiseGrad((rot * xz) * 0.165 + vec2(9.2 - uTime * 0.13, 4.7 + uTime * 0.17));
          float hS0 = 0.62 * sw1.x + 0.38 * sw2.x;
          vec2 dS = 0.62 * 0.085 * sw1.yz + 0.38 * 0.165 * (rotT * sw2.yz);

          float hC0 = 0.5;
          vec2 dC = vec2(0.0);
          if (chopAtten > 0.02) {
            vec3 ch1 = vnoiseGrad(xz * 0.38 + vec2(uTime * 0.32, -uTime * 0.23));
            vec3 ch2 = vnoiseGrad((rot * xz) * 0.82 + vec2(5.1 - uTime * 0.28, 12.3 + uTime * 0.36));
            hC0 = 0.60 * ch1.x + 0.40 * ch2.x;
            dC = 0.60 * 0.38 * ch1.yz + 0.40 * 0.82 * (rotT * ch2.yz);
          }

          vec2 grad = -dS * 0.50 * swellAtten - dC * 0.28 * chopAtten;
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
          float broad = (pow(max(dot(N, H1), 0.0), 18.0) * 0.6 + pow(max(dot(N, H2), 0.0), 22.0) * 0.4) * mix(0.035, 0.07, uDayMode) * swellAtten;
          waterCol += uSpecular * (spec1 * mix(0.3, 0.7, uDayMode) + spec2 * mix(0.2, 0.5, uDayMode) + broad);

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
          // Not where an island stands: that water shows while the ground comes up
          float outside = smoothstep(0.0, 0.06, shoreDist);
          float foam = clamp(contactFoam + lapFoam, 0.0, 1.0) * uFoamStrength * inSdf * outside;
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
    material.uniforms.uTime.value += Math.min(delta, 0.05)
  })

  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[center[0], waterY, center[1]]} material={material} renderOrder={DRAW_ORDER.water}>
      <circleGeometry args={[fadeEnd * 1.8, 64]} />
    </mesh>
  )
}
