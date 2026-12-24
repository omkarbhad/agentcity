"use client"

import { useRef, useEffect, useCallback, useMemo } from "react"
import { useFrame, useThree } from "@react-three/fiber"
import { OrbitControls } from "@react-three/drei"
import * as THREE from "three"
import type { CitySnapshot } from "@/lib/types/city"
import type { CityBounds } from "@/lib/visualization/city-bounds"
import { getCityBounds } from "@/lib/visualization/city-bounds"
import { getBuildingHeight } from "@/lib/visualization/building-dimensions"
import { useCityStore } from "./use-city-store"
import { isTypingTarget } from "@/lib/keyboard"
import { IS_PREVIEW } from "@/lib/base-path"
import { twoFingers, type Finger } from "@/lib/visualization/two-fingers"

const OVERVIEW_AZIMUTH = Math.PI / 4
/** The homepage looks from lower down, so its city stands against the sky. */
const OVERVIEW_ELEVATION = IS_PREVIEW ? 0.27 : 0.62
/** From higher up, the city fills more of a screen that is taller than wide. */
const TALL_ELEVATION = IS_PREVIEW ? 0.27 : 0.9

/** Screen space the floating toolbar takes at the top of the canvas, and the margin kept at the bottom. */
const OVERLAY_TOP_PX = 64
const OVERLAY_BOTTOM_PX = 20
const SIDE_MARGIN = 0.94
/** Spires and their needles rise above the roof of the tallest towers. */
const SKYLINE_HEADROOM = 1.35
/** The camera never goes below the ground, which is one-sided. */
const MAX_POLAR = Math.PI / 2 - 0.05
const MIN_POLAR = 0.05
/** Fingers bring the camera this close to the spot it turns around, and then move that spot along. */
const TOUCH_CLOSEST = 12
/** And this low. Any lower, the ground leaves the bottom of the screen. */
const TOUCH_LOWEST = 5
/** The shore of an island reaches this far past its district. */
const SHORE = 5

interface CityBox {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  height: number
}

/**
 * The footprint of every district with the height of its tallest building. One box around all of
 * them would leave the empty corners of the city on screen. `skyline` is the part of the height that counts.
 */
export function getCityBoxes(snapshot: CitySnapshot, bounds: CityBounds, skyline = 1): CityBox[] {
  const heights = new Map<string, number>()
  for (const file of snapshot.files) heights.set(file.district, Math.max(heights.get(file.district) ?? 0, getBuildingHeight(file)))
  const boxes = snapshot.districts.flatMap(({ name, bounds: b }) =>
    b.width > 0 && b.depth > 0
      ? { minX: b.x - SHORE, maxX: b.x + b.width + SHORE, minZ: b.z - SHORE, maxZ: b.z + b.depth + SHORE, height: (heights.get(name) ?? 0) * SKYLINE_HEADROOM * skyline }
      : []
  )
  const { minX, maxX, minZ, maxZ } = bounds
  return boxes.length > 0 ? boxes : [{ minX, maxX, minZ, maxZ, height: Math.max(0, ...heights.values()) * SKYLINE_HEADROOM * skyline }]
}

/**
 * Camera position + target on the ground that put the whole city on screen: every corner of the
 * districts' boxes is projected and the camera backs off until all of them clear the
 * side margins and the toolbar.
 */
export function getOverview(
  boxes: CityBox[],
  camera: THREE.Camera,
  size: { width: number; height: number },
  /** Pixels kept clear at the top and bottom of the canvas (the toolbar, by default). */
  clear: { top: number; bottom: number } = { top: OVERLAY_TOP_PX, bottom: OVERLAY_BOTTOM_PX }
) {
  const fov = THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov ?? 50)
  const tanV = Math.tan(fov / 2)
  const tanH = tanV * (size.width / Math.max(1, size.height))
  const top = 1 - (2 * clear.top) / Math.max(1, size.height)
  const bottom = 1 - (2 * clear.bottom) / Math.max(1, size.height)

  const elevation = size.height > size.width ? TALL_ELEVATION : OVERVIEW_ELEVATION
  const toCamera = new THREE.Vector3(
    Math.sin(OVERVIEW_AZIMUTH) * Math.cos(elevation),
    Math.sin(elevation),
    Math.cos(OVERVIEW_AZIMUTH) * Math.cos(elevation)
  )
  const forward = toCamera.clone().negate()
  const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize()
  const up = new THREE.Vector3().crossVectors(right, forward)

  const corners: THREE.Vector3[] = []
  for (const box of boxes)
    for (const x of [box.minX, box.maxX]) for (const z of [box.minZ, box.maxZ]) for (const y of [0, box.height]) corners.push(new THREE.Vector3(x, y, z))

  const target = new THREE.Box3().setFromPoints(corners).getCenter(new THREE.Vector3())
  const rel = new THREE.Vector3()
  let distance = 30
  // Fit, re-centre the projected city below the toolbar, fit again
  for (let pass = 0; pass < 3; pass++) {
    distance = 30
    for (const corner of corners) {
      rel.subVectors(corner, target)
      const x = rel.dot(right), y = rel.dot(up), z = rel.dot(forward)
      distance = Math.max(distance, Math.abs(x) / (tanH * SIDE_MARGIN) - z, (y > 0 ? y / (tanV * top) : -y / (tanV * bottom)) - z)
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (const corner of corners) {
      rel.subVectors(corner, target)
      const depth = distance + rel.dot(forward)
      const nx = rel.dot(right) / (depth * tanH), ny = rel.dot(up) / (depth * tanV)
      minX = Math.min(minX, nx); maxX = Math.max(maxX, nx)
      minY = Math.min(minY, ny); maxY = Math.max(maxY, ny)
    }
    target.addScaledVector(right, ((minX + maxX) / 2) * distance * tanH)
    target.addScaledVector(up, ((minY + maxY) / 2 - (top - bottom) / 2) * distance * tanV)
  }

  // On the homepage the city fills the width, and its near shore may leave the frame
  if (IS_PREVIEW) distance *= 0.58
  const position = target.clone().addScaledVector(toCamera, distance)
  // Zooming goes towards the target, so it has to be the spot on the ground this view looks at, not one below it
  target.addScaledVector(toCamera, -target.y / toCamera.y)
  return { position, target }
}

/**
 * How far the camera may back off: comfortably around the city without drifting into the void,
 * and always past the overview. A small city with a tall tower is higher than it is wide.
 */
export function farthestView(spread: number, overview: number): number {
  return Math.max(45, spread * 1.65, overview * 1.4)
}

interface CameraControllerProps {
  snapshot: CitySnapshot
  cityBounds?: CityBounds
}

/** Turns the city of the homepage, only while it is on the visitor's screen. */
function Turntable() {
  const controls = useThree((s) => s.controls) as unknown as { autoRotate: boolean; autoRotateSpeed: number } | null
  const canvas = useThree((s) => s.gl.domElement)
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    if (!controls) return
    const observer = new IntersectionObserver(([entry]) => {
      controls.autoRotate = entry.isIntersecting
      invalidate()
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [controls, canvas, invalidate])
  // One turn takes 50 seconds on every screen, however often it draws
  useFrame((_, delta) => {
    if (controls) controls.autoRotateSpeed = 1.2 * Math.min(delta, 0.1) * 60
  })
  return null
}

/** Two fingers on a touch screen. The orbit controls know no twist, and jump when one finger moved before the other came. */
function TwoFingers({ onStart }: { onStart: () => void }) {
  const controls = useThree((s) => s.controls) as unknown as {
    domElement: HTMLElement
    target: THREE.Vector3
    enabled: boolean
    enableZoom: boolean
    rotateSpeed: number
    update: () => void
  } | null
  const camera = useThree((s) => s.camera)
  const invalidate = useThree((s) => s.invalidate)
  /** What the fingers asked for and the camera has not done yet. */
  const rest = useRef({ turn: 0, tilt: 0, zoom: 0 })
  const offset = useRef(new THREE.Vector3())
  const view = useRef(new THREE.Spherical())

  // Follows the fingers softly, and glides to a stop once they are up
  useFrame((_, delta) => {
    const { turn, tilt, zoom } = rest.current
    if (!controls || Math.abs(turn) + Math.abs(tilt) + Math.abs(zoom) < 0.0005) return
    const share = 1 - Math.exp(-Math.min(delta, 0.05) * 14)
    rest.current = { turn: turn * (1 - share), tilt: tilt * (1 - share), zoom: zoom * (1 - share) }

    const { target } = controls
    const v = view.current.setFromVector3(offset.current.subVectors(camera.position, target))
    v.theta += turn * share
    if (controls.enableZoom) v.radius *= Math.exp(zoom * share)
    if (v.radius < TOUCH_CLOSEST) {
      const onward = TOUCH_CLOSEST - v.radius
      target.x -= Math.sin(v.theta) * onward
      target.z -= Math.cos(v.theta) * onward
      v.radius = TOUCH_CLOSEST
    }
    const lowest = Math.acos(THREE.MathUtils.clamp((TOUCH_LOWEST - target.y) / v.radius, 0, 1))
    v.phi = THREE.MathUtils.clamp(v.phi + tilt * share, MIN_POLAR, Math.min(lowest, MAX_POLAR))
    camera.position.setFromSpherical(v).add(target)
    controls.update() // keeps the distance within its limits and looks at the target
    invalidate()
  })

  useEffect(() => {
    if (!controls) return
    const fingers = new Map<number, Finger>()
    let gesture: ReturnType<typeof twoFingers> | null = null
    const count = () => {
      gesture = fingers.size === 2 ? twoFingers([...fingers.values()]) : null
      if (gesture) {
        controls.enabled = false
        onStart()
      }
      // The controls did not see where a finger that stays down went, and would jump there
      if (fingers.size === 0) controls.enabled = true
    }
    // Asked each time: the controls move to another element once the canvas knows its container
    const onCity = (event: Event) => controls.domElement.contains(event.target as Node)
    const down = (event: PointerEvent) => {
      if (event.pointerType !== "touch" || !onCity(event)) return
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      count()
    }
    const move = (event: PointerEvent) => {
      if (!fingers.has(event.pointerId)) return
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY })
      if (!gesture) return
      const { twist, x, y, zoom } = gesture([...fingers.values()])
      const perPixel = (2 * Math.PI * controls.rotateSpeed) / controls.domElement.clientHeight
      rest.current.turn += twist - x * perPixel
      rest.current.tilt -= y * perPixel
      rest.current.zoom += Math.log(zoom)
      invalidate()
    }
    const up = (event: PointerEvent) => {
      if (fingers.delete(event.pointerId)) count()
    }
    // Safari would zoom the whole page
    const keepPage = (event: Event) => {
      if (onCity(event)) event.preventDefault()
    }
    // Before the orbit controls hear of the second finger
    window.addEventListener("pointerdown", down, true)
    window.addEventListener("gesturestart", keepPage, { passive: false })
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
    window.addEventListener("pointercancel", up)
    return () => {
      controls.enabled = true
      window.removeEventListener("pointerdown", down, true)
      window.removeEventListener("gesturestart", keepPage)
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      window.removeEventListener("pointercancel", up)
    }
  }, [controls, invalidate, onStart])
  return null
}

/**
 * On a phone, how far in front of a low and close camera drawing starts. Buildings nearer than that
 * would only stand in the way. The ground at the bottom of the screen always stays.
 */
function clearFront(camera: THREE.PerspectiveCamera, target: THREE.Vector3): number {
  const distance = camera.position.distanceTo(target)
  if (distance > 60) return 1
  const half = THREE.MathUtils.degToRad(camera.fov / 2)
  const down = Math.asin(THREE.MathUtils.clamp((camera.position.y - target.y) / distance, -1, 1)) + half
  const ground = down > 0 ? (camera.position.y * Math.cos(half)) / Math.sin(Math.min(down, Math.PI / 2)) : Infinity
  return Math.min(distance * 0.4, ground * 0.9)
}

export function CameraController({ snapshot, cityBounds }: CameraControllerProps) {
  const selectedFile = useCityStore((s) => s.selectedFile)
  const { camera, size, invalidate } = useThree()

  const onPhone = useMemo(() => window.matchMedia("(pointer: coarse)").matches, [])
  const controlsRef = useRef<React.ComponentRef<typeof OrbitControls>>(null)

  const flyState = useRef({
    active: false,
    t: 0,
    startPos: new THREE.Vector3(),
    endPos: new THREE.Vector3(),
    startTarget: new THREE.Vector3(),
    endTarget: new THREE.Vector3(),
  })

  /** The snapshot the camera was last fitted to; a new layout or project gets a fresh overview. */
  const fittedSnapshot = useRef<CitySnapshot | null>(null)

  // WASD / arrow key movement state
  const keysPressed = useRef(new Set<string>())
  /** World units per 60 Hz frame at ground level; scaled by elapsed time so every display pans at the same speed. */
  const PAN_SPEED = 0.8

  // PERF: Reusable vectors for per-frame panning, avoids heap allocation every frame
  const _forward = useRef(new THREE.Vector3())
  const _right = useRef(new THREE.Vector3())
  const _move = useRef(new THREE.Vector3())

  const getControlsTarget = useCallback(() => {
    if (controlsRef.current) {
      return (controlsRef.current as unknown as { target: THREE.Vector3 }).target
    }
    return new THREE.Vector3()
  }, [])

  const currentBounds = cityBounds ?? getCityBounds(snapshot.files)
  const maxHeight = useMemo(
    () => snapshot.files.reduce((max, file) => Math.max(max, getBuildingHeight(file)), 0),
    [snapshot.files]
  )
  const cityBoxes = useMemo(() => getCityBoxes(snapshot, currentBounds), [snapshot, currentBounds])
  const cityBoxesRef = useRef(cityBoxes)
  cityBoxesRef.current = cityBoxes
  const sizeRef = useRef(size)
  sizeRef.current = size

  // Fit the whole city on first load (a jump), and fly to the new overview when the layout or project changes
  useEffect(() => {
    if (fittedSnapshot.current === snapshot || !currentBounds.hasFiles) return
    const first = fittedSnapshot.current === null
    fittedSnapshot.current = snapshot

    const view = getOverview(cityBoxes, camera, sizeRef.current)
    if (first) {
      camera.position.copy(view.position)
      camera.lookAt(view.target)
      getControlsTarget().copy(view.target)
      invalidate()
      return
    }
    const fly = flyState.current
    fly.active = true
    fly.t = 0
    fly.startPos.copy(camera.position)
    fly.endPos.copy(view.position)
    fly.startTarget.copy(getControlsTarget())
    fly.endTarget.copy(view.target)
    invalidate()
  }, [camera, currentBounds, cityBoxes, getControlsTarget, invalidate, snapshot])

  // While nobody has moved the camera, the whole city stays in view when a panel opens beside it
  const overview = useRef({ position: new THREE.Vector3(), size })
  useEffect(() => {
    const last = overview.current
    const view = getOverview(cityBoxes, camera, size)
    const untouched = last.size !== size && !flyState.current.active && camera.position.distanceTo(last.position) < 0.01 * view.position.distanceTo(view.target)
    last.position.copy(view.position)
    last.size = size
    if (!untouched) return
    camera.position.copy(view.position)
    camera.lookAt(view.target)
    getControlsTarget().copy(view.target)
    invalidate()
  }, [camera, cityBoxes, size, getControlsTarget, invalidate])

  // Fly-to when a building is selected
  useEffect(() => {
    if (!selectedFile) return
    const file = snapshot.files.find((f) => f.path === selectedFile)
    if (!file) return

    const height = getBuildingHeight(file)
    const targetPoint = new THREE.Vector3(file.position.x, height * 0.45, file.position.z)

    const controlsTarget = getControlsTarget()
    const currentDist = camera.position.distanceTo(controlsTarget)
    // Close enough to read the facade, far enough that a tall tower's roof and name tag stay on screen
    const newDist = Math.max(12, Math.min(currentDist * 0.45, 40), height * 1.7 + 6)

    const direction = camera.position.clone().sub(controlsTarget).normalize()
    const newCamPos = targetPoint.clone().add(direction.multiplyScalar(newDist))
    newCamPos.y = Math.max(newCamPos.y, height + 8)

    const fly = flyState.current
    fly.active = true
    fly.t = 0
    fly.startPos.copy(camera.position)
    fly.endPos.copy(newCamPos)
    fly.startTarget.copy(controlsTarget)
    fly.endTarget.copy(targetPoint)
    invalidate()
  }, [selectedFile, snapshot.files, camera, getControlsTarget, invalidate])

  // Stable references: read from refs inside listeners to avoid churn
  const cameraRef = useRef(camera)
  cameraRef.current = camera
  const getControlsTargetRef = useRef(getControlsTarget)
  getControlsTargetRef.current = getControlsTarget
  const cityBoundsRef = useRef(currentBounds)
  cityBoundsRef.current = currentBounds
  const invalidateRef = useRef(invalidate)
  invalidateRef.current = invalidate

  // "R" key resets camera, WASD/arrows for panning, registered once
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // Typing in a search field, code editor, or navigating the file tree must not steer the camera
      if (
        e.defaultPrevented ||
        useCityStore.getState().viewDimension !== "3d" ||
        isTypingTarget(e) ||
        (e.target instanceof Element && e.target.closest('[role="tree"]'))
      ) {
        return
      }

      const moveKeys = ["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"]
      if (moveKeys.includes(e.key.toLowerCase())) {
        e.preventDefault()
        keysPressed.current.add(e.key.toLowerCase())
        invalidateRef.current()
        return
      }

      if (e.key === "r" || e.key === "R") {
        const bounds = cityBoundsRef.current
        if (!bounds.hasFiles) return

        const view = getOverview(cityBoxesRef.current, cameraRef.current, sizeRef.current)
        const fly = flyState.current
        fly.active = true
        fly.t = 0
        fly.startPos.copy(cameraRef.current.position)
        fly.endPos.copy(view.position)
        fly.startTarget.copy(getControlsTargetRef.current())
        fly.endTarget.copy(view.target)
        invalidateRef.current()
      }
    }

    function handleKeyUp(e: KeyboardEvent) {
      keysPressed.current.delete(e.key.toLowerCase())
    }

    // A key released while the window is unfocused never sends keyup; drop it so the camera stops
    const releaseAll = () => keysPressed.current.clear()

    window.addEventListener("keydown", handleKeyDown)
    window.addEventListener("keyup", handleKeyUp)
    window.addEventListener("blur", releaseAll)
    return () => {
      window.removeEventListener("keydown", handleKeyDown)
      window.removeEventListener("keyup", handleKeyUp)
      window.removeEventListener("blur", releaseAll)
    }
  }, []) // Empty deps: listeners registered once, read from refs

  // Per-frame: depth range, fly animation + WASD panning
  useFrame((_, delta) => {
    // Nothing stands between the camera and the tallest roof. Starting the depth range there
    // keeps the ground of a huge city from flickering when it is seen from far away.
    const near = Math.max(1, (camera.position.y - maxHeight * SKYLINE_HEADROOM) * 0.5, onPhone ? clearFront(camera as THREE.PerspectiveCamera, getControlsTarget()) : 0)
    if (Math.abs(near - camera.near) > camera.near * 0.1) {
      camera.near = near
      camera.updateProjectionMatrix()
    }

    const fly = flyState.current

    if (fly.active) {
      // Time-based, so the flight takes the same ~0.4 s on a 60 Hz and a 120 Hz display
      fly.t = Math.min(fly.t + Math.min(delta, 0.05) * 2.4, 1)
      const ease = 1 - Math.pow(1 - fly.t, 4)

      camera.position.lerpVectors(fly.startPos, fly.endPos, ease)

      const arcHeight = Math.sin(fly.t * Math.PI) * Math.min(
        15,
        fly.startPos.distanceTo(fly.endPos) * 0.12
      )
      camera.position.y += arcHeight

      const target = getControlsTarget()
      target.lerpVectors(fly.startTarget, fly.endTarget, ease)

      if (fly.t >= 1) fly.active = false
      invalidate()
    }

    // WASD / Arrow key panning: uses reusable vectors to avoid allocation
    if (keysPressed.current.size > 0 && !fly.active) {
      const target = getControlsTarget()
      const forward = _forward.current
      camera.getWorldDirection(forward)
      forward.y = 0
      forward.normalize()

      const right = _right.current
      right.set(0, 1, 0)
      right.crossVectors(forward, right).normalize()

      const move = _move.current
      move.set(0, 0, 0)
      const speedScale = PAN_SPEED * Math.min(delta, 0.1) * 60 * (camera.position.y * 0.05 + 0.5)

      if (keysPressed.current.has("w") || keysPressed.current.has("arrowup")) {
        move.addScaledVector(forward, speedScale)
      }
      if (keysPressed.current.has("s") || keysPressed.current.has("arrowdown")) {
        move.addScaledVector(forward, -speedScale)
      }
      if (keysPressed.current.has("a") || keysPressed.current.has("arrowleft")) {
        move.addScaledVector(right, -speedScale)
      }
      if (keysPressed.current.has("d") || keysPressed.current.has("arrowright")) {
        move.addScaledVector(right, speedScale)
      }

      camera.position.add(move)
      target.add(move)
      invalidate()
    }
  })

  const stopFlight = useCallback(() => {
    flyState.current.active = false
  }, [])

  const maxDist = useMemo(() => {
    const { position, target } = getOverview(cityBoxes, camera, size)
    return farthestView(currentBounds.spread, position.distanceTo(target))
  }, [cityBoxes, camera, size, currentBounds.spread])

  return (
    <>
    {IS_PREVIEW && <Turntable />}
    <TwoFingers onStart={stopFlight} />
    <OrbitControls
      ref={controlsRef}
      minDistance={2}
      maxDistance={maxDist}
      enableDamping
      dampingFactor={0.08}
      maxPolarAngle={MAX_POLAR}
      minPolarAngle={MIN_POLAR}
      makeDefault
      mouseButtons={{
        LEFT: IS_PREVIEW ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.ROTATE,
      }}
      touches={{
        ONE: THREE.TOUCH.PAN,
        TWO: THREE.TOUCH.DOLLY_ROTATE,
      }}
      panSpeed={1.2}
      rotateSpeed={0.6}
      zoomSpeed={1.0}
      screenSpacePanning={false}
      enableZoom={!IS_PREVIEW} // the wheel scrolls the homepage
      enablePan={!IS_PREVIEW}
    />
    </>
  )
}
