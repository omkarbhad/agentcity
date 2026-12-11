import * as THREE from "three"
import type { FileData } from "@/lib/types/city"

const DEFAULT_SEGMENTS = 28
const DEFAULT_RADIAL_SEGMENTS = 6
const DEFAULT_BASE_RADIUS = 0.052

export interface ArcData {
  curve: THREE.QuadraticBezierCurve3
  color: string
  key: string
  distance: number
  targetX: number
  targetY: number
  targetZ: number
  /** Optional opacity multiplier for age decay (0..1, default 1.0). */
  alpha?: number
  /** When true, renders with subtle dashed styling for read-only hops (default false). */
  dashed?: boolean
}

export interface BuildArcGeometryOptions {
  segments?: number
  radialSegments?: number
  baseRadius?: number
}

export interface SkyArcMaterialOptions {
  cometSpeed?: number
  dashFrequency?: number
}

/**
 * Build a soaring rooftop-to-rooftop quadratic sky-arc between two buildings.
 * When bidirectional, bows opposing directions laterally so both paths remain crisp.
 */
export function buildSkyArc(
  src: Pick<FileData, "position">,
  tgt: Pick<FileData, "position">,
  srcY: number,
  tgtY: number,
  arcIdx: number,
  lateralSign: number,
): { curve: THREE.QuadraticBezierCurve3; distance: number } | null {
  const sx = src.position.x
  const sz = src.position.z
  const tx = tgt.position.x
  const tz = tgt.position.z

  if (
    !Number.isFinite(sx) ||
    !Number.isFinite(sz) ||
    !Number.isFinite(tx) ||
    !Number.isFinite(tz) ||
    !Number.isFinite(srcY) ||
    !Number.isFinite(tgtY)
  ) {
    return null
  }

  const dx = tx - sx
  const dz = tz - sz
  const horizDist = Math.hypot(dx, dz)
  if (horizDist < 0.05) return null

  const nx = -dz / horizDist
  const nz = dx / horizDist
  const lateralOffset = lateralSign * Math.min(1.4, horizDist * 0.08)

  const peakY =
    Math.max(srcY, tgtY) +
    Math.max(1.8, Math.min(13.5, horizDist * 0.24)) +
    (arcIdx % 4) * 0.32
  // Boost control-point Y slightly so the actual quadratic apex clears intermediate towers
  const avgEndY = (srcY + tgtY) * 0.5
  const controlY = avgEndY + (peakY - avgEndY) * 1.45

  const start = new THREE.Vector3(sx, srcY, sz)
  const mid = new THREE.Vector3(
    (sx + tx) * 0.5 + nx * lateralOffset,
    controlY,
    (sz + tz) * 0.5 + nz * lateralOffset,
  )
  const end = new THREE.Vector3(tx, tgtY, tz)

  return {
    curve: new THREE.QuadraticBezierCurve3(start, mid, end),
    distance: horizDist,
  }
}

/**
 * Build a single merged tapered tube BufferGeometry with per-vertex `aColor`,
 * curve `aProgress`, opacity `aAlpha`, and dash flag `aDashed`.
 */
export function buildArcGeometry(
  arcs: ArcData[],
  options?: BuildArcGeometryOptions,
): THREE.BufferGeometry {
  const segments = options?.segments ?? DEFAULT_SEGMENTS
  const radialSegments = options?.radialSegments ?? DEFAULT_RADIAL_SEGMENTS
  const baseRadius = options?.baseRadius ?? DEFAULT_BASE_RADIUS

  const positions: number[] = []
  const colors: number[] = []
  const progress: number[] = []
  const alphas: number[] = []
  const dashedFlags: number[] = []
  const up = new THREE.Vector3(0, 1, 0)
  const tmpColor = new THREE.Color()

  for (const arc of arcs) {
    const pts: THREE.Vector3[] = []
    for (let i = 0; i <= segments; i++) {
      pts.push(arc.curve.getPoint(i / segments))
    }
    tmpColor.set(arc.color)
    const arcAlpha = arc.alpha ?? 1.0
    const arcDashed = arc.dashed ? 1.0 : 0.0
    // Slightly slimmer tubes for dashed read-only arcs so solid edit arcs lead visually
    const radiusScale = arc.dashed ? 0.78 : 1.0

    for (let i = 0; i < segments; i++) {
      const t0 = i / segments
      const t1 = (i + 1) / segments
      const p0 = pts[i]
      const p1 = pts[i + 1]
      const tangent = new THREE.Vector3().subVectors(p1, p0)
      if (tangent.lengthSq() < 1e-8) continue
      tangent.normalize()

      const normal = new THREE.Vector3().crossVectors(tangent, up)
      if (normal.lengthSq() < 1e-4) normal.set(1, 0, 0)
      else normal.normalize()
      const binormal = new THREE.Vector3().crossVectors(tangent, normal).normalize()

      const r0 = baseRadius * radiusScale * (1.0 - 0.38 * Math.sin(t0 * Math.PI))
      const r1 = baseRadius * radiusScale * (1.0 - 0.38 * Math.sin(t1 * Math.PI))

      for (let j = 0; j < radialSegments; j++) {
        const th0 = (j / radialSegments) * Math.PI * 2
        const th1 = ((j + 1) / radialSegments) * Math.PI * 2
        const c0 = Math.cos(th0)
        const s0 = Math.sin(th0)
        const c1 = Math.cos(th1)
        const s1 = Math.sin(th1)

        const ax = p0.x + (normal.x * c0 + binormal.x * s0) * r0
        const ay = p0.y + (normal.y * c0 + binormal.y * s0) * r0
        const az = p0.z + (normal.z * c0 + binormal.z * s0) * r0

        const bx = p0.x + (normal.x * c1 + binormal.x * s1) * r0
        const by = p0.y + (normal.y * c1 + binormal.y * s1) * r0
        const bz = p0.z + (normal.z * c1 + binormal.z * s1) * r0

        const cx = p1.x + (normal.x * c0 + binormal.x * s0) * r1
        const cy = p1.y + (normal.y * c0 + binormal.y * s0) * r1
        const cz = p1.z + (normal.z * c0 + binormal.z * s0) * r1

        const dx = p1.x + (normal.x * c1 + binormal.x * s1) * r1
        const dy = p1.y + (normal.y * c1 + binormal.y * s1) * r1
        const dz = p1.z + (normal.z * c1 + binormal.z * s1) * r1

        positions.push(
          ax, ay, az, cx, cy, cz, bx, by, bz,
          bx, by, bz, cx, cy, cz, dx, dy, dz,
        )
        progress.push(t0, t1, t0, t0, t1, t1)
        for (let k = 0; k < 6; k++) {
          colors.push(tmpColor.r, tmpColor.g, tmpColor.b)
          alphas.push(arcAlpha)
          dashedFlags.push(arcDashed)
        }
      }
    }
  }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3))
  geom.setAttribute("aColor", new THREE.Float32BufferAttribute(colors, 3))
  geom.setAttribute("aProgress", new THREE.Float32BufferAttribute(progress, 1))
  geom.setAttribute("aAlpha", new THREE.Float32BufferAttribute(alphas, 1))
  geom.setAttribute("aDashed", new THREE.Float32BufferAttribute(dashedFlags, 1))
  return geom
}

/**
 * Animated directional comet ShaderMaterial shared by DependencyPipes and AgentTrails.
 * Supports per-vertex `aAlpha` age decay and `aDashed` styling for read-only hops.
 */
export function createSkyArcMaterial(options?: SkyArcMaterialOptions): THREE.ShaderMaterial {
  const cometSpeed = options?.cometSpeed ?? 0.55
  const dashFrequency = options?.dashFrequency ?? 22.0

  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uIsLight: { value: 0 },
      uCometSpeed: { value: cometSpeed },
      uDashFreq: { value: dashFrequency },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute float aProgress;
      attribute float aAlpha;
      attribute float aDashed;
      varying vec3 vColor;
      varying float vProgress;
      varying float vAlpha;
      varying float vDashed;
      void main() {
        vColor = aColor;
        vProgress = aProgress;
        vAlpha = aAlpha;
        vDashed = aDashed;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uIsLight;
      uniform float uCometSpeed;
      uniform float uDashFreq;
      varying vec3 vColor;
      varying float vProgress;
      varying float vAlpha;
      varying float vDashed;
      void main() {
        float endFade = smoothstep(0.0, 0.06, vProgress) * smoothstep(1.0, 0.94, vProgress);
        float baseAlpha = mix(0.24, 0.34, uIsLight);
        float phase = fract(vProgress * 2.0 - uTime * uCometSpeed);
        float comet = pow(max(smoothstep(0.55, 0.98, phase), 0.0), 2.4) * smoothstep(1.0, 0.98, phase);
        float dashPattern = smoothstep(0.32, 0.42, fract(vProgress * uDashFreq));
        float styleMask = mix(1.0, dashPattern * 0.65, vDashed);
        float cometStrength = mix(0.85, 0.45, vDashed);
        float alpha = clamp(baseAlpha + comet * cometStrength, 0.0, 0.96) * endFade * vAlpha * styleMask;
        if (alpha < 0.004) discard;
        vec3 col = mix(vColor, vec3(1.0), comet * mix(0.72, 0.45, vDashed));
        gl_FragColor = vec4(col, alpha);
        #include <colorspace_fragment>
      }
    `,
  })
}

/** Update Sky-Arc material uniforms & blending for light vs. dark theme. */
export function updateSkyArcMaterialTheme(material: THREE.ShaderMaterial, isLight: boolean): void {
  material.uniforms.uIsLight.value = isLight ? 1 : 0
  const nextBlending = isLight ? THREE.NormalBlending : THREE.AdditiveBlending
  if (material.blending !== nextBlending) {
    material.blending = nextBlending
    material.needsUpdate = true
  }
}
