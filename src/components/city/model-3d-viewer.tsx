"use client"

import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react"
import { Canvas, useThree } from "@react-three/fiber"
import { Grid, OrbitControls } from "@react-three/drei"
import * as THREE from "three"
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js"
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js"
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js"
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js"
import {
  BoxIcon,
  LayoutGridIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "@/components/ui/icons"
import { AppIcon } from "@/components/ui/app-icon"
import { Chip } from "@/components/base/badges/chip"
import { Button as BuiButton } from "@/components/base/buttons/button"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/base/segmented-control/segmented-control"
import { cn } from "@codecity/ui/lib/utils"
import { readBinaryFileBase64 } from "@/lib/tauri"
import { useResolvedTheme } from "@/lib/settings"
import { ViewerBarSlot } from "./viewer-bar"
import { ReleaseOnClose } from "./release-on-close"

export interface Model3DViewerProps {
  repoUrl?: string
  filePath?: string
  path?: string
  fileName: string
  size?: number
}

type RenderMode = "solid" | "wireframe"

interface ModelStats {
  meshes: number
  vertices: number
  triangles: number
}

interface LoadedModel {
  object: THREE.Group
  floorY: number
  stats: ModelStats
}

const DEFAULT_CAMERA_POSITION: [number, number, number] = [2.8, 2.0, 3.2]
const TARGET_BOUNDING_RADIUS = 1.5

const TEXTURE_MATERIAL_KEYS = [
  "map",
  "alphaMap",
  "aoMap",
  "bumpMap",
  "displacementMap",
  "emissiveMap",
  "envMap",
  "lightMap",
  "metalnessMap",
  "normalMap",
  "roughnessMap",
  "specularMap",
] as const

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B"
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatCompactCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}k`
  return value.toLocaleString()
}

function getExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".")
  return dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : ""
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i)
  }
  return out
}

function createDefaultMaterial(vertexColors = false): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: vertexColors ? 0xffffff : 0x94a3b8,
    roughness: 0.45,
    metalness: 0.15,
    vertexColors,
    side: THREE.DoubleSide,
  })
}

function disposeMaterial(material: THREE.Material) {
  const matRecord = material as unknown as Record<string, unknown>
  for (const key of TEXTURE_MATERIAL_KEYS) {
    const tex = matRecord[key]
    if (tex instanceof THREE.Texture) {
      tex.dispose()
    }
  }
  material.dispose()
}

function disposeObject3D(root: THREE.Object3D) {
  root.traverse((node) => {
    if (
      node instanceof THREE.Mesh ||
      node instanceof THREE.Line ||
      node instanceof THREE.Points
    ) {
      if (node.geometry) {
        node.geometry.dispose()
      }
      if (Array.isArray(node.material)) {
        for (const mat of node.material) {
          disposeMaterial(mat)
        }
      } else if (node.material) {
        disposeMaterial(node.material)
      }
    }
  })
}

function isDefaultObjMaterial(mat: THREE.Material): boolean {
  if (!(mat instanceof THREE.MeshPhongMaterial)) return false
  return !mat.name && !mat.map && !mat.vertexColors
}

function normalizeAndMeasure(rawRoot: THREE.Object3D, ensureObjMaterials: boolean): LoadedModel {
  let meshes = 0
  let vertices = 0
  let triangles = 0

  rawRoot.traverse((node) => {
    if (node instanceof THREE.Mesh) {
      meshes += 1
      const geom = node.geometry as THREE.BufferGeometry | undefined
      if (geom) {
        if (!geom.attributes.normal && geom.attributes.position) {
          geom.computeVertexNormals()
        }
        const pos = geom.attributes.position
        if (pos) {
          vertices += pos.count
          if (geom.index) {
            triangles += Math.floor(geom.index.count / 3)
          } else {
            triangles += Math.floor(pos.count / 3)
          }
        }
      }

      if (!node.material) {
        const hasColors = Boolean(geom?.attributes.color)
        node.material = createDefaultMaterial(hasColors)
      } else if (ensureObjMaterials) {
        if (Array.isArray(node.material)) {
          node.material = node.material.map((m) => {
            if (isDefaultObjMaterial(m)) {
              disposeMaterial(m)
              return createDefaultMaterial(Boolean(geom?.attributes.color))
            }
            return m
          })
        } else if (isDefaultObjMaterial(node.material)) {
          disposeMaterial(node.material)
          node.material = createDefaultMaterial(Boolean(geom?.attributes.color))
        }
      }
    }
  })

  const wrapper = new THREE.Group()
  rawRoot.updateMatrixWorld(true)

  const box = new THREE.Box3().setFromObject(rawRoot)
  let floorY = -TARGET_BOUNDING_RADIUS

  if (!box.isEmpty()) {
    const center = box.getCenter(new THREE.Vector3())
    const sphere = box.getBoundingSphere(new THREE.Sphere())
    const scale = sphere.radius > 1e-6 ? TARGET_BOUNDING_RADIUS / sphere.radius : 1

    rawRoot.position.sub(center)
    wrapper.add(rawRoot)
    wrapper.scale.setScalar(scale)
    wrapper.updateMatrixWorld(true)

    const normalizedBox = new THREE.Box3().setFromObject(wrapper)
    if (!normalizedBox.isEmpty()) {
      floorY = normalizedBox.min.y - 0.01
    }
  } else {
    wrapper.add(rawRoot)
  }

  return {
    object: wrapper,
    floorY,
    stats: { meshes, vertices, triangles },
  }
}

async function parseModelBytes(ext: string, bytes: Uint8Array): Promise<LoadedModel> {
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer

  if (ext === "glb" || ext === "gltf") {
    const loader = new GLTFLoader()
    const payload = ext === "gltf" ? new TextDecoder("utf-8").decode(bytes) : buffer
    const gltf = await new Promise<Awaited<ReturnType<GLTFLoader["parseAsync"]>>>(
      (resolve, reject) => {
        loader.parse(payload, "", resolve, (err) => {
          reject(err instanceof Error ? err : new Error(String(err)))
        })
      },
    )
    return normalizeAndMeasure(gltf.scene, false)
  }

  if (ext === "obj") {
    const text = new TextDecoder("utf-8").decode(bytes)
    const loader = new OBJLoader()
    const group = loader.parse(text)
    return normalizeAndMeasure(group, true)
  }

  if (ext === "stl") {
    const loader = new STLLoader()
    const geometry = loader.parse(buffer)
    if (!geometry.attributes.normal) {
      geometry.computeVertexNormals()
    }
    const mesh = new THREE.Mesh(geometry, createDefaultMaterial(Boolean(geometry.attributes.color)))
    return normalizeAndMeasure(mesh, false)
  }

  if (ext === "ply") {
    const loader = new PLYLoader()
    const geometry = loader.parse(buffer)
    if (!geometry.attributes.normal) {
      geometry.computeVertexNormals()
    }
    const mesh = new THREE.Mesh(geometry, createDefaultMaterial(Boolean(geometry.attributes.color)))
    return normalizeAndMeasure(mesh, false)
  }

  throw new Error(`Unsupported 3D model format ".${ext || "unknown"}"`)
}

function setWireframeMode(root: THREE.Object3D, wireframe: boolean) {
  root.traverse((node) => {
    if (node instanceof THREE.Mesh && node.material) {
      const mats = Array.isArray(node.material) ? node.material : [node.material]
      for (const mat of mats) {
        if ("wireframe" in mat) {
          ;(mat as THREE.MeshStandardMaterial).wireframe = wireframe
        }
      }
    }
  })
}

function ModelScene({
  model,
  wireframe,
  showGrid,
  autoRotate,
  resetTick,
  isDark,
}: {
  model: LoadedModel
  wireframe: boolean
  showGrid: boolean
  autoRotate: boolean
  resetTick: number
  isDark: boolean
}) {
  const controlsRef = useRef<ComponentRef<typeof OrbitControls> | null>(null)
  const { camera } = useThree()

  useEffect(() => {
    setWireframeMode(model.object, wireframe)
  }, [model, wireframe])

  useEffect(() => {
    camera.position.set(...DEFAULT_CAMERA_POSITION)
    camera.lookAt(0, 0, 0)
    if (controlsRef.current) {
      controlsRef.current.target.set(0, 0, 0)
      controlsRef.current.update()
    }
  }, [camera, resetTick, model])

  const canvasBg = isDark ? "#111215" : "#f4f5f7"
  const gridCellColor = isDark ? "#2a2e37" : "#d4d8e0"
  const gridSectionColor = isDark ? "#3c4250" : "#b3bac6"

  return (
    <>
      <color attach="background" args={[canvasBg]} />

      <ambientLight intensity={isDark ? 0.55 : 0.75} />
      <hemisphereLight
        args={[isDark ? "#dce6ff" : "#ffffff", isDark ? "#23262f" : "#cfd5df", isDark ? 0.65 : 0.7]}
      />
      <directionalLight position={[5, 7, 5]} intensity={isDark ? 1.35 : 1.2} />
      <directionalLight position={[-5, 3, -4]} intensity={isDark ? 0.55 : 0.45} />

      <primitive object={model.object} />

      {showGrid && (
        <Grid
          position={[0, model.floorY, 0]}
          args={[12, 12]}
          cellSize={0.5}
          cellThickness={0.6}
          cellColor={gridCellColor}
          sectionSize={2}
          sectionThickness={1}
          sectionColor={gridSectionColor}
          fadeDistance={14}
          fadeStrength={1.2}
          infiniteGrid
        />
      )}

      <OrbitControls
        ref={controlsRef}
        makeDefault
        enableDamping
        dampingFactor={0.08}
        autoRotate={autoRotate}
        autoRotateSpeed={1.6}
        minDistance={0.5}
        maxDistance={25}
      />
    </>
  )
}

export function Model3DViewer({
  repoUrl,
  filePath,
  path,
  fileName,
  size,
}: Model3DViewerProps) {
  const theme = useResolvedTheme()
  const isDark = theme === "dark"

  const [model, setModel] = useState<LoadedModel | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [renderMode, setRenderMode] = useState<RenderMode>("solid")
  const [showGrid, setShowGrid] = useState(true)
  const [autoRotate, setAutoRotate] = useState(false)
  const [resetTick, setResetTick] = useState(0)

  const ext = useMemo(() => getExtension(fileName), [fileName])
  const formatBadge = ext ? ext.toUpperCase() : "3D"

  useEffect(() => {
    let cancelled = false
    let loaded: LoadedModel | null = null

    setLoading(true)
    setError(null)
    setModel(null)

    async function load() {
      try {
        const base64 = await readBinaryFileBase64({ repoUrl, filePath, path })
        if (cancelled) return

        const bytes = base64ToUint8Array(base64)
        const parsed = await parseModelBytes(ext, bytes)
        if (cancelled) {
          disposeObject3D(parsed.object)
          return
        }

        loaded = parsed
        setModel(parsed)
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    void load()

    return () => {
      cancelled = true
      if (loaded) {
        disposeObject3D(loaded.object)
      }
    }
  }, [repoUrl, filePath, path, ext])

  const controls = (
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <SegmentedControl
          aria-label="Shading mode"
          variant="solid"
          selectedKeys={new Set([renderMode])}
          onSelectionChange={(keys) => {
            const first = [...keys][0]
            if (first === "solid" || first === "wireframe") {
              setRenderMode(first)
            }
          }}
        >
          <SegmentedControlItem id="solid" className="h-6 px-2 text-[11.5px]">
            Solid
          </SegmentedControlItem>
          <SegmentedControlItem id="wireframe" className="h-6 px-2 text-[11.5px]">
            Wireframe
          </SegmentedControlItem>
        </SegmentedControl>

        <div className="flex items-center gap-1">
          <BuiButton
            type="button"
            variant={showGrid ? "secondary" : "quiet"}
            size="xs"
            onClick={() => setShowGrid((g) => !g)}
            title={showGrid ? "Hide floor grid" : "Show floor grid"}
            aria-label={showGrid ? "Hide floor grid" : "Show floor grid"}
            aria-pressed={showGrid}
            className={cn(
              "gap-1 text-[11.5px]",
              showGrid ? "text-(--cream)" : "text-(--muted)",
            )}
          >
            <AppIcon icon={LayoutGridIcon} className="size-3.5" />
            <span>Grid</span>
          </BuiButton>

          <BuiButton
            type="button"
            variant={autoRotate ? "secondary" : "quiet"}
            size="xs"
            onClick={() => setAutoRotate((r) => !r)}
            title={autoRotate ? "Stop auto-rotate" : "Auto-rotate model"}
            aria-label={autoRotate ? "Stop auto-rotate" : "Auto-rotate model"}
            aria-pressed={autoRotate}
            className={cn(
              "gap-1 text-[11.5px]",
              autoRotate ? "text-(--cream)" : "text-(--muted)",
            )}
          >
            <AppIcon icon={RefreshCwIcon} className="size-3.5" />
            <span>Spin</span>
          </BuiButton>

          <BuiButton
            type="button"
            variant="quiet"
            size="xs"
            onClick={() => setResetTick((t) => t + 1)}
            title="Reset camera view"
            aria-label="Reset camera view"
            className="gap-1 text-[11.5px] text-(--muted) hover:text-(--cream)"
          >
            <AppIcon icon={RotateCcwIcon} className="size-3.5" />
            <span>Reset</span>
          </BuiButton>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 text-[11px] tabular-nums text-(--muted)">
        <Chip variant="caption" color="neutral" className="py-0 text-[10.5px] uppercase">
          {formatBadge}
        </Chip>
        {model && (
          <>
            <span>
              {model.stats.meshes} {model.stats.meshes === 1 ? "mesh" : "meshes"}
            </span>
            <span className="hidden sm:inline">
              · {formatCompactCount(model.stats.triangles)}{" "}
              {model.stats.triangles === 1 ? "tri" : "tris"}
            </span>
            <span className="hidden md:inline">
              · {formatCompactCount(model.stats.vertices)} verts
            </span>
          </>
        )}
        {size !== undefined && (
          <span className="hidden lg:inline">· {formatBytes(size)}</span>
        )}
      </div>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-(--bg-deep) text-(--cream)">
      <ViewerBarSlot
        fallback={
          <div className="flex h-9.5 shrink-0 items-center justify-between gap-2 border-b border-(--border-pixel) bg-(--bg) px-3">
            <div className="flex min-w-0 items-center gap-1.5">
              <AppIcon icon={BoxIcon} className="size-4 shrink-0 text-primary" />
              <span className="max-w-[180px] truncate text-[12.5px] font-medium text-(--cream)" title={fileName}>
                {fileName}
              </span>
            </div>
            {controls}
          </div>
        }
      >
        {controls}
      </ViewerBarSlot>

      <div className="relative min-h-0 flex-1">
        {loading ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-[12.5px] text-(--muted)">
            <AppIcon icon={LoaderCircleIcon} className="size-5 animate-spin text-(--muted)" />
            <span>Loading 3D model…</span>
          </div>
        ) : error ? (
          <div className="flex h-full w-full items-center justify-center p-6">
            <div className="flex max-w-lg items-start gap-2 rounded-[10px] border border-(--sev-high)/30 bg-(--sev-high)/10 px-4 py-3 text-[12.5px] text-(--sev-high)">
              <AppIcon icon={TriangleAlertIcon} className="mt-0.5 size-4 shrink-0" />
              <span>Could not load 3D model: {error}</span>
            </div>
          </div>
        ) : model ? (
          <Canvas
            dpr={[1, 2]}
            camera={{ position: DEFAULT_CAMERA_POSITION, fov: 45, near: 0.05, far: 100 }}
            gl={{ antialias: true, powerPreference: "high-performance" }}
          >
            <ReleaseOnClose />
            <ModelScene
              model={model}
              wireframe={renderMode === "wireframe"}
              showGrid={showGrid}
              autoRotate={autoRotate}
              resetTick={resetTick}
              isDark={isDark}
            />
          </Canvas>
        ) : null}
      </div>
    </div>
  )
}
