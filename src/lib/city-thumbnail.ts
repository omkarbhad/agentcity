"use client"

import type { CitySnapshot } from "@/lib/types/city"
import { getBuildingHeight, getBuildingWidth } from "@/lib/visualization/building-dimensions"
import { getProjectThumbnailData, type ThumbnailData } from "@/lib/tauri"

const CACHE_FAMILY = "codecity:thumb:"
/** Raise the number when the drawing changes, so old pictures are dropped. */
const CACHE_PREFIX = `${CACHE_FAMILY}v3:`
const MAX_LOCAL_CACHE_ENTRIES = 40
const MAX_DRAW_BUILDINGS = 2400

const PHOTO_PREFIX = "agentcity:photo:"
/** The names of the kept photos, newest first. */
const PHOTO_NAMES = "agentcity:photos"
/** About 100 KB each, and the browser keeps 5 MB in all. */
const MAX_PHOTOS = 12

type PictureTheme = "light" | "dark"

/** A picture of a city, and whether it shows the city by day or by night. */
export interface CityPicture {
  src: string
  theme: PictureTheme
}

const photos = new Map<string, string>()
const memoryCache = new Map<string, string>()
const inflight = new Map<string, Promise<string | null>>()

// Serialized queue so cold dashboard loads never stream 10 huge snapshots over IPC at once.
let queueTail: Promise<void> = Promise.resolve()

function cacheKey(projectId: string, version: string, theme: PictureTheme): string {
  return `${CACHE_PREFIX}${projectId}:${version}:${theme}`
}

function getCachedCityThumbnail(
  projectId: string,
  version: string,
  theme: PictureTheme,
): string | null {
  const key = cacheKey(projectId, version, theme)
  const mem = memoryCache.get(key)
  if (mem) return mem
  if (typeof window === "undefined") return null
  try {
    const stored = window.localStorage.getItem(key)
    if (stored) {
      memoryCache.set(key, stored)
      return stored
    }
  } catch {
    // ignore storage access errors
  }
  return null
}

function saveCachedThumbnail(key: string, dataUrl: string) {
  memoryCache.set(key, dataUrl)
  if (typeof window === "undefined") return
  try {
    // Drop pictures of an older drawing, and the oldest of this one when there are too many.
    const thumbKeys: string[] = []
    const outdated: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i)
      if (k?.startsWith(CACHE_PREFIX)) thumbKeys.push(k)
      else if (k?.startsWith(CACHE_FAMILY)) outdated.push(k)
    }
    for (const k of outdated) window.localStorage.removeItem(k)
    if (thumbKeys.length >= MAX_LOCAL_CACHE_ENTRIES) {
      for (const k of thumbKeys.slice(0, thumbKeys.length - MAX_LOCAL_CACHE_ENTRIES + 5)) {
        window.localStorage.removeItem(k)
      }
    }
    window.localStorage.setItem(key, dataUrl)
  } catch {
    // localStorage full: memoryCache still holds it for this session
  }
}

function photoNames(): string[] {
  try {
    return JSON.parse(window.localStorage.getItem(PHOTO_NAMES) ?? "[]") as string[]
  } catch {
    return []
  }
}

/** Keeps the picture taken in the 3D view. The oldest go when there are too many. */
export function saveCityPhoto(projectId: string, theme: PictureTheme, src: string) {
  const name = `${projectId}:${theme}`
  photos.set(name, src)
  try {
    const names = [name, ...photoNames().filter((other) => other !== name)]
    for (const old of names.splice(MAX_PHOTOS)) window.localStorage.removeItem(PHOTO_PREFIX + old)
    window.localStorage.setItem(PHOTO_PREFIX + name, src)
    window.localStorage.setItem(PHOTO_NAMES, JSON.stringify(names))
  } catch {
    // Storage full or closed: the picture is there until the app is
  }
}

function cityPhoto(projectId: string, theme: PictureTheme): CityPicture | null {
  const name = `${projectId}:${theme}`
  let src = photos.get(name) ?? null
  if (!src) {
    try {
      src = window.localStorage.getItem(PHOTO_PREFIX + name)
    } catch {
      return null
    }
    if (src) photos.set(name, src)
  }
  return src ? { src, theme } : null
}

/** The picture of a city that is at hand: its photo, by this light or the other one, or its drawing. */
export function getCityPicture(projectId: string, version: string, theme: PictureTheme): CityPicture | null {
  const photo = cityPhoto(projectId, theme) ?? cityPhoto(projectId, theme === "dark" ? "light" : "dark")
  if (photo) return photo
  const src = getCachedCityThumbnail(projectId, version, theme)
  return src ? { src, theme } : null
}

/** Forgets every picture of a city that is gone or built anew. */
export function forgetCityPictures(projectId: string) {
  for (const theme of ["light", "dark"] as const) photos.delete(`${projectId}:${theme}`)
  try {
    const mine = (name: string) => name.startsWith(`${projectId}:`)
    for (const name of photoNames().filter(mine)) window.localStorage.removeItem(PHOTO_PREFIX + name)
    window.localStorage.setItem(PHOTO_NAMES, JSON.stringify(photoNames().filter((name) => !mine(name))))
  } catch {
    // Nothing is kept there then
  }
  const prefix = `${CACHE_PREFIX}${projectId}:`
  for (const key of Array.from(memoryCache.keys())) {
    if (key.startsWith(prefix)) memoryCache.delete(key)
  }
  if (typeof window === "undefined") return
  try {
    const toRemove: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i)
      if (k && k.startsWith(prefix)) toRemove.push(k)
    }
    for (const k of toRemove) window.localStorage.removeItem(k)
  } catch {
    // ignore
  }
}

/**
 * Returns a cached WebP/PNG data URL for a project's isometric city thumbnail.
 * If not cached, fetches the snapshot one-at-a-time, renders on an offscreen 2D
 * canvas (0 WebGL contexts!), caches the tiny image, and drops the snapshot.
 */
export function loadCityThumbnail(
  projectId: string,
  version: string,
  theme: PictureTheme,
): Promise<string | null> {
  const cached = getCachedCityThumbnail(projectId, version, theme)
  if (cached) return Promise.resolve(cached)

  const key = cacheKey(projectId, version, theme)
  const existing = inflight.get(key)
  if (existing) return existing

  const promise = new Promise<string | null>((resolve) => {
    queueTail = queueTail
      .then(async () => {
        // Re-check cache in case another call filled it while waiting in queue
        const again = getCachedCityThumbnail(projectId, version, theme)
        if (again) {
          resolve(again)
          return
        }
        const data = await getProjectThumbnailData(projectId)
        if (!data || data.files.length === 0) {
          resolve(null)
          return
        }
        const dataUrl = renderIsometricCityThumbnail(data, theme)
        if (dataUrl) saveCachedThumbnail(key, dataUrl)
        resolve(dataUrl)
      })
      .catch(() => resolve(null))
      .finally(() => {
        inflight.delete(key)
      })
  })

  inflight.set(key, promise)
  return promise
}

// ── Pure 2D Canvas Isometric City Renderer (0 WebGL contexts, ~3-5ms) ──

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "")
  if (clean.length !== 6) return [120, 140, 165]
  const n = Number.parseInt(clean, 16)
  if (Number.isNaN(n)) return [120, 140, 165]
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function shadeRgb([r, g, b]: [number, number, number], factor: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  return `rgb(${clamp(r * factor)},${clamp(g * factor)},${clamp(b * factor)})`
}

interface ColoredDistrict {
  name?: string
  color?: string
  subDistricts?: ColoredDistrict[]
}

function collectDistrictColorMap(districts: ColoredDistrict[], map: Map<string, string>) {
  for (const d of districts) {
    if (d.name && d.color) map.set(d.name, d.color)
    if (d.subDistricts?.length) collectDistrictColorMap(d.subDistricts, map)
  }
}

type ThumbnailInput = ThumbnailData | Pick<CitySnapshot, "districts" | "files">
type ThumbnailInputFile = ThumbnailInput["files"][number]

export function renderIsometricCityThumbnail(
  snapshot: ThumbnailInput,
  theme: PictureTheme,
  width = 640,
  height = 400,
): string | null {
  if (typeof document === "undefined") return null
  const allFiles = snapshot.files ?? []
  if (allFiles.length === 0) return null

  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d")
  if (!ctx) return null

  const districtColors = new Map<string, string>()
  collectDistrictColorMap(snapshot.districts ?? [], districtColors)

  // Subsample evenly if a huge city has > MAX_DRAW_BUILDINGS so thumbnailing stays < 6ms
  let files: readonly ThumbnailInputFile[] = allFiles
  if (allFiles.length > MAX_DRAW_BUILDINGS) {
    const step = allFiles.length / MAX_DRAW_BUILDINGS
    const picked: ThumbnailInputFile[] = []
    for (let i = 0; i < MAX_DRAW_BUILDINGS; i++) {
      picked.push(allFiles[Math.floor(i * step)])
    }
    files = picked
  }

  // Isometric projection basis (matches 3D overview camera angle)
  const COS = 0.8660254 // cos(30°)
  const SIN = 0.48      // slightly flattened for crisp city overview

  const project = (x: number, y: number, z: number): [number, number] => [
    (x - z) * COS,
    (x + z) * SIN - y,
  ]

  // Compute projected 2D bounding box across all buildings + district pads
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity

  const include = (px: number, py: number) => {
    if (px < minX) minX = px
    if (px > maxX) maxX = px
    if (py < minY) minY = py
    if (py > maxY) maxY = py
  }

  for (const d of snapshot.districts ?? []) {
    const b = d.bounds
    if (!b) continue
    include(...project(b.x, 0, b.z))
    include(...project(b.x + b.width, 0, b.z))
    include(...project(b.x, 0, b.z + b.depth))
    include(...project(b.x + b.width, 0, b.z + b.depth))
  }

  interface DrawItem {
    x: number
    z: number
    halfW: number
    h: number
    rgb: [number, number, number]
    depthKey: number
  }

  const items: DrawItem[] = []
  for (const f of files) {
    const x = f.position?.x ?? 0
    const z = f.position?.z ?? 0
    const w = getBuildingWidth({
      width: f.width,
      functions: "functions" in f ? f.functions : [],
    })
    const halfW = w * 0.46
    const h = getBuildingHeight(f)
    const colorHex = districtColors.get(f.district) || "#60a5fa"
    const rgb = hexToRgb(colorHex)

    include(...project(x - halfW, 0, z - halfW))
    include(...project(x + halfW, 0, z + halfW))
    include(...project(x, h, z))

    items.push({ x, z, halfW, h, rgb, depthKey: x + z })
  }

  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null

  const pad = 28
  // The name of the city stands below the drawing
  const room = height - pad - 84
  const spanX = maxX - minX
  const spanY = maxY - minY
  const scale = Math.min((width - pad * 2) / spanX, room / spanY)
  const offsetX = (width - spanX * scale) / 2 - minX * scale
  const offsetY = pad + (room - spanY * scale) / 2 - minY * scale

  const toScreen = (x: number, y: number, z: number): [number, number] => {
    const [px, py] = project(x, y, z)
    return [px * scale + offsetX, py * scale + offsetY]
  }

  // Draw top-level district outlines on the ground plane
  ctx.lineWidth = 1.25
  for (const d of snapshot.districts ?? []) {
    const b = d.bounds
    if (!b) continue
    const [p1x, p1y] = toScreen(b.x, 0, b.z)
    const [p2x, p2y] = toScreen(b.x + b.width, 0, b.z)
    const [p3x, p3y] = toScreen(b.x + b.width, 0, b.z + b.depth)
    const [p4x, p4y] = toScreen(b.x, 0, b.z + b.depth)
    const rgb = hexToRgb(d.color || "#60a5fa")
    ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${theme === "light" ? 0.07 : 0.1})`
    ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${theme === "light" ? 0.55 : 0.45})`
    ctx.beginPath()
    ctx.moveTo(p1x, p1y)
    ctx.lineTo(p2x, p2y)
    ctx.lineTo(p3x, p3y)
    ctx.lineTo(p4x, p4y)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
  }

  // Painter's algorithm back-to-front
  items.sort((a, b) => a.depthKey - b.depthKey)

  for (const it of items) {
    const x0 = it.x - it.halfW
    const x1 = it.x + it.halfW
    const z0 = it.z - it.halfW
    const z1 = it.z + it.halfW

    // Top face corners (at y = h)
    const [t0x, t0y] = toScreen(x0, it.h, z0)
    const [t1x, t1y] = toScreen(x1, it.h, z0)
    const [t2x, t2y] = toScreen(x1, it.h, z1)
    const [t3x, t3y] = toScreen(x0, it.h, z1)

    // Visible bottom corners (at y = 0)
    const [b1x, b1y] = toScreen(x1, 0, z0)
    const [b2x, b2y] = toScreen(x1, 0, z1)
    const [b3x, b3y] = toScreen(x0, 0, z1)

    // Left visible face (z = z1, from x0 to x1)
    ctx.fillStyle = shadeRgb(it.rgb, theme === "light" ? 0.88 : 0.82)
    ctx.beginPath()
    ctx.moveTo(t3x, t3y)
    ctx.lineTo(t2x, t2y)
    ctx.lineTo(b2x, b2y)
    ctx.lineTo(b3x, b3y)
    ctx.closePath()
    ctx.fill()

    // Right visible face (x = x1, from z0 to z1)
    ctx.fillStyle = shadeRgb(it.rgb, theme === "light" ? 0.72 : 0.64)
    ctx.beginPath()
    ctx.moveTo(t2x, t2y)
    ctx.lineTo(t1x, t1y)
    ctx.lineTo(b1x, b1y)
    ctx.lineTo(b2x, b2y)
    ctx.closePath()
    ctx.fill()

    // Top face
    ctx.fillStyle = shadeRgb(it.rgb, theme === "light" ? 1.08 : 1.04)
    ctx.beginPath()
    ctx.moveTo(t0x, t0y)
    ctx.lineTo(t1x, t1y)
    ctx.lineTo(t2x, t2y)
    ctx.lineTo(t3x, t3y)
    ctx.closePath()
    ctx.fill()
  }

  try {
    const webp = canvas.toDataURL("image/webp", 0.85)
    if (webp.startsWith("data:image/webp")) return webp
  } catch {
    // fallback to PNG
  }
  return canvas.toDataURL("image/png")
}
