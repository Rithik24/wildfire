// GLSL shared by every effect pass.

/** Reconstructs the ground under a pixel from MapLibre's terrain depth texture (or the flat z = 0 map). */
export const COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uDepth;
uniform vec2 uDepthSize;
uniform vec2 uDepthAB;   // ndc z = A + B / w
uniform float uTerrain;  // 1 when the depth texture is valid
uniform vec3 uCam;       // camera, local metres
uniform vec3 uRay0, uRayX, uRayY; // view ray per unit of clip w, affine in ndc
uniform vec2 uRes;       // target size in pixels
uniform float uPx;       // metres covered by one CSS pixel at clip w = 1
uniform float uMpw;      // metres per unit of clip w
uniform float uTime;     // animation clock, s
uniform float uNight;    // 0 day .. 1 night
uniform sampler2D uNoise;
#define SKY 1.0e9

float unpackDepth(vec4 c) { return dot(c, vec4(1.0 / 16777216.0, 1.0 / 65536.0, 1.0 / 256.0, 1.0)); }
float wOf(float z) { return uDepthAB.y / (z - uDepthAB.x); }
vec3 rayAt(vec2 ndc) { return uRay0 + uRayX * ndc.x + uRayY * ndc.y; }

/** View depth (clip w) of the ground under a screen position; SKY where there is none. */
float groundW(vec2 uv, vec3 ray) {
  if (uTerrain < 0.5) return ray.z < -1.0e-7 ? -uCam.z / ray.z : SKY;
  vec2 p = uv * uDepthSize - 0.5;
  ivec2 i = ivec2(floor(p));
  vec2 f = p - vec2(i);
  ivec2 hi = ivec2(uDepthSize) - 1;
  float a = unpackDepth(texelFetch(uDepth, clamp(i, ivec2(0), hi), 0));
  float b = unpackDepth(texelFetch(uDepth, clamp(i + ivec2(1, 0), ivec2(0), hi), 0));
  float c = unpackDepth(texelFetch(uDepth, clamp(i + ivec2(0, 1), ivec2(0), hi), 0));
  float d = unpackDepth(texelFetch(uDepth, clamp(i + ivec2(1, 1), ivec2(0), hi), 0));
  float n = f.x < 0.5 ? (f.y < 0.5 ? a : c) : (f.y < 0.5 ? b : d);
  if (n <= 0.0) return SKY;
  float mn = min(min(a, b), min(c, d));
  float mx = max(max(a, b), max(c, d));
  float w = wOf(n);
  if (mn > 0.0 && wOf(mx) - wOf(mn) < 0.06 * w) w = wOf(mix(mix(a, b, f.x), mix(c, d, f.x), f.y));
  return w;
}
`;

/** Filmic-ish heat ramp: deep red -> orange -> yellow-white, x in 0..~3. */
export const HEAT = /* glsl */ `
vec3 heat(float x) {
  x = max(x, 0.0);
  return vec3(1.10 * x, 0.21 * x + 0.15 * x * x, 0.02 * x + 0.022 * x * x * x);
}
vec3 tone(vec3 e) { return 1.0 - exp(-e); }
`;

export const FULLSCREEN_VS = /* glsl */ `
precision highp float;
in vec3 position;
uniform vec3 uRay0, uRayX, uRayY;
out vec2 vUv;
out vec3 vRay;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  vRay = uRay0 + uRayX * position.x + uRayY * position.y;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;
