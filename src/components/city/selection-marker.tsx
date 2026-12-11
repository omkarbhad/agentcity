"use client"

import { useEffect, useMemo, memo } from "react"
import { useFrame } from "@react-three/fiber"
import * as THREE from "three"
import type { CitySnapshot } from "@/lib/types/city"
import { getBuildingWidth, getRooftopY, ISLAND_PLAZA_Y } from "@/lib/visualization/building-dimensions"
import { buildIslandFolderColorMap, getInternalFolderKey } from "@/lib/district-colors"
import { useResolvedTheme, useSettings } from "@/lib/settings"
import { useCityStore } from "./use-city-store"
import { THEME } from "@/lib/theme"

interface SelectionMarkerProps {
  snapshot: CitySnapshot
}

export const SelectionMarker = memo(function SelectionMarker({ snapshot }: SelectionMarkerProps) {
  const selectedFile = useCityStore((s) => s.selectedFile)
  const terrainStyle = useSettings((s) => s.terrainStyle)
  const isLight = useResolvedTheme() === "light"

  const fileData = useMemo(() => {
    if (!selectedFile) return null
    return snapshot.files.find((f) => f.path === selectedFile) ?? null
  }, [selectedFile, snapshot.files])

  const islandFolderColorMap = useMemo(() => buildIslandFolderColorMap(snapshot), [snapshot])

  const districtColor = useMemo(() => {
    if (!fileData) return THEME.cream
    if (terrainStyle !== "plain") {
      const folderColor = islandFolderColorMap.get(`${fileData.district}::${getInternalFolderKey(fileData)}`)
      if (folderColor) return folderColor
    }
    return snapshot.districts.find((d) => d.name === fileData.district)?.color ?? THEME.cream
  }, [fileData, terrainStyle, islandFolderColorMap, snapshot.districts])

  const beamMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uColor: { value: new THREE.Color(THEME.cream) },
          uTime: { value: 0 },
          uIsLight: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vNormal;
          varying vec3 vViewDir;
          void main() {
            vUv = uv;
            vNormal = normalize(normalMatrix * normal);
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vViewDir = normalize(-mvPos.xyz);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          uniform float uTime;
          uniform float uIsLight;
          varying vec2 vUv;
          varying vec3 vNormal;
          varying vec3 vViewDir;
          void main() {
            float fresnel = max(abs(dot(normalize(vNormal), normalize(vViewDir))), 0.0);
            float edge = pow(fresnel, 2.1);
            float vFade = smoothstep(0.0, 0.12, vUv.y) * pow(max(1.0 - vUv.y, 0.0), 2.3);
            float shimmer = 0.88 + 0.12 * sin(vUv.y * 7.0 - uTime * 1.6);
            float alpha = edge * vFade * shimmer * mix(0.28, 0.18, uIsLight);
            if (alpha < 0.003) discard;
            vec3 col = mix(uColor, vec3(1.0), 0.25);
            gl_FragColor = vec4(col, alpha);
            #include <colorspace_fragment>
          }
        `,
      }),
    []
  )

  const poolMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uColor: { value: new THREE.Color(THEME.cream) },
          uTime: { value: 0 },
          uIsLight: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          uniform float uTime;
          uniform float uIsLight;
          varying vec2 vUv;
          void main() {
            float r = length(vUv * 2.0 - 1.0);
            if (r > 1.0) discard;
            float pool = exp(-r * r * 4.4) * mix(0.42, 0.28, uIsLight);
            float pulse = 0.84 + 0.16 * sin(uTime * 2.4);
            float ring = smoothstep(0.045, 0.0, abs(r - 0.56)) * 0.78 * pulse;
            float outerFade = 1.0 - smoothstep(0.75, 1.0, r);
            float alpha = clamp((pool + ring) * outerFade, 0.0, 0.9);
            if (alpha < 0.004) discard;
            vec3 col = mix(uColor, vec3(1.0), ring * 0.45);
            gl_FragColor = vec4(col, alpha);
            #include <colorspace_fragment>
          }
        `,
      }),
    []
  )

  useEffect(
    () => () => {
      beamMaterial.dispose()
      poolMaterial.dispose()
    },
    [beamMaterial, poolMaterial]
  )

  useEffect(() => {
    const nextBlending = isLight ? THREE.NormalBlending : THREE.AdditiveBlending
    for (const mat of [beamMaterial, poolMaterial]) {
      mat.uniforms.uColor.value.set(districtColor)
      mat.uniforms.uIsLight.value = isLight ? 1 : 0
      if (mat.blending !== nextBlending) {
        mat.blending = nextBlending
        mat.needsUpdate = true
      }
    }
  }, [beamMaterial, poolMaterial, districtColor, isLight])

  useFrame(({ clock }) => {
    if (!fileData) return
    const t = clock.elapsedTime
    beamMaterial.uniforms.uTime.value = t
    poolMaterial.uniforms.uTime.value = t
  })

  if (!fileData) return null

  const buildingWidth = getBuildingWidth(fileData)
  const rooftopY = getRooftopY(fileData, terrainStyle)
  const ringRadius = buildingWidth * 0.64 + 0.2
  const beamHeight = Math.max(8, rooftopY * 1.25 + 5.5)
  const poolSize = ringRadius * 3.1
  const markerY = terrainStyle !== "plain" ? ISLAND_PLAZA_Y + 0.025 : 0.08

  return (
    <group position={[fileData.position.x, markerY, fileData.position.z]}>
      {/* Smooth volumetric Fresnel spotlight cone */}
      <mesh position={[0, beamHeight * 0.5, 0]} material={beamMaterial} renderOrder={2}>
        <cylinderGeometry args={[ringRadius * 0.34, ringRadius * 1.18, beamHeight, 36, 1, true]} />
      </mesh>

      {/* Soft Gaussian ground spotlight pool + crisp inner reticle */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} material={poolMaterial} renderOrder={2}>
        <planeGeometry args={[poolSize, poolSize]} />
      </mesh>
    </group>
  )
})
