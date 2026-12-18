import { Euler, Vector3 } from "three"

/**
 * Cone orientation for the harbor lighthouse searchlight. `ConeGeometry` puts
 * the apex at +Y and the open base at -Y; rotating -90° about X brings the
 * apex to -Z (the lantern) and flares the base toward +Z (the sea). The old
 * sign (+90°) flipped that: apex at sea, base at the lantern.
 */
export const LIGHTHOUSE_BEAM_ROTATION: readonly [number, number, number] = [-Math.PI / 2, 0, 0]

/** Mesh `position` z in `HarborLighthouses` (island-ground.tsx). */
export const LIGHTHOUSE_BEAM_OFFSET_Z = 3.4

/** Cone height in `HarborLighthouses` (`coneGeometry` args). */
export const LIGHTHOUSE_BEAM_LENGTH = 6.6

/**
 * World-space z of the beam's apex (cone tip, local +Y) and base center
 * (local -Y) for a given mesh rotation, including the mesh offset. Pure math
 * — no WebGL context needed.
 */
export function beamEndpointsZ(
  rotation: readonly [number, number, number]
): { apexZ: number; baseZ: number } {
  const euler = new Euler(rotation[0], rotation[1], rotation[2])
  const half = LIGHTHOUSE_BEAM_LENGTH / 2
  const apexZ = new Vector3(0, half, 0).applyEuler(euler).z + LIGHTHOUSE_BEAM_OFFSET_Z
  const baseZ = new Vector3(0, -half, 0).applyEuler(euler).z + LIGHTHOUSE_BEAM_OFFSET_Z
  return { apexZ, baseZ }
}
