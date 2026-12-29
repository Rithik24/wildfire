// A 256² tileable noise texture, built once: R and G fractal gradient noise, B fractal cellular
// ("cauliflower") noise, A white noise.

import * as THREE from "three";

const N = 256;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gradientLayer(freq: number, r: () => number): Float32Array {
  const gx = new Float32Array(freq * freq);
  const gy = new Float32Array(freq * freq);
  for (let i = 0; i < gx.length; i++) {
    const a = r() * Math.PI * 2;
    gx[i] = Math.cos(a);
    gy[i] = Math.sin(a);
  }
  const out = new Float32Array(N * N);
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  for (let y = 0; y < N; y++) {
    const v = (y / N) * freq;
    const y0 = Math.floor(v);
    const fy = v - y0;
    const sy = fade(fy);
    const r0 = (y0 % freq) * freq;
    const r1 = ((y0 + 1) % freq) * freq;
    for (let x = 0; x < N; x++) {
      const u = (x / N) * freq;
      const x0 = Math.floor(u);
      const fx = u - x0;
      const sx = fade(fx);
      const c0 = x0 % freq;
      const c1 = (x0 + 1) % freq;
      const a = gx[r0 + c0] * fx + gy[r0 + c0] * fy;
      const b = gx[r0 + c1] * (fx - 1) + gy[r0 + c1] * fy;
      const c = gx[r1 + c0] * fx + gy[r1 + c0] * (fy - 1);
      const d = gx[r1 + c1] * (fx - 1) + gy[r1 + c1] * (fy - 1);
      out[y * N + x] = (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
    }
  }
  return out;
}

function cellLayer(freq: number, r: () => number): Float32Array {
  const px = new Float32Array(freq * freq);
  const py = new Float32Array(freq * freq);
  for (let i = 0; i < px.length; i++) {
    px[i] = r();
    py[i] = r();
  }
  const out = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    const v = (y / N) * freq;
    const cy = Math.floor(v);
    for (let x = 0; x < N; x++) {
      const u = (x / N) * freq;
      const cx = Math.floor(u);
      let best = 9;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const k = ((cy + j + freq) % freq) * freq + ((cx + i + freq) % freq);
          const dx = cx + i + px[k] - u;
          const dy = cy + j + py[k] - v;
          const d = dx * dx + dy * dy;
          if (d < best) best = d;
        }
      }
      out[y * N + x] = 1 - Math.min(1, Math.sqrt(best));
    }
  }
  return out;
}

function fractal(layer: (f: number, r: () => number) => Float32Array, base: number, octaves: number, seed: number): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(N * N);
  let amp = 1;
  for (let o = 0; o < octaves; o++) {
    const l = layer(base << o, r);
    for (let i = 0; i < out.length; i++) out[i] += l[i] * amp;
    amp *= 0.5;
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of out) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const k = 1 / (hi - lo);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) * k;
  return out;
}

let cached: THREE.DataTexture | null = null;

export function noiseTexture(): THREE.DataTexture {
  if (cached) return cached;
  const a = fractal(gradientLayer, 4, 5, 11);
  const b = fractal(gradientLayer, 4, 5, 47);
  const c = fractal(cellLayer, 6, 3, 83);
  const w = rng(5);
  const px = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    px[i * 4] = a[i] * 255;
    px[i * 4 + 1] = b[i] * 255;
    px[i * 4 + 2] = c[i] * 255;
    px[i * 4 + 3] = w() * 255;
  }
  const t = new THREE.DataTexture(px, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  cached = t;
  return t;
}
