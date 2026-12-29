// Aircraft and drones, built from primitives. Local axes: +y forward, +x right, +z up; one unit is
// roughly a wing semi-span. Parts that turn are named "spin".

import * as THREE from "three";

export type ObjKind = "quad" | "hexa" | "vtol" | "tanker" | "seat" | "heli" | "airattack" | "vlat";

type Mat = THREE.MeshStandardMaterial;
const std = (color: string, rough = 0.45, metal = 0.1): Mat => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, emissive: color, emissiveIntensity: 0.12 });

/** Body of revolution along y from [y, radius] pairs. */
function lathe(profile: [number, number][], seg = 20): THREE.BufferGeometry {
  return new THREE.LatheGeometry(profile.map(([y, r]) => new THREE.Vector2(r, y)), seg);
}

/** A tapered, swept panel in the x-y plane with thickness in z; mirrored for the other side. */
function panel(span: number, root: number, tip: number, sweep: number, thick: number, dihedral = 0, mirror = true): THREE.BufferGeometry {
  const sides = mirror ? [1, -1] : [1];
  const pos: number[] = [];
  const idx: number[] = [];
  for (const s of sides) {
    const o = pos.length / 3;
    // leading, trailing at root and tip, top and bottom
    const st: [number, number, number][] = [
      [0, root / 2, thick / 2], [0, -root / 2, thick / 6], [span, tip / 2 - sweep, dihedral + thick / 5], [span, -tip / 2 - sweep, dihedral + thick / 10],
      [0, root / 2, -thick / 2], [0, -root / 2, -thick / 6], [span, tip / 2 - sweep, dihedral - thick / 5], [span, -tip / 2 - sweep, dihedral - thick / 10],
    ];
    for (const [x, y, z] of st) pos.push(x * s, y, z);
    const f = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5, 2, 6, 3, 3, 6, 7];
    for (let i = 0; i < f.length; i += 3) {
      const t = s > 0 ? [f[i], f[i + 1], f[i + 2]] : [f[i], f[i + 2], f[i + 1]];
      idx.push(o + t[0], o + t[1], o + t[2]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const flat = g.toNonIndexed();
  flat.computeVertexNormals();
  return flat;
}

/** Translucent blur of a turning rotor or propeller with two brighter blades. */
function disc(r: number, blades: number, tint: string): THREE.Mesh {
  const g = new THREE.CircleGeometry(r, 40);
  const m = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { c: { value: new THREE.Color(tint) }, n: { value: blades } },
    vertexShader: "varying vec2 p; void main(){ p = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `varying vec2 p; uniform vec3 c; uniform float n;
      void main(){ float r = length(p); float a = atan(p.y, p.x); float b = pow(abs(cos(a * n * 0.5)), 26.0);
      float rim = smoothstep(0.90, 0.97, r) * (1.0 - smoothstep(0.98, 1.0, r));
      float al = (0.16 + 0.5 * b * smoothstep(0.06, 0.2, r) + 0.35 * rim) * (1.0 - smoothstep(0.99, 1.0, r));
      gl_FragColor = vec4(c * al, al); }`,
    premultipliedAlpha: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const x = new THREE.Mesh(g, m);
  x.name = "spin";
  return x;
}

function add(g: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  g.add(m);
  return m;
}

function prop(g: THREE.Object3D, x: number, y: number, z: number, r: number) {
  const d = disc(r, 4, "#e9ecef");
  d.rotation.x = Math.PI / 2; // faces forward
  d.position.set(x, y, z);
  g.add(d);
}

function fixedWing(g: THREE.Group, o: { len: number; r: number; span: number; root: number; tip: number; sweep: number; high: boolean; engines: number[]; jets: boolean; body: string; trim: string; belly?: string; tTail?: boolean }) {
  const body = std(o.body);
  const trim = std(o.trim, 0.5);
  const dark = std("#22262c", 0.6, 0.3);
  const L = o.len;
  const R = o.r;
  add(g, lathe([[-L * 0.5, 0.004], [-L * 0.44, R * 0.34], [-L * 0.28, R * 0.72], [-L * 0.08, R], [L * 0.28, R], [L * 0.40, R * 0.86], [L * 0.47, R * 0.5], [L * 0.5, 0.004]]), body);
  // trim band and nose
  add(g, lathe([[-L * 0.20, R * 0.90], [-L * 0.17, R * 0.955], [-L * 0.08, R * 1.012], [-L * 0.02, R * 1.012]]), trim);
  add(g, new THREE.SphereGeometry(R * 0.56, 14, 10), dark, 0, L * 0.405, R * 0.46).scale.set(0.8, 1.1, 0.7);
  const wz = o.high ? R * 0.82 : -R * 0.35;
  add(g, panel(o.span, o.root, o.tip, o.sweep, 0.05, o.high ? 0.0 : 0.09), body, 0, L * 0.05, wz);
  // coloured wing tips
  const tip = panel(o.span * 0.16, o.tip * 1.25, o.tip, o.sweep * 0.16, 0.036, 0, false);
  for (const s of [1, -1]) {
    const m = add(g, tip, trim, s * o.span * 0.845, L * 0.05 - o.sweep * 0.845, wz + (o.high ? 0 : 0.076));
    m.scale.x = s;
    if (s < 0) (m.material as Mat).side = THREE.DoubleSide;
  }
  const tz = o.tTail ? R + 0.36 : R * 0.45;
  add(g, panel(o.span * 0.34, o.root * 0.55, o.tip * 0.6, o.sweep * 0.4, 0.03), body, 0, -L * 0.455, tz);
  const fin = panel(0.36, o.root * 0.75, o.tip * 0.75, 0.16, 0.035, 0, false);
  const f = add(g, fin, trim, 0, -L * 0.43, R * 0.4);
  f.rotation.y = -Math.PI / 2;
  (f.material as Mat).side = THREE.DoubleSide;
  if (o.belly) add(g, lathe([[-0.24, 0.01], [-0.2, R * 0.6], [0.16, R * 0.62], [0.24, 0.01]], 12), std(o.belly), 0, L * 0.02, -R * 0.62);
  for (const ex of o.engines) {
    for (const s of ex === 0 ? [0] : [1, -1]) {
      const x = s * ex * o.span;
      const y = L * 0.05 - ex * o.sweep;
      if (o.jets) {
        add(g, lathe([[-0.15, 0.028], [-0.10, 0.05], [0.10, 0.062], [0.16, 0.055]], 14), body, x, y + o.root * 0.35, wz - 0.08);
        add(g, new THREE.CircleGeometry(0.05, 14), dark, x, y + o.root * 0.35 + 0.161, wz - 0.08).rotation.x = -Math.PI / 2;
      } else {
        if (ex !== 0) add(g, lathe([[-0.24, 0.01], [-0.08, 0.045], [0.14, 0.05], [0.24, 0.03], [0.27, 0.004]], 12), body, x, y + o.root * 0.32, wz - 0.01);
        prop(g, x, ex === 0 ? L * 0.505 : y + o.root * 0.32 + 0.25, ex === 0 ? 0 : wz - 0.01, ex === 0 ? 0.24 : 0.17);
      }
    }
  }
}

function multirotor(g: THREE.Group, arms: number, color: string) {
  const shell = std("#2b3037", 0.4, 0.35);
  const accent = std(color, 0.35, 0.1);
  accent.emissiveIntensity = 0.45;
  const pod = add(g, new THREE.SphereGeometry(0.3, 20, 14), shell);
  pod.scale.set(0.86, 1.15, 0.42);
  const cap = add(g, new THREE.SphereGeometry(0.22, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), accent, 0, 0, 0.055);
  cap.rotation.x = Math.PI / 2;
  cap.scale.set(0.9, 0.55, 1.2);
  for (let i = 0; i < arms; i++) {
    const a = (i / arms) * Math.PI * 2 + Math.PI / arms;
    const R = arms === 6 ? 0.78 : 0.7;
    const arm = add(g, new THREE.CylinderGeometry(0.024, 0.036, R - 0.16, 8), shell, Math.cos(a) * (R * 0.5 + 0.06), Math.sin(a) * (R * 0.5 + 0.06), 0.03);
    arm.rotation.z = a - Math.PI / 2;
    const m = add(g, new THREE.CylinderGeometry(0.05, 0.055, 0.11, 12), accent, Math.cos(a) * R, Math.sin(a) * R, 0.06);
    m.rotation.x = Math.PI / 2;
    const d = disc(arms === 6 ? 0.3 : 0.34, 2, "#f1f3f5");
    d.position.set(Math.cos(a) * R, Math.sin(a) * R, 0.13);
    g.add(d);
  }
  // gimbal
  add(g, new THREE.SphereGeometry(0.1, 14, 10), std("#0f1114", 0.15, 0.6), 0, 0.2, -0.15);
  for (const s of [-1, 1]) {
    const sk = add(g, new THREE.CylinderGeometry(0.014, 0.014, 0.52, 6), shell, s * 0.2, 0, -0.24);
    sk.rotation.x = 0;
  }
}

export function buildModel(kind: ObjKind, color: string): THREE.Group {
  const g = new THREE.Group();
  if (kind === "quad" || kind === "hexa") multirotor(g, kind === "hexa" ? 6 : 4, color);
  else if (kind === "vtol") {
    fixedWing(g, { len: 1.15, r: 0.1, span: 1.05, root: 0.3, tip: 0.17, sweep: 0.05, high: true, engines: [], jets: false, body: "#eef1f4", trim: color });
    const boom = std("#2b3037", 0.4, 0.3);
    for (const s of [-1, 1]) {
      const b = add(g, new THREE.CylinderGeometry(0.022, 0.022, 0.95, 8), boom, s * 0.45, 0.06, 0.06);
      b.rotation.set(0, 0, 0);
      for (const y of [-0.38, 0.5]) {
        const d = disc(0.17, 2, "#f1f3f5");
        d.position.set(s * 0.45, y, 0.12);
            g.add(d);
      }
    }
    add(g, new THREE.SphereGeometry(0.07, 12, 8), std("#0f1114", 0.15, 0.6), 0, 0.3, -0.11);
  } else if (kind === "heli") {
    const body = std(color, 0.4);
    const white = std("#f8f9fa", 0.4);
    const dark = std("#1b1f24", 0.2, 0.5);
    add(g, new THREE.SphereGeometry(0.3, 22, 16), body, 0, 0.12, 0).scale.set(0.78, 1.35, 0.82);
    add(g, new THREE.SphereGeometry(0.24, 18, 12), dark, 0, 0.34, 0.03).scale.set(0.82, 1.0, 0.74);
    add(g, lathe([[-0.72, 0.035], [-0.2, 0.08], [0.24, 0.17]], 14), body, 0, -0.42, 0.06);
    add(g, lathe([[-0.05, 0.07], [0.12, 0.10]], 14), white, 0, -0.62, 0.06);
    const fin = add(g, panel(0.3, 0.24, 0.13, 0.12, 0.03, 0, false), white, 0, -1.08, 0.08);
    fin.rotation.y = -Math.PI / 2;
    (fin.material as Mat).side = THREE.DoubleSide;
    add(g, new THREE.SphereGeometry(0.16, 14, 10), body, 0, 0.0, 0.24).scale.set(0.9, 1.5, 0.55);
    add(g, new THREE.CylinderGeometry(0.03, 0.03, 0.12, 8), dark, 0, 0.04, 0.36).rotation.x = Math.PI / 2;
    const d = disc(1.0, 4, "#dee2e6");
    d.position.set(0, 0.04, 0.42);
    g.add(d);
    const tr = disc(0.17, 2, "#dee2e6");
    tr.rotation.y = Math.PI / 2;
    tr.position.set(0.05, -1.14, 0.2);
    g.add(tr);
    for (const s of [-1, 1]) add(g, new THREE.CylinderGeometry(0.016, 0.016, 0.7, 6), dark, s * 0.2, 0.1, -0.3);
    // bucket on a long line
    add(g, new THREE.CylinderGeometry(0.006, 0.006, 0.62, 5), dark, 0, 0.05, -0.58).rotation.x = Math.PI / 2;
    add(g, new THREE.CylinderGeometry(0.1, 0.075, 0.17, 14), std("#ff6b1a", 0.5), 0, 0.05, -0.95).rotation.x = Math.PI / 2;
  } else if (kind === "vlat") {
    fixedWing(g, { len: 2.05, r: 0.13, span: 1.08, root: 0.46, tip: 0.14, sweep: 0.46, high: false, engines: [0.36], jets: true, body: "#f8f9fa", trim: "#e8590c", belly: "#e8590c" });
    add(g, lathe([[-0.16, 0.03], [0.0, 0.065], [0.14, 0.06]], 14), std("#f8f9fa"), 0, -0.83, 0.3); // tail engine
  } else if (kind === "tanker") {
    fixedWing(g, { len: 1.55, r: 0.13, span: 1.02, root: 0.32, tip: 0.17, sweep: 0.05, high: true, engines: [0.3, 0.6], jets: false, body: "#f8f9fa", trim: "#d9480f", belly: "#d9480f" });
  } else if (kind === "seat") {
    fixedWing(g, { len: 1.15, r: 0.095, span: 0.94, root: 0.3, tip: 0.24, sweep: 0.0, high: false, engines: [0], jets: false, body: "#ffc21a", trim: "#1b4f9c" });
  } else {
    fixedWing(g, { len: 1.1, r: 0.095, span: 0.98, root: 0.24, tip: 0.18, sweep: 0.0, high: true, engines: [0.34], jets: false, body: "#e9ecef", trim: "#1864ab", tTail: true });
  }
  return g;
}

/** Turn rotors and propellers (discs spin about their own normal). `t` in seconds. */
export function spin(g: THREE.Group, t: number) {
  for (const c of g.children) if (c.name === "spin") c.rotation.z = t * 23;
}
