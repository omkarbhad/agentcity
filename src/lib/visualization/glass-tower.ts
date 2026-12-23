import * as THREE from "three"

/*
 * The case of light around a building that is being worked on: glass with glowing
 * edges in all colours of the rainbow. A bright line climbs it, floor by floor.
 */

const VERTEX = /* glsl */ `
attribute float glow;
varying vec3 vPlace;    // from the middle of the ground floor, in city units
varying vec3 vSize;
varying vec3 vFacing;
varying vec3 vView;
varying float vSeed;
varying float vGlow;

void main() {
  vSize = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  vPlace = position * vSize;
  vFacing = normal;
  vec4 at = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vView = cameraPosition - at.xyz;
  vSeed = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.61;
  vGlow = glow;
  gl_Position = projectionMatrix * viewMatrix * at;
}
`

const FRAGMENT = /* glsl */ `
uniform float uTime;
varying vec3 vPlace;
varying vec3 vSize;
varying vec3 vFacing;
varying vec3 vView;
varying float vSeed;
varying float vGlow;

vec3 rainbow(float at) {
  return 0.5 + 0.5 * cos(6.2832 * (at + vec3(0.0, 0.33, 0.67)));
}

void main() {
  vec3 pixel = max(fwidth(vPlace), 1e-4);
  // How far it is to the edges of this pane; the way it faces does not count.
  vec3 edges = vec3(vSize.x * 0.5 - abs(vPlace.x), min(vPlace.y, vSize.y - vPlace.y), vSize.z * 0.5 - abs(vPlace.z)) + abs(vFacing) * 1e3;
  vec3 line = 1.0 - smoothstep(pixel * 0.6, pixel * 1.6 + 0.05, edges);
  float edge = max(max(line.x, line.y), line.z);
  float near = min(min(edges.x, edges.y), edges.z);

  float facing = abs(dot(normalize(vView), vFacing));
  float shine = pow(1.0 - facing, 2.0);
  float climb = fract(uTime * 0.22 + vSeed) * 1.35 - 0.15;
  float up = vPlace.y / vSize.y - climb;
  float scan = exp(-up * up * 260.0) + 0.35 * exp(-max(-up, 0.0) * 7.0) * step(up, 0.0);

  vec3 color = rainbow(vPlace.y * 0.08 + (vPlace.x + vPlace.z) * 0.09 + shine * 0.35 + vSeed - uTime * 0.13);
  color = mix(color, vec3(1.0), 0.05 + 0.5 * edge);
  float breath = 0.85 + 0.15 * sin(uTime * 2.4 + vSeed * 6.0);
  float light = (0.12 + 0.25 * shine + 0.45 * exp(-near / 0.3) + 0.9 * edge + 0.4 * scan) * breath * vGlow;
  // More light than cover, so the building shows through the glass.
  gl_FragColor = vec4(color * light, min(1.0, light) * 0.35);
  #include <colorspace_fragment>
}
`

export function glassMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: { uTime: { value: 0 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  })
}
