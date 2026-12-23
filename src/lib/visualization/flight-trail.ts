import * as THREE from "three"
import type { FlightTrail } from "./agent-motion"

/*
 * The light an agent leaves behind on its way to the next file: a ribbon along the
 * flight, thin and faint where it began and bright behind the agent.
 */

const STEPS = 40

const VERTEX = /* glsl */ `
uniform vec3 uFrom;
uniform vec3 uTo;
uniform float uLift;
uniform vec2 uSpan;   // the part of the flight that glows
uniform float uWidth;
varying vec2 vPlace;

vec3 flight(float part) {
  vec3 at = mix(uFrom, uTo, part);
  at.y += sin(part * PI) * uLift;
  return (viewMatrix * vec4(at, 1.0)).xyz;
}

void main() {
  float part = mix(uSpan.x, uSpan.y, position.x);
  vec3 at = flight(part);
  vec3 across = normalize(cross(flight(part + 0.01) - flight(part - 0.01), at));
  vPlace = position.xy;
  gl_Position = projectionMatrix * vec4(at + across * position.y * uWidth * (0.35 + 0.65 * position.x), 1.0);
}
`

const FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uGlow;
varying vec2 vPlace;

void main() {
  float off = abs(vPlace.y);
  float core = 1.0 - smoothstep(0.08, 0.34, off);
  float light = (core + pow(1.0 - off, 1.8) * 0.9) * pow(vPlace.x, 1.3) * uGlow;
  // Half of it adds light and half of it covers, so it also shows on a bright map.
  gl_FragColor = vec4(mix(uColor, vec3(1.0), core * 0.5) * light, min(1.0, light) * 0.5);
  #include <colorspace_fragment>
}
`

/** A flat ribbon: `x` runs along it, 0 to 1, and `y` across it, -1 to 1. */
function ribbon(): THREE.BufferGeometry {
  const geometry = new THREE.PlaneGeometry(1, 2, STEPS, 1)
  return geometry.translate(0.5, 0, 0)
}

export const TRAIL_RIBBON = ribbon()

export function trailMaterial(color: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: `#define PI ${Math.PI}\n${VERTEX}`,
    fragmentShader: FRAGMENT,
    uniforms: {
      uFrom: { value: new THREE.Vector3() },
      uTo: { value: new THREE.Vector3() },
      uLift: { value: 0 },
      uSpan: { value: new THREE.Vector2() },
      uWidth: { value: 1 },
      uGlow: { value: 0 },
      uColor: { value: new THREE.Color(color) },
    },
    side: THREE.DoubleSide,
    depthWrite: false,
    transparent: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  })
}

const PATH_STEPS = 18

/** The same ribbon as an SVG path, for the flat views. `at` gives a place on the flight. */
export function trailPath(at: (part: number) => { x: number; y: number }, { tail, head }: FlightTrail, width: number): string {
  const left: string[] = []
  const right: string[] = []
  for (let i = 0; i <= PATH_STEPS; i++) {
    const part = tail + ((head - tail) * i) / PATH_STEPS
    const [here, before, after] = [at(part), at(part - 0.01), at(part + 0.01)]
    const [dx, dy] = [after.x - before.x, after.y - before.y]
    const reach = (width * i) / PATH_STEPS / 2 / (Math.hypot(dx, dy) || 1)
    left.push(`${(here.x - dy * reach).toFixed(1)} ${(here.y + dx * reach).toFixed(1)}`)
    right.unshift(`${(here.x + dy * reach).toFixed(1)} ${(here.y - dx * reach).toFixed(1)}`)
  }
  return `M${[...left, ...right].join("L")}Z`
}
