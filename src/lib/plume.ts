// Smoke plume top height from fire radiative power.
//
// Sofiev, Ermakova & Vankevich (2012), "Evaluation of the smoke-injection height
// from wild-land fires using remote-sensing data", Atmos. Chem. Phys. 12, 1995-2006:
//
//   H_p = a * H_abl + b * (FRP / P_f0)^g * exp(-d * N_FT^2 / N_0^2)
//
// a = 0.24, b = 170 m, g = 0.35, d = 0.6, P_f0 = 1 MW, N_0^2 = 2.5e-4 s^-2.
// H_abl is the boundary-layer depth and N_FT the Brunt-Vaisala frequency of the
// free troposphere above it. Neither is in our data, so both are estimated:
// the daytime convective layer reaches about the lifting condensation level,
// 125 m per degree of dew-point depression, and shrinks to a few hundred metres
// in the stable night-time layer; N_FT^2 takes a typical value of 1e-4 s^-2.

const A = 0.24;
const B = 170;
const G = 0.35;
const D = 0.6;
const N0SQ = 2.5e-4;
export const NFT_SQ = 1e-4;

/** Dew point (°C) from temperature (°C) and relative humidity (%), Magnus formula. */
export function dewPoint(tempC: number, rh: number): number {
  const a = 17.62;
  const b = 243.12;
  const g = Math.log(Math.max(1, Math.min(100, rh)) / 100) + (a * tempC) / (b + tempC);
  return (b * g) / (a - g);
}

/**
 * Boundary-layer depth (m). `day` is 0 at night, 1 in full daylight.
 * Without weather, a 2 km daytime layer is assumed.
 */
export function boundaryLayer(day: number, tempC: number | null, rh: number | null): number {
  const dayDepth = tempC != null && rh != null ? Math.min(4000, Math.max(600, 125 * (tempC - dewPoint(tempC, rh)))) : 2000;
  const nightDepth = 300;
  const d = Math.min(1, Math.max(0, day));
  return nightDepth + (dayDepth - nightDepth) * d;
}

/** Plume top height (m above ground) for a fire radiating `frpMW`. */
export function plumeHeight(frpMW: number, ablM: number, nftSq = NFT_SQ): number {
  if (!(frpMW > 0)) return 0;
  return A * ablM + B * Math.pow(frpMW, G) * Math.exp((-D * nftSq) / N0SQ);
}

export interface Plume {
  top: number; // m above ground
  abl: number; // boundary-layer depth used (m)
  free: boolean; // true when the column punches above the boundary layer
}

export function plume(frpMW: number, day: number, tempC: number | null, rh: number | null): Plume {
  const abl = boundaryLayer(day, tempC, rh);
  const top = plumeHeight(frpMW, abl);
  return { top, abl, free: top > abl };
}
