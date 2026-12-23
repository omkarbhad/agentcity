import * as THREE from "three"
import type { MascotPose } from "./mascot-pose"
import type { Mascot } from "./mascots"

/*
 * The look of the faces follows visi (github.com/joshkim456/visi, MIT, see
 * THIRD_PARTY_NOTICES.md): no lamp shines on them, their colours glow and never sit
 * still. The way the colours drift is taken from its shader. The eyes are ours: dark
 * with a glint, because white ones look eerie.
 */

const MAX_STROKES = 5
const RAMP_WIDTH = 32

const VERTEX = /* glsl */ `
attribute vec2 tone;
varying vec3 vPlace;
varying vec3 vNormal;
varying vec2 vTone;
varying float vFront;
void main() {
  vPlace = position;
  vNormal = normalMatrix * normal;
  vTone = tone;
  vFront = normal.z;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const FRAGMENT = /* glsl */ `
uniform sampler2D uRamp;
uniform float uLayers;
uniform float uFlow;
uniform vec4 uEye;       // the right eye: its place, half its width and half its height
uniform vec3 uInk;
uniform float uLit;      // 1 when the eyes glow on a dark face
uniform vec4 uStrokes[${MAX_STROKES}];
uniform int uStrokeCount;
uniform vec2 uLook;
uniform float uOpen;
uniform float uHappy;
uniform vec2 uSmile;     // its height on the face and how far round it runs; 0 is none
varying vec3 vPlace;
varying vec3 vNormal;
varying vec2 vTone;
varying float vFront;

float stroke(vec2 p, vec2 a, vec2 b) {
  vec2 along = b - a;
  return length(p - a - along * clamp(dot(p - a, along) / dot(along, along), 0.0, 1.0));
}

// An arc with round ends that hangs open to the top.
float arc(vec2 p, float radius, float turn) {
  p.x = abs(p.x);
  vec2 end = vec2(sin(turn), -cos(turn));
  return -end.y * p.x > -end.x * p.y ? length(p - end * radius) : abs(length(p) - radius);
}

float roundEye(vec2 p) {
  vec2 size = vec2(uEye.z, max(uEye.w * uOpen, 0.22));
  float radius = min(size.x, size.y);
  vec2 q = abs(p) - size + radius;
  float open = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
  float happy = arc(vec2(p.x, -p.y - 0.4 * uEye.z), uEye.z * 1.15, 1.15) - 0.32;
  return mix(open, happy, uHappy);
}

void main() {
  vec3 normal = normalize(vNormal);
  float rim = 1.0 - clamp(normal.z, 0.0, 1.0);
  vec2 p = vPlace.xy;
  float slide = 0.05 * (sin(0.3 * p.x - 3.0 * uFlow + 0.18 * p.y) + sin(0.3 * p.y - 2.6 * uFlow + 0.15 * p.x));
  // The light sits at the upper left: what turns away from it goes deeper, all round the edge.
  float turned = dot(normal.xy, vec2(0.45, -0.75)) * rim;
  vec3 color = texture2D(uRamp, vec2(clamp(vTone.x + slide + 0.34 * turned, 0.0, 1.0), (vTone.y + 0.5) / uLayers)).rgb;
  color = mix(color, vec3(1.0), 0.3 * rim * rim * smoothstep(0.1, 0.9, normal.y));
  color *= 1.0 - 0.1 * smoothstep(0.4, 1.0, -normal.y);

  if (vFront > 0.15) {
    vec2 on = p - uLook;
    float ink = 1e3;
    float glint = 1e3;
    if (uStrokeCount > 0) {
      vec2 at = vec2(on.x, uEye.y + (on.y - uEye.y) / max(uOpen, 0.12));
      for (int i = 0; i < ${MAX_STROKES}; i++) {
        if (i < uStrokeCount) ink = min(ink, stroke(at, uStrokes[i].xy, uStrokes[i].zw) - 0.62);
      }
      ink *= mix(0.4, 1.0, uOpen);
    } else {
      vec2 at = vec2(abs(on.x) - uEye.x, on.y - uEye.y);
      ink = roundEye(at);
      vec2 shine = vec2(on.x - sign(on.x) * uEye.x, on.y - uEye.y) - uEye.zw * vec2(0.26, 0.46);
      glint = length(shine) - 0.36 * uEye.z;
    }
    if (uSmile.y > 0.0) ink = min(ink, arc(on - vec2(0.0, uSmile.x + 0.95), 0.95, uSmile.y) - 0.2);
    float soft = max(fwidth(p.x) + fwidth(p.y), 1e-4) * 0.7;
    color = mix(color, uInk, uLit * 0.45 * exp(-max(ink, 0.0) / 0.55));
    color = mix(color, uInk, 1.0 - smoothstep(-soft, soft, ink));
    float awake = (1.0 - uLit) * (1.0 - uHappy) * smoothstep(0.3, 0.7, uOpen);
    color = mix(color, vec3(1.0), awake * (1.0 - smoothstep(-soft, soft, glint)));
  }
  gl_FragColor = sRGBTransferEOTF(vec4(color, 1.0));
  #include <colorspace_fragment>
}
`

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))

/** One row of colours per layer. */
function rampTexture(layers: Mascot["layers"]): THREE.DataTexture {
  const pixels = layers.flatMap(({ colors }) => {
    const stops = colors.map(rgb)
    return Array.from({ length: RAMP_WIDTH }, (_, i) => {
      const at = (i / (RAMP_WIDTH - 1)) * (stops.length - 1)
      const from = Math.min(Math.floor(at), stops.length - 2)
      return [...stops[from].map((value, k) => Math.round(value + (stops[from + 1][k] - value) * (at - from))), 255]
    }).flat()
  })
  const texture = new THREE.DataTexture(Uint8Array.from(pixels), RAMP_WIDTH, layers.length)
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

/** What a face is painted with. `dispose` it together with its colours: `material.uniforms.uRamp.value`. */
export function mascotMaterial({ layers, eyes }: Mascot): THREE.ShaderMaterial {
  const strokes = Array.from({ length: MAX_STROKES }, (_, i) => new THREE.Vector4(...(eyes.strokes?.[i] ?? [0, 0, 0, 0])))
  const ink = rgb(eyes.color).map((value) => value / 255)
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    toneMapped: false,
    uniforms: {
      uRamp: { value: rampTexture(layers) },
      uLayers: { value: layers.length },
      uFlow: { value: 0 },
      uEye: { value: new THREE.Vector4(eyes.x, eyes.y, eyes.width / 2, eyes.height / 2) },
      uInk: { value: new THREE.Vector3(...ink) },
      uLit: { value: ink[1] > 0.5 ? 1 : 0 },
      uStrokes: { value: strokes },
      uStrokeCount: { value: eyes.strokes?.length ?? 0 },
      uLook: { value: new THREE.Vector2() },
      uOpen: { value: 1 },
      uHappy: { value: 0 },
      uSmile: { value: new THREE.Vector2(eyes.smile ?? 0, 0) },
    },
  })
}

/** Gives a face its expression. */
export function paintPose(material: THREE.ShaderMaterial, { eyes }: Mascot, pose: MascotPose, t: number) {
  const { uFlow, uLook, uOpen, uHappy, uSmile } = material.uniforms
  uFlow.value = t * 0.3
  uLook.value.set(pose.lookX, pose.lookY)
  uOpen.value = pose.open
  uHappy.value = pose.happy
  uSmile.value.y = eyes.smile === undefined ? 0 : pose.smile * 0.85
}
