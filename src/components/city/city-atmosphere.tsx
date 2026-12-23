"use client"

import { useEffect, useMemo } from "react"
import * as THREE from "three"
import { DUSK_SCENE, useSceneLook } from "@/lib/theme"
import type { DistrictData } from "@/lib/types/city"
import { DRAW_ORDER } from "@/lib/visualization/draw-order"

/**
 * Atmospheric sky dome for both Dusk (midnight twilight gradient, stars, soft moon glow)
 * and Day (coastal azure gradient, warm solar scattering, delicate high-altitude clouds).
 */
export function NightSky({ centerX, centerZ, radius }: { centerX: number; centerZ: number; radius: number }) {
  const look = useSceneLook()
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        // Fog and the background colour are not tone-mapped; matching them keeps the horizon seamless
        toneMapped: false,
        uniforms: {
          uZenith: { value: new THREE.Color(DUSK_SCENE.sky.zenith) },
          uHorizon: { value: new THREE.Color(DUSK_SCENE.sky.horizon) },
          uGlow: { value: new THREE.Color(DUSK_SCENE.sky.glow) },
          uStars: { value: 1 },
        },
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uZenith;
          uniform vec3 uHorizon;
          uniform vec3 uGlow;
          uniform float uStars;
          varying vec3 vDir;

          float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

          float vnoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
              mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
              f.y
            );
          }

          float fbm(vec2 p) {
            float v = 0.0;
            v += 0.55 * vnoise(p);
            v += 0.30 * vnoise(p * 2.1 + vec2(3.7, 1.9));
            v += 0.15 * vnoise(p * 4.3 - vec2(1.2, 4.1));
            return v;
          }

          void main() {
            vec3 d = normalize(vDir);
            float h = max(d.y, 0.0);
            float az = atan(d.z, d.x);
            vec3 col = mix(uHorizon, uZenith, smoothstep(0.0, 0.58, h));

            // Horizon atmospheric haze band (zero at h=0 so it matches fog/ocean seamlessly)
            col += uGlow * smoothstep(0.0, 0.055, h) * (1.0 - smoothstep(0.055, 0.32, h)) * mix(0.45, 0.68, uStars);

            // Celestial key direction matching Lighting's KEY_DIR
            vec3 sunDir = normalize(vec3(52.0, 74.0, 34.0));
            float sunDot = max(dot(d, sunDir), 0.0);
            float isDay = 1.0 - uStars;

            // Dusk: two-tier starfield + subtle aurora ribbon + crisp moon disc with corona
            if (uStars > 0.01) {
              // Subtle high-altitude aurora / twilight nebula ribbon
              vec2 auUv = vec2(az * 1.45, h * 3.8);
              float auWave = fbm(auUv + vec2(0.0, sin(az * 2.3) * 0.35));
              float auCurtain = smoothstep(0.48, 0.82, auWave)
                * smoothstep(0.14, 0.34, h) * (1.0 - smoothstep(0.42, 0.78, h));
              vec3 auCol = mix(vec3(0.10, 0.36, 0.44), vec3(0.28, 0.22, 0.52), fbm(auUv * 1.6 + vec2(5.1, -2.3)));
              col += auCol * auCurtain * 0.24 * uStars;

              // Dense faint star dust layer
              vec2 spFine = vec2(az * 175.0, h * 350.0);
              vec2 idFine = floor(spFine);
              float dustStar = step(0.986, hash(idFine + 11.7))
                * smoothstep(0.45, 0.0, length(fract(spFine) - 0.5))
                * smoothstep(0.10, 0.48, h);
              col += vec3(0.75, 0.84, 0.98) * dustStar * 0.28 * uStars;

              // Crisp hero stars with warm/cool spectral tint
              vec2 sp = vec2(az * 105.0, h * 210.0);
              vec2 id = floor(sp);
              float starRand = hash(id + 3.1);
              float star = step(0.989, hash(id)) * smoothstep(0.42, 0.0, length(fract(sp) - 0.5)) * smoothstep(0.06, 0.40, h);
              vec3 starTint = mix(vec3(0.82, 0.90, 1.0), vec3(1.0, 0.93, 0.82), step(0.72, starRand));
              col += starTint * star * (0.35 + 0.75 * starRand) * uStars;

              // Moon disc + subtle lunar mare shading + soft corona
              float moonDisc = smoothstep(0.9991, 0.99955, sunDot);
              float mare = fbm(vec2(az * 42.0, h * 42.0));
              vec3 moonCol = mix(vec3(0.84, 0.89, 0.96), vec3(0.99, 0.98, 0.95), smoothstep(0.32, 0.68, mare));
              float moonHalo = pow(sunDot, 20.0) * 0.24 + pow(sunDot, 180.0) * 0.42;
              col += vec3(0.74, 0.86, 1.0) * moonHalo * uStars;
              col = mix(col, moonCol, moonDisc * 0.92 * uStars);
            }

            // Day: soft coastal mist + crisp solar disc + volumetric two-tone clouds
            if (isDay > 0.01) {
              float mistBand = smoothstep(0.0, 0.032, h) * (1.0 - smoothstep(0.032, 0.17, h));
              col = mix(col, uHorizon * 1.02 + vec3(0.025, 0.022, 0.016), mistBand * 0.48 * isDay);
              float sunDisc = smoothstep(0.9992, 0.99965, sunDot);
              float sunHalo = pow(sunDot, 7.0) * 0.20 + pow(sunDot, 64.0) * 0.30;
              col += vec3(1.0, 0.97, 0.89) * sunHalo * isDay;
              col = mix(col, vec3(1.0, 0.99, 0.95), sunDisc * 0.95 * isDay);

              vec2 cloudUv = d.xz / (h + 0.17) * 0.78;
              float c1 = fbm(cloudUv);
              float c2 = fbm(cloudUv * 1.85 + vec2(4.2, -2.6));
              float cShade = fbm(cloudUv + vec2(0.08, -0.06));
              float c = c1 * 0.64 + c2 * 0.36;
              float cloudMask = smoothstep(0.47, 0.75, c) * smoothstep(0.045, 0.20, h) * (1.0 - smoothstep(0.66, 0.95, h));
              vec3 cloudBase = vec3(0.84, 0.89, 0.95);
              vec3 cloudLit = vec3(1.0, 0.995, 0.975);
              vec3 cloudCol = mix(cloudBase, cloudLit, smoothstep(0.44, 0.76, c1 * 0.7 + (1.0 - cShade) * 0.3));
              col = mix(col, cloudCol, cloudMask * 0.52 * isDay);
            }

            gl_FragColor = vec4(col, 1.0);
            #include <colorspace_fragment>
          }
        `,
      }),
    []
  )
  useEffect(() => {
    material.uniforms.uZenith.value.set(look.sky.zenith)
    material.uniforms.uHorizon.value.set(look.sky.horizon)
    material.uniforms.uGlow.value.set(look.sky.glow)
    material.uniforms.uStars.value = look.streetLights > 0 ? 1 : 0
  }, [material, look])
  useEffect(() => () => material.dispose(), [material])

  return (
    <mesh position={[centerX, 0, centerZ]} material={material} renderOrder={DRAW_ORDER.sky} frustumCulled={false}>
      <sphereGeometry args={[radius, 48, 24]} />
    </mesh>
  )
}

const LAMP_SPACING = 2.4
const LAMP_OFFSET = 0.45
const LAMP_HEIGHT = 0.55
const MAX_LAMPS = 4000

/** Soft white street lamps along the streets around each district block. */
export function StreetLights({ districts }: { districts: DistrictData[] }) {
  const look = useSceneLook()
  // A fresh geometry per layout (disposed below): swapping just the attribute would leave the old GPU buffer behind
  const geometry = useMemo(() => {
    const points: number[] = []
    for (const { bounds } of districts) {
      if (points.length / 3 >= MAX_LAMPS) break
      if (bounds.width * bounds.depth < 6) continue
      const x0 = bounds.x - LAMP_OFFSET
      const z0 = bounds.z - LAMP_OFFSET
      const x1 = bounds.x + bounds.width + LAMP_OFFSET
      const z1 = bounds.z + bounds.depth + LAMP_OFFSET
      const edges = [
        [x0, z0, x1, z0],
        [x1, z0, x1, z1],
        [x1, z1, x0, z1],
        [x0, z1, x0, z0],
      ]
      for (const [ax, az, bx, bz] of edges) {
        const steps = Math.max(1, Math.floor(Math.hypot(bx - ax, bz - az) / LAMP_SPACING))
        for (let i = 0; i < steps; i++) {
          const t = i / steps
          points.push(ax + (bx - ax) * t, LAMP_HEIGHT, az + (bz - az) * t)
        }
      }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute("position", new THREE.Float32BufferAttribute(points, 3))
    return g
  }, [districts])
  useEffect(() => () => geometry.dispose(), [geometry])

  const glow = useMemo(() => {
    const size = 64
    const canvas = document.createElement("canvas")
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext("2d")!
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
    g.addColorStop(0, "rgba(255,255,255,1)")
    g.addColorStop(0.18, "rgba(255,255,255,0.85)")
    g.addColorStop(0.45, "rgba(255,255,255,0.18)")
    g.addColorStop(1, "rgba(255,255,255,0)")
    ctx.fillStyle = g
    ctx.fillRect(0, 0, size, size)
    return new THREE.CanvasTexture(canvas)
  }, [])
  useEffect(() => () => glow.dispose(), [glow])

  if (geometry.getAttribute("position").count === 0 || look.streetLights === 0) return null

  return (
    <points frustumCulled={false} geometry={geometry}>
      <pointsMaterial
        map={glow}
        color="#dfe6f5"
        size={0.55}
        sizeAttenuation
        transparent
        opacity={look.streetLights}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  )
}
