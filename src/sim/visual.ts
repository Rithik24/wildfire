// How the simulated fleet is drawn. Paused or in slow motion, every aircraft is exactly where the
// simulation puts it. At playback speeds of hours per second a real 20-minute sortie would last a
// few milliseconds, so each aircraft instead flies its current sortie (same base, same drop line)
// at a pace the eye can follow, and drones circle their hot spot once every few seconds.

import type { IncidentBundle } from "../data/types";
import { frontGeometry } from "../data/analytics";
import { bearingDeg, hash01, lerpLL, offset, type LngLat } from "../lib/geo";
import type { DroneSim, DroneState } from "./drones";
import type { OpsSim, UnitState } from "./ops";

export const FAST = 0.3; // h of fire per second above which the drawing pace takes over
const SAMPLES = 16;

export interface TrailPoint {
  pos: LngLat;
  alt: number;
}

export interface Drop3D {
  unit: string;
  a: LngLat;
  z: LngLat;
  alt: number;
  agent: "retardant" | "water";
  /** seconds since the doors opened, and how long the pass takes */
  since: number;
  dur: number;
}

export interface Drawn {
  id: string;
  pos: LngLat;
  alt: number;
  heading: number;
  roll: number;
  trail: TrailPoint[];
  visible: boolean;
}

interface Sortie {
  base: LngLat;
  a: LngLat;
  z: LngLat;
  start: number;
  dur: number;
  dropped: boolean;
}

function bez(p0: LngLat, p1: LngLat, p2: LngLat, p3: LngLat, t: number): LngLat {
  const u = 1 - t;
  const f = (k: 0 | 1) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k];
  return [f(0), f(1)];
}

const turn = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

/** Where each drone was last drawn on the map; the drone camera looks from the same place. */
export const drawnDrones = new Map<string, Drawn>();

export class VisualFleet {
  readonly drops: Drop3D[] = [];
  private sorties = new Map<string, Sortie>();
  private hist = new Map<string, TrailPoint[]>();
  private roll = new Map<string, number>();
  private centre = new Map<string, LngLat>();
  private angle = new Map<string, number>();
  private last = NaN;
  private lastFast = false;
  private still = new Map<string, Drawn>();
  private stillT = NaN;
  dt = 0;
  fast = false;

  constructor(
    private b: IncidentBundle,
    private droneSim: DroneSim,
    private ops: OpsSim,
  ) {}

  begin(clock: number, playing: boolean, speed: number) {
    this.dt = Number.isNaN(this.last) ? 0 : Math.min(0.1, Math.max(0, clock - this.last));
    this.last = clock;
    this.fast = playing && speed >= FAST;
    if (this.fast !== this.lastFast) {
      this.lastFast = this.fast;
      this.hist.clear();
      this.sorties.clear();
      this.centre.clear();
      this.drops.length = 0;
      this.stillT = NaN;
    }
    for (const d of this.drops) d.since += this.dt;
    for (let i = this.drops.length - 1; i >= 0; i--) if (this.drops[i].since > this.drops[i].dur + 5) this.drops.splice(i, 1);
  }

  private record(id: string, pos: LngLat, alt: number): TrailPoint[] {
    let h = this.hist.get(id);
    if (!h) this.hist.set(id, (h = []));
    h.unshift({ pos, alt });
    if (h.length > 34) h.length = 34;
    return h;
  }

  private bank(id: string, heading: number, prev: number | undefined): number {
    const rate = prev === undefined || this.dt <= 0 ? 0 : turn(prev, heading) / this.dt;
    const want = Math.max(-45, Math.min(45, rate * 0.35));
    const r = (this.roll.get(id) ?? 0) + (want - (this.roll.get(id) ?? 0)) * Math.min(1, this.dt * 5);
    this.roll.set(id, r);
    return r;
  }

  private prevHead = new Map<string, number>();

  aircraft(s: UnitState, t: number, clock: number): Drawn {
    const id = s.spec.id;
    if (!this.fast) return this.stillAircraft(s, t);
    if (s.spec.kind === "airattack") {
      const g = frontGeometry(this.b, t);
      return this.orbit(id, g.head ?? g.centroid ?? this.b.meta.center, 2600, 900, 0.55, s.airborne);
    }
    let so = this.sorties.get(id);
    if (!so || clock - so.start > so.dur) {
      const next = this.ops.sortie(s.spec, t);
      if (!next) {
        this.sorties.delete(id);
        this.hist.delete(id);
        return { id, pos: s.pos, alt: 0, heading: 0, roll: 0, trail: [], visible: false };
      }
      const slow = s.spec.kind === "heli" ? 1.35 : 1;
      const first = !so;
      so = { ...next, start: clock, dur: (7.5 + 3 * hash01(id.length, id.charCodeAt(id.length - 1))) * slow, dropped: false };
      if (first) so.start -= so.dur * 0.55 * hash01(id.charCodeAt(0), id.charCodeAt(id.length - 1)); // out of step
      this.sorties.set(id, so);
      this.hist.delete(id);
      this.prevHead.delete(id);
    }
    const p = Math.min(1, Math.max(0, (clock - so.start) / so.dur));
    const cruise = s.spec.kind === "heli" ? 260 : 700;
    const low = s.spec.kind === "heli" ? 70 : 110;
    const run = bearingDeg(so.a, so.z);
    const km = Math.hypot((so.a[0] - so.base[0]) * 88, (so.a[1] - so.base[1]) * 111);
    const lead = Math.max(900, Math.min(7000, km * 260));
    let pos: LngLat;
    let alt: number;
    const P0 = 0.44;
    const P1 = 0.54;
    if (p < P0) {
      const u = p / P0;
      const e = u * (1.6 - 0.6 * u); // brakes into the run
      pos = bez(so.base, lerpLL(so.base, offset(so.a, lead * 1.6, run + 180), 0.6), offset(so.a, lead, run + 180), so.a, Math.min(1, e));
      alt = Math.min(cruise * Math.min(1, u * 8), low + (cruise - low) * Math.min(1, (1 - u) * 3.2));
    } else if (p < P1) {
      const u = (p - P0) / (P1 - P0);
      pos = lerpLL(so.a, so.z, u);
      alt = low;
      if (!so.dropped) {
        so.dropped = true;
        if (s.spec.agent) this.drops.push({ unit: id, a: so.a, z: so.z, alt: low, agent: s.spec.agent, since: 0, dur: (P1 - P0) * so.dur });
      }
    } else {
      const u = (p - P1) / (1 - P1);
      const e = u * u * 0.4 + u * 0.6;
      pos = bez(so.z, offset(so.z, lead, run), lerpLL(so.base, offset(so.z, lead * 1.4, run), 0.5), so.base, e);
      alt = Math.min(cruise * Math.min(1, (1 - u) * 8), low + (cruise - low) * Math.min(1, u * 3.2));
    }
    const h = this.hist.get(id);
    const back = h?.[Math.min(2, (h?.length ?? 1) - 1)];
    const heading = back && (back.pos[0] !== pos[0] || back.pos[1] !== pos[1]) ? bearingDeg(back.pos, pos) : bearingDeg(so.base, so.a);
    const roll = this.bank(id, heading, this.prevHead.get(id));
    this.prevHead.set(id, heading);
    return { id, pos, alt, heading, roll, trail: this.record(id, pos, alt), visible: true };
  }

  drone(d: DroneState, t: number): Drawn {
    const wide = d.spec.kind === "vtol";
    const v = this.fast ? this.orbit(d.spec.id, d.targetPos ?? d.pos, d.spec.orbitM, d.spec.altAgl, wide ? 0.8 : 1.15, d.status !== "standby") : this.stillDrone(d, t);
    drawnDrones.set(d.spec.id, v);
    return v;
  }

  private orbit(id: string, c: LngLat, r: number, alt: number, omega: number, visible: boolean): Drawn {
    // the tasked point hops at overpasses: glide to it
    const prev = this.centre.get(id) ?? c;
    const k = 1 - Math.exp(-this.dt * 1.6);
    const cc = lerpLL(prev, c, k);
    this.centre.set(id, cc);
    const a = (this.angle.get(id) ?? hash01(id.length, id.charCodeAt(id.length - 1)) * 360) + (omega * this.dt * 180) / Math.PI;
    this.angle.set(id, a);
    const pos = offset(cc, r, a);
    return { id, pos, alt, heading: (a + 90) % 360, roll: 18, trail: visible ? this.record(id, pos, alt) : [], visible };
  }

  /* ---- exact positions, with the track of the last minutes behind them ---- */

  private cached(id: string, t: number, make: () => Drawn): Drawn {
    if (t !== this.stillT) {
      this.still.clear();
      this.stillT = t;
    }
    let v = this.still.get(id);
    if (!v) this.still.set(id, (v = make()));
    return v;
  }

  private stillAircraft(s: UnitState, t: number): Drawn {
    return this.cached(s.spec.id, t, () => {
      const trail: TrailPoint[] = [];
      if (s.airborne) {
        const step = s.spec.kind === "heli" ? 14 : 8;
        for (let i = 0; i < SAMPLES; i++) {
          const q = this.ops.airState(s.spec, t - i * step);
          if (!q.airborne) break;
          trail.push({ pos: q.pos, alt: q.altAgl });
        }
      }
      const roll = s.spec.kind === "airattack" ? 16 : 0;
      return { id: s.spec.id, pos: s.pos, alt: s.altAgl, heading: s.heading, roll, trail, visible: s.airborne };
    });
  }

  private stillDrone(d: DroneState, t: number): Drawn {
    return this.cached(d.spec.id, t, () => {
      const i = this.droneSim.all(t).findIndex((x) => x.spec.id === d.spec.id);
      const trail: TrailPoint[] = [];
      const step = d.spec.kind === "vtol" ? 11 : 9;
      for (let k = 0; k < SAMPLES; k++) {
        const q = this.droneSim.state(t - k * step, i);
        if (q.status === "standby") break;
        trail.push({ pos: q.pos, alt: q.altAgl });
      }
      return { id: d.spec.id, pos: d.pos, alt: d.altAgl, heading: d.heading, roll: d.spec.kind === "vtol" ? 14 : 5, trail, visible: d.status !== "standby" };
    });
  }

  /** The drop in progress at t, when time is exact. */
  stillDrops(units: UnitState[], t: number): Drop3D[] {
    if (this.fast) return this.drops;
    const out: Drop3D[] = [];
    for (const u of units) {
      if (u.status !== "dropping" || !u.spec.agent) continue;
      const so = this.ops.sortie(u.spec, t);
      if (!so) continue;
      const L = Math.hypot(so.z[0] - so.a[0], so.z[1] - so.a[1]) || 1;
      const f = Math.hypot(u.pos[0] - so.a[0], u.pos[1] - so.a[1]) / L;
      out.push({ unit: u.spec.id, a: so.a, z: so.z, alt: u.altAgl, agent: u.spec.agent, since: f * 1.2, dur: 1.2 });
    }
    return out;
  }
}
