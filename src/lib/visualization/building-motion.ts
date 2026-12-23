import * as THREE from "three"
import type { FileData } from "@/lib/types/city"
import { getCityBounds } from "./city-bounds"

/**
 * How buildings come into place. A new one rises out of the ground, one that stood somewhere else
 * before (the city was laid out anew) flies over in an arc, one that keeps its place stands still.
 *
 * The graphics card does the moving. A building has one small record, `aMove`: where it came from,
 * seen from where it stands now (x and z), and when it starts. All that changes from frame to frame
 * is the time, so 80,000 buildings move as easily as 80.
 */

const RISE_SECONDS = 0.95
const FLIGHT_SECONDS = 1.2
/** A start this long ago: the building stands. */
const STANDING = -1e6
/** Drawing a frame may take longer than this, but the animation never moves on by more. */
const MAX_STEP = 1 / 20

const HEAD = /* glsl */ `
attribute vec3 aMove;
uniform float uCcNow;

/** What separates a building from its place, in its own space. w: how much of its height stands. */
vec4 ccMotion(mat4 place, out float fresh) {
  float age = uCcNow - aMove.z;
  float far = length(aMove.xy);
  if (far == 0.0) {
    float t = clamp(age / ${RISE_SECONDS.toFixed(2)}, 0.0, 1.0);
    float back = t - 1.0;
    fresh = age < 0.0 ? 0.0 : 1.0 - smoothstep(0.25, 1.0, t);
    // A little higher than it is, then back
    return vec4(0.0, 0.0, 0.0, 1.0 + back * back * (1.9 * back + 0.9));
  }
  float t = clamp(age / ${FLIGHT_SECONDS.toFixed(2)}, 0.0, 1.0);
  float gone = t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  float high = 4.0 * gone * (1.0 - gone);
  fresh = high * 0.7;
  vec3 left = vec3(aMove.x * (1.0 - gone), high * min(1.0 + far * 0.2, 16.0), aMove.y * (1.0 - gone));
  vec3 size = max(vec3(dot(place[0], place[0]), dot(place[1], place[1]), dot(place[2], place[2])), 1e-6);
  return vec4(dot(left, place[0].xyz) / size.x, dot(left, place[1].xyz) / size.y, dot(left, place[2].xyz) / size.z, 1.0);
}`

const RISE = /* glsl */ `
float ccFresh = 0.0;
vec4 ccWay = vec4(0.0, 0.0, 0.0, 1.0);
#ifdef USE_INSTANCING
  ccWay = ccMotion(instanceMatrix, ccFresh);
  transformed.y = (transformed.y + 0.5) * ccWay.w - 0.5;
  transformed.xz *= min(1.0, ccWay.w * 6.0);
#endif`

export interface MotionClock {
  value: number
}

interface VertexShader {
  uniforms: Record<string, unknown>
  vertexShader: string
}

/**
 * Makes a shader move its buildings. `facade` runs between the rise and the flight, so it sees how
 * high the walls stand and its windows keep their size. `ccFresh` tells it how new the building is.
 */
export function addMotion(shader: VertexShader, clock: MotionClock, facade = "") {
  shader.uniforms.uCcNow = clock
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", `#include <common>\n${HEAD}`)
    .replace("#include <begin_vertex>", `#include <begin_vertex>\n${RISE}\n${facade}\ntransformed += ccWay.xyz;`)
}

/** For the shadow map, so that a shadow moves with its building. */
export function createBuildingDepthMaterial(clock: MotionClock): THREE.MeshDepthMaterial {
  const material = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
  material.onBeforeCompile = (shader) => addMotion(shader, clock)
  material.customProgramCacheKey = () => "codecity-building-motion-depth-v1"
  return material
}

/** The record of up to `count` buildings, all of them standing. */
export function createMoveAttribute(count: number): THREE.InstancedBufferAttribute {
  const records = new Float32Array(count * 3)
  for (let i = 2; i < records.length; i += 3) records[i] = STANDING
  return new THREE.InstancedBufferAttribute(records, 3)
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

type Placed = Pick<FileData, "position">

/** The clock of the buildings of one city, and what they have to do. */
export class BuildingMotion {
  /** Read by the shaders. It runs only while something moves. */
  readonly clock: MotionClock = { value: 0 }
  private end = 0

  constructor(private readonly still = prefersReducedMotion()) {}

  get moving(): boolean {
    return this.clock.value < this.end
  }

  advance(delta: number) {
    this.clock.value += Math.min(delta, MAX_STEP)
  }

  /** Brings a building to its place, `delay` seconds from now. Without `from` it is a new one. */
  place(moves: THREE.BufferAttribute, slot: number, { position }: Placed, from: Placed | undefined, delay: number) {
    const dx = from ? from.position.x - position.x : 0
    const dz = from ? from.position.z - position.z : 0
    const flies = Math.abs(dx) + Math.abs(dz) > 0.01
    moves.needsUpdate = true
    if (this.still || (from && !flies)) {
      moves.setXYZ(slot, 0, 0, STANDING)
      return
    }
    const start = this.clock.value + delay
    moves.setXYZ(slot, flies ? dx : 0, flies ? dz : 0, start)
    this.end = Math.max(this.end, start + (flies ? FLIGHT_SECONDS : RISE_SECONDS))
  }
}

/** The islands come up first (rising-group.tsx). */
const GROUND_SECONDS = 0.4

/**
 * How long a building waits, by its index and its number in the part of the city being placed. A whole
 * city goes in a wave from its middle to its edge. The part of a large one that was just loaded follows
 * its own order. No two neighbours start together. `standing` buildings fly off without waiting for the
 * ground.
 */
export function startDelays(files: Placed[], whole: boolean, standing = false): (index: number, order: number) => number {
  const scatter = (index: number) => ((index * 0.618) % 1) * 0.14
  if (!whole) return (index, order) => Math.min(order / 800, 1) * 0.35 + scatter(index)
  const { centerX, centerZ, minX, minZ } = getCityBounds(files)
  const reach = Math.max(Math.hypot(centerX - minX, centerZ - minZ), 1)
  const spread = Math.min(1, 0.3 + files.length * 0.001)
  const lead = standing ? 0.05 : GROUND_SECONDS
  return (index) => {
    const { x, z } = files[index].position
    return lead + Math.min(1, Math.hypot(x - centerX, z - centerZ) / reach) * spread + scatter(index)
  }
}
