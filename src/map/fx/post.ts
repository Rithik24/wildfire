// Offscreen targets: smoke at reduced resolution, and a glow pyramid for everything that emits
// light (dual-filter bloom, no threshold: only emitters are drawn into it).

import * as THREE from "three";
import { ADD, OVER, mesh, pass, quad, type FxContext } from "./context";

const VS = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const HEAD = /* glsl */ `precision highp float; precision highp sampler2D; in vec2 vUv; out vec4 outColor; uniform sampler2D uTex; uniform vec2 uTexel;`;

const DOWN = /* glsl */ `${HEAD}
void main() {
  vec3 c = texture(uTex, vUv).rgb * 4.0;
  c += texture(uTex, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture(uTex, vUv + uTexel * vec2(1.0, -1.0)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture(uTex, vUv + uTexel * vec2(1.0, 1.0)).rgb;
  outColor = vec4(min(c / 8.0, vec3(12.0)), 1.0);
}`;
const UP = /* glsl */ `${HEAD}
uniform float uK;
void main() {
  vec3 c = vec3(0.0);
  c += texture(uTex, vUv + uTexel * vec2(-1.0, 0.0)).rgb + texture(uTex, vUv + uTexel * vec2(1.0, 0.0)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(0.0, -1.0)).rgb + texture(uTex, vUv + uTexel * vec2(0.0, 1.0)).rgb;
  c += (texture(uTex, vUv + uTexel * vec2(-0.5, -0.5)).rgb + texture(uTex, vUv + uTexel * vec2(0.5, -0.5)).rgb) * 2.0;
  c += (texture(uTex, vUv + uTexel * vec2(-0.5, 0.5)).rgb + texture(uTex, vUv + uTexel * vec2(0.5, 0.5)).rgb) * 2.0;
  outColor = vec4(c / 12.0 * uK, 1.0);
}`;
const GLOW = /* glsl */ `${HEAD}
uniform float uK;
void main() {
  vec3 c = texture(uTex, vUv).rgb * uK;
  c = 1.0 - exp(-c);
  // half a grey level of noise hides banding in the long gradients
  c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0 * step(0.002, c.r);
  outColor = vec4(max(c, 0.0), 1.0);
}`;
const COPY = /* glsl */ `${HEAD}
void main() {
  vec4 c = texture(uTex, vUv) * 4.0;
  c += texture(uTex, vUv + uTexel * vec2(1.0, 0.0)) + texture(uTex, vUv - uTexel * vec2(1.0, 0.0));
  c += texture(uTex, vUv + uTexel * vec2(0.0, 1.0)) + texture(uTex, vUv - uTexel * vec2(0.0, 1.0));
  c /= 8.0;
  if (c.a < 0.002) discard;
  outColor = c;
}`;

const LEVELS = 5;

export class Post {
  readonly smoke: THREE.WebGLRenderTarget;
  readonly glow: THREE.WebGLRenderTarget;
  private chain: THREE.WebGLRenderTarget[] = [];
  private tex = { value: null as THREE.Texture | null };
  private texel = { value: new THREE.Vector2() };
  private k = { value: 1 };
  private camera = new THREE.Camera();
  private s: Record<"down" | "up" | "glow" | "copy", THREE.Scene>;
  private w = 0;
  private h = 0;
  private scaleS = 2;

  constructor(private ctx: FxContext) {
    const opt = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter } as const;
    this.smoke = new THREE.WebGLRenderTarget(2, 2, opt);
    this.glow = new THREE.WebGLRenderTarget(2, 2, opt);
    for (let i = 0; i < LEVELS; i++) this.chain.push(new THREE.WebGLRenderTarget(2, 2, opt));
    const u = { uTex: this.tex, uTexel: this.texel, uK: this.k };
    const none = { depthTest: false, depthWrite: false, blending: THREE.NoBlending };
    const one = (f: string, blend: object) => {
      const s = new THREE.Scene();
      s.add(mesh(quad, pass(f, VS, u, blend)));
      return s;
    };
    this.s = { down: one(DOWN, none), up: one(UP, ADD), glow: one(GLOW, ADD), copy: one(COPY, OVER) };
  }

  resize(smokeScale: number) {
    const cv = this.ctx.map.getCanvas();
    // work in CSS-pixel terms: a retina screen does not need a retina glow
    const w = cv.clientWidth * Math.min(1.5, this.ctx.dpr);
    const h = cv.clientHeight * Math.min(1.5, this.ctx.dpr);
    if (w === this.w && h === this.h && smokeScale === this.scaleS) return;
    this.w = w;
    this.h = h;
    this.scaleS = smokeScale;
    const at = (d: number) => [Math.max(2, Math.round(w / d)), Math.max(2, Math.round(h / d))] as const;
    this.smoke.setSize(...at(smokeScale));
    this.glow.setSize(...at(2));
    this.chain.forEach((t, i) => t.setSize(...at(2 ** (i + 2))));
  }

  private blit(scene: THREE.Scene, src: THREE.WebGLRenderTarget, dst: THREE.WebGLRenderTarget | null) {
    this.tex.value = src.texture;
    this.texel.value.set(1 / src.width, 1 / src.height);
    const r = this.ctx.renderer;
    if (dst) r.setRenderTarget(dst);
    r.render(scene, this.camera);
  }

  /** Blur the glow target down and back up its pyramid. */
  blur() {
    let src = this.glow;
    for (const t of this.chain) {
      this.blit(this.s.down, src, t);
      src = t;
    }
    this.k.value = 0.85;
    for (let i = LEVELS - 1; i > 0; i--) this.blit(this.s.up, this.chain[i], this.chain[i - 1]);
    this.ctx.renderer.setRenderTarget(null);
  }

  compositeSmoke() {
    this.blit(this.s.copy, this.smoke, null);
  }

  compositeGlow(k: number) {
    this.k.value = k;
    this.blit(this.s.glow, this.chain[0], null);
  }

  dispose() {
    this.smoke.dispose();
    this.glow.dispose();
    this.chain.forEach((t) => t.dispose());
  }
}
